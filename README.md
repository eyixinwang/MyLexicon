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

## Ubuntu installation

Use a dedicated Ubuntu VM with Caddy, curl and xz-utils. Point a hostname at the VM and register `https://YOUR_HOST/api/auth/callback` as the Google web client redirect URI. Copy the release archive to the VM. It contains no personal library.

1. Verify the archive checksum against the release output. Extract into an empty directory and run `bash node24.sh` there.
2. Create `/etc/mylexicon` with mode 0750. Create a root-owned `server.env` with mode 0600 on the VM. Use one `NAME=value` per line for `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `OWNER_EMAIL`. For accounts outside Gmail and Workspace, also supply the verified `OWNER_GOOGLE_SUB`. ChatGPT defaults to disabled. Keep existing configuration on upgrades.
3. Run `sudo bash install.sh YOUR_HOST` with the hostname alone. This replaces the default Caddy site. Allow inbound TCP 80 and 443 for HTTPS and keep the API and callback ports private.
4. Verify owner sign-in. For a fresh server, import your latest JSON through Settings → Backup & restore, sync and check the library from another device.

## Storage and access

- **Owner sign-in** uses Google OpenID Connect with the `openid email` scopes. The server verifies the ID token and configured owner, then binds the database to the stable Google subject. Cookies expire in seven days at most. Sessions also end on logout or process restart.
- **Library** changes go to IndexedDB immediately. MyLexicon sends pending changes to SQLite after edits, when the app opens, on reconnect, on becoming visible and once a minute while visible. Settings includes **Sync now**. Each change has an immutable ID. Replays are safe and simultaneous edits remain visible under **Conflicts**.
- **Offline use** works inside an already unlocked tab until sign-in expires. Reopening the app requires online authentication. Signing out clears the app session and tab keys. Downloaded records stay on the device, including any pending edits. Use a trusted browser with a device lock. Clear site data only after exporting and checking sync.
- **Server metadata** includes the owner subject, change IDs, sync checkpoints and optional ChatGPT registration identifiers. Entries can include saved page titles, addresses, reading context and AI provenance. Deleted and edited versions remain in the history. Model and display preferences stay on each device.
- **Library storage** uses `.state/lexicon.db` for the local API and `/var/lib/mylexicon/lexicon.db` under systemd. The development preview uses separate browser storage. Keep manual JSON exports private. No scheduled backup runs.

## AI and capture

Saved matches are checked first. Review new AI answers before saving. Under **Settings → AI provider**, choose ChatGPT subscription if enabled, or supply a Gemini, OpenAI API, DeepSeek or OpenRouter key for this tab. Select a compatible model. Key-based requests go directly from the browser to that provider. The app never falls back to another provider or billing method.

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
