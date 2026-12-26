// Loaded only by scripts/dev-ai.mjs. No production configuration or sync routes.
import { Library, RequestError } from './database'
import { Plan } from './plan'
import { aiRoutes, jsonHandler, limits, read } from './service'
import type { entrySpec } from '../ai/chatgpt/openai'

export function localAI(
  file: string,
  loadSpec: (reading: boolean) => Promise<ReturnType<typeof entrySpec>>,
) {
  let ownerKey: string | undefined
  const library = new Library(file)
  const plan = new Plan(library, undefined, loadSpec)
  const limit = limits()
  const ai = aiRoutes(plan, limit)
  const session = { subject: 'local', until: Infinity }
  const handle = jsonHandler(async (req, res) => {
    const key = req.headers['x-mylexicon-local']
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headers.host !== '127.0.0.1:5173' ||
      req.method !== 'POST' ||
      req.headers.origin !== 'http://127.0.0.1:5173' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
      typeof key !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(key)
    )
      throw new RequestError(403, 'Invalid local request.')
    limit('local', 360)
    const body = await read(req, 65536)
    // Bind the grant to the tab that started OAuth, including during the callback.
    if (plan.hasSessionOrPendingLogin() && key !== ownerKey)
      throw new RequestError(403, 'ChatGPT is in use in another local tab.')
    if (req.url === '/api/ai/start') ownerKey = key
    if (req.url === '/api/ai/status') return plan.status()
    return ai.route(req, res, req.url ?? '', session, body)
  })
  return {
    handle,
    callback: ai.callback,
    async close() {
      ai.callback.close()
      ai.callback.closeAllConnections()
      await plan.disconnect()
      library.close()
    },
  }
}
