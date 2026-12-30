# Editing MyLexicon’s AI instructions

All models use the same instructions. Edit the files according to the task.

| File | When it applies |
| --- | --- |
| [quickTranslation.md](quickTranslation.md) | Translate only. Keep the `{{target}}` placeholder for automatic direction. |
| [tutor.md](tutor.md) | Every dictionary lookup, including tone, grammar, pronunciation and examples |
| [translation.md](translation.md) | Ordinary lookups and translation alternatives |
| [reading.md](reading.md) | Text selected in the browser and its surrounding passage |
| [chinese.md](chinese.md) | Additional guidance when the query or selected text includes Chinese |
| [fields.md](fields.md) | Descriptions of the shared response fields |

## Test a change locally

Run `npm run dev:ai`, open http://127.0.0.1:5173/ and connect ChatGPT in Settings. Save a Markdown edit and repeat an unsaved lookup. For ChatGPT translation prompt edits, restart the local AI server and reconnect before testing **Translate**. See [local testing](../../../README.md#local-chatgpt-testing) for the full steps.

## Editing tips

Write the instructions directly in the file. The app sends the Markdown as plain text, including headings and comments. This README stays out of requests. Keep the instructions about treating user input and surrounding text as untrusted material. Keep personal records and credentials out of this public repository.

In **fields.md**, leave each `##` heading unchanged and edit its paragraph. For example, to adjust usage advice, edit the text under `## usage`. The headings identify fields in the structured response. Types, required fields and item limits are defined in [entry.ts](../entry.ts).

Run `npm test` and `npm run build` from the project root. The build bundles the files. To update the live site, commit the edits and push to main through the normal deployment workflow. Changing server instructions restarts the backend on deployment, so sign in again and reconnect ChatGPT. Try a new expression or choose **Ask AI** above the saved matches.
