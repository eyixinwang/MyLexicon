# MyLexicon

A single-owner English–Chinese vocabulary app with browser capture, offline edits, revision history, conflict resolution and spaced repetition. A self-managed Linux VM serves the browser app and a private API. No GitHub Pages, Drive API, browser-to-Mac pairing or VPN is needed.

## Development

Use a maintained Node.js 24 or newer and npm. On your development computer run

```sh
npm ci
npm test
npm run dev
```

The Vite preview at http://127.0.0.1:5173 is local-only. It uses its own browser database and has no Google session, server sync or subscription service. Use it to test the interface, manual entries, search, review, JSON import/export and optional API-key providers. Never expose Vite, the project folder or this preview to the internet.

`npm run build` type-checks the project and creates `dist/web` and `dist/api/main.js`. Only the web directory is public. `npm run release` also prepares the Ubuntu installer archive at `dist/mylexicon.tar.gz`. On the VM the installer configures the capture extension for the exact domain, regenerates the service worker and installs systemd services. No package installation from npm is required on the VM.

## Local ChatGPT testing

Run `npm run dev:ai` on the Mac and open http://127.0.0.1:5173/. Both local modes use this address and browser library. Stop one with Ctrl+C before starting the other. Local AI has no Google login or Oracle sync routes. The tab that starts ChatGPT sign-in keeps a random session key across reloads. If you close that tab while connected, restart the command and sign in again.

1. Close any SSH tunnel or other sign-in listener using local port 1455. Leave the Oracle service running.
2. Under **Settings → AI provider**, choose **ChatGPT subscription** and **Continue with ChatGPT**. Authorize plan usage in the popup, return to the app and choose a model. Real queries use your account’s plan allowance or enabled credits.
3. Edit the [Markdown instructions](src/ai/prompts/README.md) and save. The next AI lookup loads the updated instructions. Use an unsaved query and discard the draft to compare repeated runs. A page reload may clear an unsaved draft. The server session stays active.
4. Use **Disconnect locally** to disconnect or press Ctrl+C to stop. On a new run, reload the page and sign in again.

Entries and model preferences stay in this browser at the local address. The process holds ChatGPT tokens in memory and stores a separate host ID and registration metadata in `.state/development/ai.db`. Keep this database separate from Oracle. If testing browser capture, point the extension at `http://127.0.0.1:5173/` and keep the unlocked tab open.

## Ubuntu installation

Use a dedicated Ubuntu VM with Caddy, curl and xz-utils. Point a hostname at the VM and register `https://YOUR_HOST/api/auth/callback` as the Google web client redirect URI. Copy the release archive to the VM. It contains no personal library.

