# MyLexicon

A single-owner English–Chinese vocabulary app with browser capture, offline edits, revision history and conflict resolution. A self-managed Linux VM serves the browser app and a private API. No GitHub Pages, Drive API, browser-to-Mac pairing or VPN is needed.

## Translate a passage

Choose **Translate** on Home or in the browser extension for a single translation you can copy. Text containing Chinese characters goes to English. English goes to Simplified Chinese. The answer appears as it arrives. Translate sends just the passage to your selected AI provider, skips the library search and leaves your saved entries unchanged. For selected text on a web page, right-click and choose **Translate only · 快速翻译**.

## Compare English translations

Enter a Chinese word, phrase or sentence on Home and choose **Look up**. For example, try **调用** or **我们需要确认一下**. Add context such as **在技术文档里** to narrow the choices. ChatGPT and DeepSeek are asked for 2–4 natural options when the meaning allows. Each choice gives a setting, Chinese usage guidance and any change in meaning. For short expressions, look for a typical pairing such as *call a function* or *invoke a method*.

Use **Copy** for one English expression or save the set as one searchable entry.

## Look up saved expressions

**Look up** shows exact and related matches together for English and Chinese searches. Related expressions and translations appear before mentions in notes or examples. Expand a row for its full entry, or use **Show more** to see the next matches.

Choose **Ask AI** to request a fresh answer while keeping the saved matches visible. Only the submitted query goes to the model. **Save as new entry** keeps the originals intact. If there are no matches, Look up asks AI automatically.

## Learn word forms

Word lookups show applicable forms for the main English meaning. For example, **write** has *wrote*, *written*, *writes* and *writing*. **Good** has *better* and *best*. Countable nouns include a plural. Search for a saved form like *written* to find its entry.

For an older word, look it up and choose **Ask AI**. If the word and part of speech match and the saved entry has no forms, choose **Add forms to saved word**. This keeps your definition, notes and review history. You can also add or correct individual forms under **Edit → Word forms**.

## Sign in to ChatGPT for Oracle from your Mac

Use this for the first connection, an account switch or a prompt to reconnect. If the website already shows the right account as **Connected**, you can use MyLexicon on your phone or computer without running the helper.

1. Stop `npm run dev:ai` and any existing SSH tunnel using port 1455. Leave Oracle running.
2. Double-click **Connect MyLexicon.command** in the project folder, or run these commands in Mac Terminal.

   ```bash
   cd ~/Projects/MyLexicon
   npm run chatgpt:connect
   ```

