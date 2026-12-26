"""Pull a tested MyLexicon build from the public repository. Python 3.9+."""
import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

REPO = "eyixinwang/MyLexicon"
REPO_ID = 1391548914
WORKFLOW = ".github/workflows/delivery.yml"
ORIGIN = "https://mylexicon.ethanyxw.dev"
SITE = Path("/srv/mylexicon")
API = Path("/opt/mylexicon/main.mjs")
STATE = Path("/var/lib/mylexicon-delivery")
LIMIT = 8 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def download(url):
    # No credentials are sent, including across GitHub's signed download redirect.
    return subprocess.check_output([
        "curl", "-q", "-fsSL", "--proto", "=https", "--connect-timeout", "10", "--max-time", "25",
        "--max-filesize", str(LIMIT), "--retry", "1", url,
    ])


def github(endpoint):
    return json.loads(download(f"https://api.github.com/repos/{REPO}/{endpoint}"))


def head():
    ref = github("git/ref/heads/main")
    sha = ref["object"]["sha"]
    require(ref["ref"] == "refs/heads/main" and re.fullmatch("[a-f0-9]{40}", sha),
            "Unexpected main ref")
    return sha


def candidate(sha):
    runs = github("actions/workflows/delivery.yml/runs?"
                  f"event=push&branch=main&head_sha={sha}&per_page=1")["workflow_runs"]
    if not runs or runs[0]["conclusion"] != "success":
        return None
    run = runs[0]
    require(run["status"] == "completed" and run["event"] == "push"
            and run["path"] == WORKFLOW and run["head_branch"] == "main"
            and run["head_sha"] == sha and run["head_repository"]["id"] == REPO_ID
            and run["repository"]["id"] == REPO_ID, "Unexpected build identity")
    number, attempt = int(run["id"]), int(run["run_attempt"])
    # Bind release bytes to the digest named by the read-only build job.
    # The public release alone, or a checksum alongside it, is insufficient.
    artifacts = github(f"actions/runs/{number}/artifacts")["artifacts"]
    matches = [m[1] for item in artifacts if not item["expired"]
               if (m := re.fullmatch(f"mylexicon-{attempt}-([0-9a-f]{{64}})", item["name"]))]
    require(len(matches) == 1, "No unique current CI digest. Re-run all jobs on main.")
    return f"ci-{number}-{attempt}", matches[0]


def unpack(blob, digest, root):
    require(len(blob) <= LIMIT and hashlib.sha256(blob).hexdigest() == digest,
            "Package checksum mismatch")
    fixed = {"api/main.js", "web/index.html", "web/sw.js", "web/mylexicon-capture.zip",
             "web/icon.svg", "web/icon-192.png", "web/icon-512.png", "web/manifest.webmanifest"}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        names = set(z.namelist())
        require(fixed <= names and len(names) == len(z.infolist()) <= 40,
                "Missing, duplicate or excessive package files")
        require(sum(i.file_size for i in z.infolist()) <= 3 * LIMIT, "Package too large")
        for info in z.infolist():
            name = info.filename
            require(name in fixed or re.fullmatch(r"web/assets/index-[\w-]+\.(css|js)", name),
                    "Unexpected package path")
            require(stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG)
                    and info.file_size > 0, "Expected nonempty regular file")
            dest = root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(info))
    html = (root / "web/index.html").read_text()
    assets = set(re.findall(r'"/(assets/[^"]+)"', html))
    require(all(any(a.endswith(ext) for a in assets) for ext in (".js", ".css"))
            and all("web/" + a in names for a in assets), "Incomplete site assets")
    with zipfile.ZipFile(root / "web/mylexicon-capture.zip") as extension:
        manifest = extension.getinfo("mylexicon-capture/manifest.json")
        require(manifest.file_size < 65536 and
                json.loads(extension.read(manifest))["host_permissions"] == [ORIGIN + "/*"],
                "Extension origin mismatch")


