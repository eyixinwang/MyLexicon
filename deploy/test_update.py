"""Exercise delivery with a real CI package, fake GitHub and an isolated VM layout."""
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import update

SHA = "a" * 40
PACKAGE = Path(__file__).resolve().parents[1] / "dist/mylexicon.zip"


class Delivery(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.package = PACKAGE.read_bytes()
        cls.digest = hashlib.sha256(cls.package).hexdigest()
        with zipfile.ZipFile(PACKAGE) as z:
            cls.backend = z.read("api/main.js")
            cls.index = z.read("web/index.html")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        for name in ("SITE", "STATE", "API"):
            self.mock(name, root / name)
        update.SITE.mkdir()
        update.STATE.mkdir()
        update.API.write_bytes(b"old API")
        self.old = update.SITE / "release.12345678"
        self.old.mkdir()
        (self.old / "index.html").write_bytes(b"old HTML")
        self.link = update.SITE / "web"
        self.link.symlink_to(self.old)
        self.status = update.STATE / "status.json"
        self.run = dict(id=42, run_attempt=2, status="completed", conclusion="success",
                        path=update.WORKFLOW, event="push", head_branch="main", head_sha=SHA,
                        repository={"id": update.REPO_ID}, head_repository={"id": update.REPO_ID})
        self.artifact = dict(name="mylexicon-2-" + self.digest, expired=False)
        self.download = self.mock("download", side_effect=self.fetch)
        self.restart = self.mock("restart")
        self.health = self.mock("healthy", return_value=True)

    def mock(self, name, *args, **kwargs):
        replacement = patch.object(update, name, *args, **kwargs)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def fetch(self, url):
        api = "https://api.github.com/repos/eyixinwang/MyLexicon/"
        if url == api + "git/ref/heads/main":
            return json.dumps(dict(ref="refs/heads/main", object={"sha": SHA}))
        if url == api + f"actions/workflows/delivery.yml/runs?event=push&branch=main&head_sha={SHA}&per_page=1":
            return json.dumps({"workflow_runs": [self.run]})
        if url == api + "actions/runs/42/artifacts":
            return json.dumps({"artifacts": [dict(name="mylexicon-1-" + "0"*64, expired=False),
                                             self.artifact]})
        if url == "https://github.com/eyixinwang/MyLexicon/releases/download/ci-42-2/mylexicon.zip":
            return self.package
        raise AssertionError(url)

    def test_first_install_and_repeat(self):
        update.main()
        self.assertEqual(update.API.read_bytes(), self.backend)
        self.assertEqual((self.link / "index.html").read_bytes(), self.index)
        self.assertFalse((self.link.resolve().parent / "api").exists())
        self.assertEqual(json.loads(self.status.read_text()), {"current": SHA})
        self.download.reset_mock()
        update.main()
        self.assertEqual(self.download.call_count, 1)
        self.restart.assert_called_once()

    def test_web_only_preserves_session_and_previous_site(self):
        update.API.write_bytes(self.backend)
        update.main()
        previous = self.link.resolve()
        untouched = update.SITE / "ci-12345678"
        untouched.mkdir()
        with patch.object(update, "head", return_value="b"*40):
            update.activate("b"*40, self.digest, self.package, SHA)
        self.assertTrue(previous.exists() and self.old.exists() and untouched.exists())
        self.assertNotEqual(self.link.resolve(), previous)
        self.restart.assert_not_called()

    def test_failed_or_pending_workflow(self):
        for conclusion in (None, "failure", "cancelled"):
            self.run["conclusion"] = conclusion
            update.main()
        self.assertFalse(self.status.exists())
        self.restart.assert_not_called()

    def test_wrong_source(self):
        for change in (dict(head_repository={"id": 0}), dict(event="pull_request"),
                       dict(head_sha="b"*40), dict(path="other.yml"), dict(head_branch="other")):
            with patch.dict(self.run, change), self.assertRaisesRegex(RuntimeError, "identity"):
                update.main()
        self.restart.assert_not_called()

    def test_expired_or_replaced_package(self):
        with patch.dict(self.artifact, expired=True), self.assertRaisesRegex(RuntimeError, "digest"):
            update.main()
        self.package += b"tampered"
        with self.assertRaisesRegex(RuntimeError, "checksum"):
            update.main()
        self.assertEqual(self.link.resolve(), self.old)
        self.restart.assert_not_called()

    def test_rejects_unexpected_files_and_links(self):
        for name in ("web/../../escape", "web/server.env", "web/assets/index-link.js"):
            blob = io.BytesIO(self.package)
            with zipfile.ZipFile(blob, "a") as z:
                info = zipfile.ZipInfo(name)
                if name.endswith(".js"):
                    info.external_attr = 0o120777 << 16
                z.writestr(info, b"unexpected")
            digest = hashlib.sha256(blob.getvalue()).hexdigest()
            with self.assertRaisesRegex(RuntimeError, "path|regular file"):
                update.activate(SHA, digest, blob.getvalue(), None)
        self.assertFalse((update.SITE / "escape").exists())
        self.restart.assert_not_called()

    def test_newer_commit_during_download(self):
        self.mock("head", side_effect=[SHA, "b"*40])
        update.main()
        self.assertFalse(self.status.exists())
        self.assertEqual(self.link.resolve(), self.old)
        self.restart.assert_not_called()

    def test_unhealthy_existing_site(self):
        self.health.return_value = False
        with self.assertRaisesRegex(RuntimeError, "Existing site"):
            update.main()
        self.assertFalse(self.status.exists())
        self.restart.assert_not_called()

    def test_release_health_failure_and_quarantine(self):
        self.health.side_effect = [True, False, True]
        with self.assertRaisesRegex(RuntimeError, "New site"):
            update.main()
        self.assertEqual(self.link.resolve(), self.old)
        self.assertEqual(update.API.read_bytes(), b"old API")
        with self.assertRaisesRegex(RuntimeError, "Push a fix"):
            update.main()
        self.assertEqual(self.restart.call_count, 2)

    def test_interrupted_switch_recovers_before_polling(self):
        self.health.side_effect = [True, KeyboardInterrupt(), True]
        with self.assertRaises(KeyboardInterrupt):
            update.main()
        self.assertEqual(json.loads(self.status.read_text())["pending"], SHA)
        self.assertNotEqual(self.link.resolve(), self.old)
        self.download.reset_mock()
        update.main()
        self.download.assert_not_called()
        self.assertEqual(update.API.read_bytes(), b"old API")
        self.assertEqual(self.link.resolve(), self.old)
        self.assertEqual(json.loads(self.status.read_text())["failed"], SHA)


if __name__ == "__main__":
    unittest.main()
