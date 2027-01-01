# MyLexicon Capture 0.7.0

Click the toolbar icon, type or paste English or Chinese, then press **Enter** or click **Look up · 查询**. Use **Shift+Enter** for a new line. Results appear below the input. Choose **快速收藏** to save typed text to Revisit without AI.

Choose **Translate · 翻译** in the popup or **快速翻译** in the side panel for one translation you can copy. To translate highlighted text directly, right-click it and choose **Translate only · 快速翻译**. This opens the side panel and sends only the selection to your chosen AI provider. The result streams in and stays out of your library. Update the web app and reload its tab to enable translation.

When reading, select a word, phrase or sentence and use either shortcut.

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| Explain English in Chinese or translate Chinese to English | Option+L | Alt+L |
| Quick Save to Revisit without AI | Option+Shift+L | Alt+Shift+L |

## Install or upgrade

1. Update the MyLexicon web app and API together, then reload the MyLexicon tab. Use Chrome 116 or newer, or a compatible Chromium browser with extension side panels.
2. Download the extension from MyLexicon Settings. Unzip it and keep the folder. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`. To update an unpacked copy, replace its files and click **Reload**. Refresh open reading pages.
3. Sign in to MyLexicon in the same browser profile. The extension can open a background tab. For DeepSeek, keep the tab with the key open. To use ChatGPT, connect it in MyLexicon and choose a model. Quick Save works without a provider.
4. Check the assigned shortcuts in **Extension options**. Version 0.1 used Alt+Shift+L to explain. The browser may retain a previous binding or leave a conflicting command unassigned. Adjust both in `chrome://extensions/shortcuts` or the equivalent page in your browser.

## Extension model

In MyLexicon, open **Settings → AI provider → Extension model**. Pick a lightweight model for extension lookups and translations or keep **Same as app**. This setting applies to new AI requests from the popup, side panel, keyboard shortcuts and context menus in this browser. Saved explanations and Quick Save still work without an AI request.

## Read and collect

- If text is already selected on a supported page, clicking the toolbar icon fills the box and explains it immediately. Type to replace it. Even when the browser blocks page access, you can still use the box. The selection’s right-click menu also offers Quick Save and **Open in side panel**. Highlighting text alone does nothing.
- The toolbar popup, side panel and selection card use the UK and US voices from **MyLexicon → Settings → Pronunciation** in this browser profile. Each tap checks the connected tab for changes. If the tab is unavailable, the reader keeps the last choices for that lookup. If a voice is missing, Capture tries another local voice with the same accent.
- Use **展开解释** for usage, examples and alternatives when available. A streamed preview can appear before the complete answer. Choose **加入 Revisit** to save a complete explanation, or **保存释义** to fill a previous Quick Save. Escape and clicking outside the floating card dismiss it.
- **Quick Save** adds the selection immediately. Use **撤销** while the confirmation is visible. Undo expires after 30 seconds at most and refuses to overwrite newer changes. **先收藏** switches a lookup to Quick Save. A running lookup may already have used AI.
- When a PDF viewer or embedded document prevents selection access, right-click the pinned extension icon, choose **Open in side panel** and paste text. Some viewers also supply selected text through the context menu. Pasted or edited text has no automatic source link. The extension does not extract PDF files or perform OCR.

## Study in Revisit

Open **Captured** and choose **Explain with AI** and **Keep explanation**, or **Edit manually**. Dismissing a preview leaves the saved selection intact. **Ready** shows completed items. Use **Learn this expression**, **Move to Library** or **Discard**. Unexplained captures stay out of lookup answers and Glance.

Repeated Quick Saves of the same selection, passage and source increment its encounter count. Different passages or source paths stay separate for comparison. A matching saved explanation can be read without AI. Existing Library items stay there. Search by expression, meaning, source title or URL.

## Data and connection

- Capture runs on demand using active-tab access. The hosted ZIP grants persistent host access only to the configured MyLexicon origin. The extension stores the service address and temporary routing information. API keys and login credentials stay with MyLexicon.
- A new AI lookup sends up to 5,000 characters. Only unedited page selections can include nearby text. Typed and edited queries have no page context or source link. The page title and URL are excluded from the provider request. Avoid submitting sensitive passages. Unsaved explanations expire after 30 minutes or when the service tab reloads or closes.
- Saved items include the original selection, context, timestamp and, when available, the title and source URL without query or fragment. Paths can still contain personal information. MyLexicon writes to its local database before confirming and uses normal sync, backups and revision history. Undo adds a compensating revision. It does not erase history.
- An unlocked service tab is needed to save. If you lose connectivity, keep it open for local saves and cached explanations. If a save fails, retry or check Revisit before leaving the page.

## Development

Run `npm run dev` and load the repository’s `extension` folder for the default local service at `http://127.0.0.1:5173/`. Use `npm run dev:ai` for the local ChatGPT bridge. The local and hosted libraries are separate. Run `npm test` for service, routing, storage and sync coverage. Set `APP_ORIGIN` to your HTTPS origin without a trailing slash for `npm run release`. The hosted extension is packaged at `dist/web/mylexicon-capture.zip`.