def replace_file(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        os.fchmod(tmp.fileno(), mode)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def switch(web):
    link = SITE / ".delivery-link"
    link.unlink(missing_ok=True)
    link.symlink_to(web)
    os.replace(link, SITE / "web")


def restart():
    subprocess.run(["systemctl", "restart", "mylexicon.service"], check=True, timeout=40)


def healthy(web):
    # Use Caddy locally with the real hostname, TLS verification and no browser cookies.
    host = ORIGIN.split("//")[1]
    curl = ["curl", "-q", "-sS", "--noproxy", "*", "--max-time", "4",
            "--resolve", f"{host}:443:127.0.0.1"]
    index = (web / "index.html").read_bytes()
    for _ in range(8):
        time.sleep(1)
        page = subprocess.run(curl + ["-f", ORIGIN + "/"], capture_output=True)
        session = subprocess.run(curl + ["-o", "/dev/null", "-w", "%{http_code}",
                                 "-H", "Origin: " + ORIGIN, "-H", "Content-Type: application/json",
                                 "-d", "{}", ORIGIN + "/api/session"], capture_output=True)
        if page.returncode == session.returncode == 0 and page.stdout == index and session.stdout == b"401":
            return True
    return False


def record(state):
    replace_file(STATE / "status.json", json.dumps(state).encode())


def rollback(state):
    old = Path(state["old_web"])
    switch(old)
    if state["restart"]:
        replace_file(API, (STATE / "previous.mjs").read_bytes(), 0o644)
        restart()
    require(healthy(old), "Rollback health check failed. Inspect Caddy and MyLexicon.")
    record({"current": state["current"], "failed": state["pending"]})
    print("Restored previous version. Quarantined", state["pending"])


def activate(sha, digest, blob, current):
    old = (SITE / "web").resolve(strict=True)
    require((SITE / "web").is_symlink() and old.is_dir() and SITE in old.parents
            and API.is_file() and not API.is_symlink(), "Expected existing MyLexicon installation")
    # Only prune directories created by this updater, never a manual install or the live site.
    for path in SITE.glob("ci-*"):
        if (re.fullmatch("ci-[a-z0-9_]{8}", path.name) and not path.is_symlink()
                and path != old and path not in old.parents and (path / ".managed").is_file()):
            shutil.rmtree(path)
    stage = Path(tempfile.mkdtemp(prefix="ci-", dir=SITE))
    try:
        (stage / ".managed").touch()
        unpack(blob, digest, stage)
        previous, new = API.read_bytes(), (stage / "api/main.js").read_bytes()
        shutil.rmtree(stage / "api")
        changed = previous != new
        stage.chmod(0o755)
        require(healthy(old), "Existing site is unhealthy. Refusing to switch.")
        if head() != sha:
            print("Main changed during download. Skipping superseded build.")
            return
        if changed:
            replace_file(STATE / "previous.mjs", previous)
        state = {"pending": sha, "current": current, "old_web": str(old), "restart": changed}
        record(state)
        try:
            if changed:
                replace_file(API, new, 0o644)
                restart()
            switch(stage / "web")
            require(healthy(stage / "web"), "New site health check failed")
            record({"current": sha})
        except Exception:
            rollback(state)
            raise
        print("Activated", sha, "backend restarted" if changed else "backend session preserved")
    finally:
        if (SITE / "web").resolve() != stage / "web":
            shutil.rmtree(stage)


def main():
    os.umask(0o022)
    status = STATE / "status.json"
    state = json.loads(status.read_text()) if status.exists() else {}
    if "pending" in state:
        print("Recovering interrupted deployment")
        rollback(state)
        return
    sha = head()
    if sha == state.get("current"):
        print("Already deployed", sha)
        return
    require(sha != state.get("failed"), "This commit failed health checks. Push a fix or revert.")
    release = candidate(sha)
    if not release:
        print("Waiting for successful push workflow on", sha)
        return
    tag, digest = release
    blob = download(f"https://github.com/{REPO}/releases/download/{tag}/mylexicon.zip")
    activate(sha, digest, blob, state.get("current"))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"MyLexicon update failed: {error}")