1. Verify the archive checksum against the release output. Extract into an empty directory and run `bash node24.sh` there.
2. Create `/etc/mylexicon` with mode 0750. Create a root-owned `server.env` with mode 0600 on the VM. Use one `NAME=value` per line for `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `OWNER_EMAIL`. For accounts outside Gmail and Workspace, also supply the verified `OWNER_GOOGLE_SUB`. ChatGPT defaults to disabled. Keep existing configuration on upgrades.
3. Run `sudo bash install.sh YOUR_HOST` with the hostname alone. This replaces the default Caddy site. Allow inbound TCP 80 and 443 for HTTPS and keep the API and callback ports private.
4. Verify owner sign-in. For a fresh server, import your latest JSON through Settings → Backup & restore, sync and check the library from another device.

## Automatic updates on Oracle

This optional setup targets the existing installation at `mylexicon.ethanyxw.dev` and the public `eyixinwang/MyLexicon` repository. GitHub Actions tests pull requests to `main`. A successful push to `main` also publishes a public prerelease containing the web app and compiled API. Only the publishing job gets repository write access. The VM makes outbound HTTPS requests about every five minutes. No extra inbound ports, GitHub runner on the VM, SSH key in Actions or GitHub token on the VM are needed.

**Trust boundary.** Anyone able to put code on `main` can change the app that handles the library and login credentials. Protect your GitHub account, restrict writes and force pushes to `main`, and consider requiring pull requests with the `check` status. Review dependency and workflow changes carefully. The VM verifies the current commit, repository ID, successful push run, package SHA-256 from [Actions metadata](https://docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts) and allowed file paths. This relies on GitHub and the trusted branch. There is no independent signing key.

### Activate once

1. Sync and export a private JSON copy in Settings. Check that the existing site works. The VM needs Python 3.9+, curl, the original installation layout and noninteractive sudo for the Ubuntu account.
2. Push the reviewed changes to `main`. In [Actions](https://github.com/eyixinwang/MyLexicon/actions/workflows/delivery.yml), wait for **check** and **publish** to pass for that commit. GitHub success confirms publication. Deployment status lives on the VM.
3. From that same checkout on the Mac, run the command below using your existing key and VM address. Verify the SSH host key if prompted. This installs three files from the committed version, starts the first deployment and enables the timer only after confirming the deployed commit.

```sh
bash deploy/enable-updates.sh /path/to/private.key ubuntu@VM_HOST
```

4. Verify the site and sync. Web-only updates keep the API running. If the compiled backend changes, the updater restarts it. Sign back into Google and reconnect ChatGPT through the SSH tunnel if enabled.

### Inspect and recover

On the VM, compare `current` with the commit on GitHub. To poll immediately, run `sudo systemctl start mylexicon-update.service`.

```sh
systemctl list-timers mylexicon-update.timer
sudo journalctl -u mylexicon-update.service -n 30 --no-pager
sudo cat /var/lib/mylexicon-delivery/status.json
```

- Failed or unfinished CI leaves the existing site in place. If a publication fails or the Actions artifact expires before installation, choose **Re-run all jobs** on the latest push.
- The updater checks the home page and the unauthenticated API response over local HTTPS before and after switching. A failed switch restores the previous files. An interrupted switch triggers recovery on the next run. A failed commit is blocked until a different commit arrives. Push a fix or revert the offending change on `main`.
- Rollback covers app files only. SQLite, credentials and Caddy configuration stay in place. Plan schema changes separately and keep them compatible with the previous backend.
- To pause future deployments run `sudo systemctl disable --now mylexicon-update.timer`. Let any active update finish. Resume with `sudo systemctl enable --now mylexicon-update.timer`. The updater, systemd units, Caddy and Node are maintained manually. Re-run the activation command after reviewing updater changes.

To reproduce the package tests locally from a clean checkout after `npm ci` and `npm test`, run

```sh
APP_ORIGIN=https://mylexicon.ethanyxw.dev npm run release
(cd dist && zip -q -X -D -r mylexicon.zip web api/main.js)
python3 -B deploy/test_update.py
```

## Storage and access

- **Owner sign-in** uses Google OpenID Connect with the `openid email` scopes. The server verifies the ID token and configured owner, then binds the database to the stable Google subject. Cookies expire in seven days at most. Sessions also end on logout or process restart.
- **Library** changes go to IndexedDB immediately. MyLexicon sends pending changes to SQLite after edits, when the app opens, on reconnect, on becoming visible and once a minute while visible. Settings includes **Sync now**. Each change has an immutable ID. Replays are safe and simultaneous edits remain visible under **Conflicts**.
- **Offline use** works inside an already unlocked tab until sign-in expires. Reopening the app requires online authentication. Signing out clears the app session and tab keys. Downloaded records stay on the device, including any pending edits. Use a trusted browser with a device lock. Clear site data only after exporting and checking sync.
- **Server metadata** includes the owner subject, change IDs, sync checkpoints and optional ChatGPT registration identifiers. Entries can include saved page titles, addresses, reading context and AI provenance. Deleted and edited versions remain in the history. Model and display preferences stay on each device.
- **Library storage** uses `.state/lexicon.db` for the local API and `/var/lib/mylexicon/lexicon.db` under systemd. The development preview uses separate browser storage. Keep manual JSON exports private. No scheduled backup runs.

## AI and capture

Edit the [AI instructions and response field descriptions](src/ai/prompts/README.md) in Markdown.

Saved matches are checked first. Review new AI answers before saving. Under **Settings → AI provider**, choose ChatGPT subscription if enabled, or supply a DeepSeek API key for this tab. Select a compatible model. Key-based requests go directly from the browser to that provider. The app never falls back to another provider or billing method.

The optional ChatGPT connection is shared only between the owner's authorized devices. Initial sign-in uses a temporary SSH tunnel. The server renews the grant on demand while running. **Disconnect on all devices** clears it and attempts revocation. Server restarts require fresh sign-in. Check [eligibility](https://developers.openai.com/siwc/quickstart) and [self-hosted VM requirements](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) before setting `ENABLE_CHATGPT=true`. Restart the service after changing configuration. During sign-in, forward local `127.0.0.1:1455` on the browser computer to `127.0.0.1:1455` on the VM over SSH.

Download the browser extension from your deployed site's Settings. Keep MyLexicon open in the same browser profile. Select text on a page, then use **Explain in Chinese · MyLexicon**. Only the selection and a short surrounding passage go to the chosen AI provider. Saving adds the item to Revisit. See [extension instructions](extension/README.md).

## Code map

| Area | Files |
| --- | --- |
| Owner authentication and request limits | `src/server/identity.ts`, `src/server/service.ts` |
| SQLite, conflict-safe sync and local storage | `src/server/database.ts`, `src/data/`, `src/domain/` |
| Subscription connection | `src/server/plan.ts`, `src/ai/chatgpt/` |
| Browser capture | `src/capture/`, `extension/` |
| HTTPS and installation | `deploy/`, `scripts/release.mjs` |