3. Keep Terminal open. The helper starts a temporary SSH tunnel and opens [MyLexicon Settings](https://mylexicon.ethanyxw.dev/?view=settings). Sign in with your Google owner account if prompted.
4. On the same Mac, open **Settings → AI provider → ChatGPT subscription**. To reconnect, select the saved account. To change accounts, choose **Switch account** if connected, then select a saved account or **Add another account or workspace**.
5. Select **Continue with ChatGPT**, allow the popup and authorize plan usage. Return to MyLexicon and check the connected email. The helper closes the tunnel automatically after sign-in. It also stops after ten minutes or when you press Ctrl+C.

If iPhone Safari shows a connection error at `127.0.0.1:1455`, close that sign-in tab. The callback points to the device that opened it. Start the helper and complete the entire ChatGPT sign-in on the same Mac. Return to the iPhone and use **Settings → AI provider → Check connection** or reload MyLexicon. Choose a model on the phone if prompted and retry the lookup. The Search widget token is independent of ChatGPT sign-in.

**Persistent** means Oracle can renew access after a restart. If you see **Session only**, follow [Persistent ChatGPT on Oracle](#persistent-chatgpt-on-oracle) once to enable encrypted storage.

The helper expects one `backups/oracle-ssh-key-*.key` and defaults to `ubuntu@mylexicon.ethanyxw.dev`. To override these, export `MYLEXICON_SSH_KEY` and `MYLEXICON_SSH_TARGET` in the same terminal before running the command. If the browser reports that 127.0.0.1 refused the connection, cancel sign-in and restart the helper. Wait for **Tunnel ready** before retrying. Keep port 1455 private.

For a separate development session on your Mac, see [Local ChatGPT testing](#local-chatgpt-testing).

## Development

Use a maintained Node.js 24 or newer and npm. On your development computer run

```sh
npm ci
npm test
npm run dev
```

The Vite preview at http://127.0.0.1:5173 is local-only. It uses its own browser database and has no Google session, server sync or subscription service. Use it to test the interface, manual entries, search, JSON import/export and optional API-key providers. Never expose Vite, the project folder or this preview to the internet.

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

4. Verify the site and sync. Web-only updates keep the API running. If the compiled backend changes, the updater restarts it. Sign back into Google. A persistent ChatGPT connection renews on demand. Session-only connections need another sign-in.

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
- **Server metadata** includes the owner subject, change IDs, sync checkpoints and optional ChatGPT registration identifiers, account numbers and email labels. Entries can include saved page titles, addresses, reading context and AI provenance. Deleted and edited versions remain in the history. Model and display preferences stay on each device.
- **Library storage** uses `.state/lexicon.db` for the local API and `/var/lib/mylexicon/lexicon.db` under systemd. The development preview uses separate browser storage. Keep manual JSON exports private. No scheduled backup runs.

## Word pronunciation

Use **Settings → Pronunciation** to choose British and American English voices independently. Tap either speaker to compare “schedule” at normal speed. Each choice applies to the matching UK or US speaker in MyLexicon and Capture 0.6.1 or later in the same browser profile. Choose **Automatic** to reset either accent. The iPhone widget uses Scriptable’s system voice.

## Glance on iPhone

Glance displays English and Chinese together on a large or medium Home Screen widget. It cycles through synced Library and Revisit entries in stable ID order. In a full rotation of a mixed batch, each sentence gets two turns and each word or phrase gets one. Extra turns are spaced about half a batch apart. Batches with fewer than three entries or only sentences keep their original order to avoid immediate repeats. A download can interrupt a rotation, so the actual ratio varies. Glance skips deleted or conflicting entries, entries with blank English text and captures still awaiting an explanation. If the Chinese meaning is missing, Glance says so. Long entries may be shortened. Neither viewing nor skipping records a rating.

The large widget shows the domain, speaking or writing classification, and typical situations from saved register and usage guidance. MyLexicon does not measure usage frequency. For words and phrases it adds the part of speech, UK and US IPA (or a legacy pronunciation), and the shortest distinct English example with its paired translation when space allows. Sentences have more room for the translation. The medium layout stays compact.

Both sizes show saved word forms with compact Chinese labels such as *过去式 wrote · 过去分词 written*. Tap the card to see the full list if it gets cut short. The widget feed and local cache include this display text.

Missing details are skipped. Edit the saved entry to fill them in. New lookups request a typical setting and short examples. The widget makes no AI requests and leaves existing records unchanged.

- Tap **↻ Next** to advance without leaving the Home Screen. The widget uses the local batch when available and schedules the next automatic change about 30 minutes later. This [interactive button](https://scriptable.app/docs/reference/widgetstack/) requires iOS 17 or later and a version of Scriptable with widget actions.
- Tap the **speaker** after a word’s IPA to try playback directly on the Home Screen. On medium widgets and words without IPA, the speaker follows the word. This experimental action requires iOS 17 or later and Scriptable widget actions. It reads the cached word without downloading or advancing cards, changing the rotation timer or recording a review.
- The speaker runs only a widget action and never opens Scriptable. It is hidden when the widget lacks speech or interactive controls. Glance uses [Scriptable’s system voice](https://scriptable.app/docs/reference/speech/). If iOS blocks audio or the widget stays silent, you can open the full entry separately for UK and US playback.
- Tap elsewhere on the card to open the full saved entry in MyLexicon. The URL fragment contains the encoded record ID. It carries no credential. The browser requires owner sign-in and uses tab storage for up to five minutes to return to the entry after login. A moved or edited record opens in its current form. Deleted records and conflicts show an explanation.

### Set up

1. Deploy the web app and API from the same release. No new environment variables are needed. Local Vite previews have no widget feed.
2. On your iPhone, install [Scriptable](https://apps.apple.com/app/id1405459188). Sign in to your deployed MyLexicon site in Safari. Under **Settings → iPhone widget**, tap **Copy script**. Paste it into a new Scriptable script named **MyLexicon** and save it.
3. Back in Settings, tap **Create token**, then **Copy token**. Run the script in Scriptable, verify the site address and paste the token into the secure prompt. Check the preview and hide the token in Settings. If you leave Settings before copying it, revoke the old token and create another.
4. Add a **large** Scriptable widget to the Home Screen. Edit the widget and select the **MyLexicon** script. Run the script inside Scriptable for **Refresh and preview**, **Replace token** or **Forget this phone**.

To upgrade, update Scriptable and paste the latest script from Settings over your existing script. Save it, choose **Refresh and preview** and add a large widget if you previously used medium. You can keep your existing token. Keep the token out of the script, widget parameters and URLs.

### Refresh and privacy

- Glance requests a change about every 30 minutes. [iOS controls refresh timing](https://scriptable.app/docs/reference/listwidget/). The script caches up to 48 entries in Scriptable’s local library directory. After four hours it requests a new batch starting after the last regular entry. A pending extra sentence gets its turn before the scheduled download. An empty library is checked again on the next rotation. A failed download can use a batch less than 24 hours old. iOS may continue displaying the last snapshot until the script runs again.
- One read-only token stays active across browser sign-outs and server restarts until revoked. The server stores its digest in SQLite. Scriptable stores the token in [Keychain](https://scriptable.app/docs/reference/keychain/). Use only trusted scripts and devices. Anyone with the token can read the feed, and anyone looking at your Home Screen may see saved text.
- **Revoke token** stops new downloads on every phone. The script clears local data when the server rejects the token. To remove data immediately, choose **Forget this phone** in Scriptable and remove the Home Screen widget. Revoke separately in MyLexicon. Removing a widget alone leaves its credentials in place.
- The feed accepts a bearer token only at `GET /api/widget/entries`. The optional `X-Widget-After` header carries the last regular entry’s cursor so extra sentence turns never skip other entries. Existing tokens can read the expanded feed after deployment. Both widget sizes cache the same batch with the cursor, English and Chinese excerpts, entry type, collection and the learning details above. The feed excludes free-form context, captured passages, source URLs, private notes, history and AI access. Browser captures also omit the passage-specific usage explanation. Review saved examples and usage guidance before displaying them on a shared screen.

### Check on an iPhone

On a word card, tap the speaker. Check that the whole word is audible while the Home Screen stays visible. Tap again to replay it. Verify that neither tap opens an app or advances the card. Repeat in airplane mode with a fresh cache. The browser preview tests the browser voice only.

With at least two synced entries, press **Next** on the Home Screen and verify the card changes in place. Tap the new card and verify that the displayed record opens, including after Google sign-in. Check **Next** in airplane mode while the cache is fresh. Reconnect, revoke the token in Settings and use **Refresh and preview** to confirm the access-ended message. Create a fresh token to reconnect. Automated tests use mock Scriptable objects and a temporary server database.

## Search on iPhone

Tap **MyLexicon Search** on your Home Screen to open a text prompt in Scriptable. Enter English or Chinese and tap **Search**. MyLexicon opens in your browser and runs the lookup automatically. It checks saved entries first and asks your selected AI provider if needed. Use **Edit search** to change the query. New AI answers remain drafts until you save them.

Tap **Cancel** to dismiss the prompt without sending your text or opening the website. Scriptable stays open. Swipe up from the bottom of the screen or press the Home button to return to the Home Screen.

### Set up the search widget

1. Install [Scriptable](https://apps.apple.com/app/id1405459188) and sign in to MyLexicon in Safari. For AI lookups, choose a provider and model in Settings.
2. In **Settings → iPhone search widget**, tap **Copy search script**. In Scriptable, create a script named **MyLexicon Search**, paste the script and save it. Keep Glance separate.
3. In MyLexicon, tap **Create search token**, then **Copy search token**. Run **MyLexicon Search** in Scriptable, verify the site address and paste the token into the secure prompt.
4. Add a small or medium **Scriptable** widget to your Home Screen. Touch and hold it, tap **Edit Widget** and choose **MyLexicon Search**.

To update, paste the latest [search script](widget/MyLexiconSearch.js) over your existing **MyLexicon Search** script and save it. Keep your current widget and Search token.

Search requires an internet connection. The server keeps submitted text in memory for up to five minutes. Scriptable opens a one-time link containing a random ID. If prompted, sign in to MyLexicon before the link expires. If it expires or the server restarts, submit the search again.

Scriptable stores the Search token in Keychain. It can only submit queries. **Revoke search token** disables it and clears pending searches without affecting Glance.

## AI and capture

Edit the [AI instructions and response field descriptions](src/ai/prompts/README.md) in Markdown.

**Look up** checks saved matches first. Review new AI answers before saving. Under **Settings → AI provider**, choose ChatGPT subscription if enabled, or supply a DeepSeek API key for this tab. Select a compatible model. Key-based requests go directly from the browser to that provider. The app never falls back to another provider or billing method.

The ChatGPT connection is shared across the owner's Google-authorized devices. Check [eligibility](https://developers.openai.com/siwc/quickstart) and [self-hosted VM requirements](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms). Set `ENABLE_CHATGPT=true` in `/etc/mylexicon/server.env` and restart the service. By default the grant is memory-only. Local development always uses a separate memory-only grant.

### Persistent ChatGPT on Oracle

1. Deploy the new backend and web app through the existing updater. Wait until GitHub Actions succeeds and the VM has picked up the release. The updater does not install systemd configuration.
2. On your Mac, from this checkout, set the two shell variables below. Use your existing verified SSH host and actual key path. Keep the private key on the Mac. The activation command runs a local script as root on the VM and restarts MyLexicon, ending current Google sessions.

```bash
export MYLEXICON_SSH_TARGET=ubuntu@mylexicon.ethanyxw.dev
export MYLEXICON_SSH_KEY="$PWD/backups/your-private-key.key"
ssh -i "$MYLEXICON_SSH_KEY" "$MYLEXICON_SSH_TARGET" 'sudo -n bash -s' < deploy/enable-chatgpt.sh
```

3. Follow [Sign in to ChatGPT for Oracle from your Mac](#sign-in-to-chatgpt-for-oracle-from-your-mac). Verify **Persistent** in Settings before authorizing.
4. Verify permissions and restart once. Sign back into Google, open AI settings and refresh the model list. Confirm it loads without a ChatGPT login or tunnel.

```bash
ssh -i "$MYLEXICON_SSH_KEY" "$MYLEXICON_SSH_TARGET" \
  'sudo stat -c "%a %U:%G %n" /etc/mylexicon/chatgpt.key /var/lib/mylexicon/chatgpt.enc && sudo systemctl restart mylexicon'
```

Expect mode 600 on both files, owned by root and mylexicon respectively. The root-only random key reaches the service through systemd LoadCredential. The AES-256-GCM file holds the current refresh token and account metadata, bound to the instance, origin and Google owner. Access tokens stay in memory. Keep both files out of releases, logs and library exports. Protect VM snapshots too. A compromised service or root account could still use the credentials.

The service refreshes on demand and atomically replaces the encrypted record. A revoked or expired session requires another sign-in. **Disconnect on all devices** removes the local credential and attempts remote revocation. If revocation fails, disconnect MyLexicon in ChatGPT settings. To disable persistence, disconnect first, then remove only `/etc/systemd/system/mylexicon.service.d/chatgpt.conf` and run `sudo systemctl daemon-reload && sudo systemctl restart mylexicon`. Keep the original key. If storage cannot be opened, verify the key, domain and owner configuration before trying to reset anything. Never print the key or credential contents.

## Browser capture

For faster extension responses, open **Settings → AI provider → Extension model** in MyLexicon. Choose a lightweight model from your connected provider. The next extension lookup or translation uses that choice. Home and Revisit keep using **AI model**. Choose **Same as app** to follow the main model again. This browser remembers each provider’s choice separately.

Download MyLexicon Capture from Settings after deploying the matching app. Click the extension icon, type or paste English or Chinese and press **Enter** to look it up in the popup. Use **Shift+Enter** for a new line. If text is already selected on a supported page, the popup explains it immediately.

In the same browser profile, select a word, phrase or sentence and press **Alt+L** for a Chinese explanation or English translation. Use **Alt+Shift+L** for Quick Save to Revisit without calling AI. On macOS, use Option for Alt. Version 0.1 used the second shortcut for explanations. Check your assignments after updating.

In **Revisit → Captured**, choose **Explain with AI** to preview a meaning, then **Keep explanation** or dismiss it. You can also edit a capture manually. **Ready** entries can move into Library. See [installation, privacy and side panel instructions](extension/README.md).

## Code map

| Area | Files |
| --- | --- |
| Owner authentication and request limits | `src/server/identity.ts`, `src/server/service.ts` |
| Search widget and Home lookup | `widget/MyLexiconSearch.js`, `src/server/widget.ts`, `src/data/entryLink.ts`, `src/components/AIQuery.tsx` |
| Glance widget, feed and setup | `widget/MyLexicon.js`, `src/server/widget.ts`, `src/components/WidgetSettings.tsx` |
| SQLite, conflict-safe sync and local storage | `src/server/database.ts`, `src/data/`, `src/domain/` |
| Subscription connection | `src/server/plan.ts`, `src/server/planStore.ts`, `src/ai/chatgpt/` |
| Browser capture | `src/capture/`, `extension/` |
| HTTPS and installation | `deploy/`, `scripts/release.mjs` |
