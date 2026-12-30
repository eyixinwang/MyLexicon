import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import type { JWTVerifyGetKey } from 'jose'
import { PlanError } from '../ai/chatgpt/openai'
import type { LookupPreview } from '../ai/chatgpt/preview'
import { Library, RequestError } from './database'
import { clearLogin, clearSession, Identity, type Config, type OwnerSession } from './identity'
import { Plan } from './plan'
import {
  createWidgetToken,
  revokeWidgetToken,
  widgetFeed,
  widgetSearches,
  widgetStatus,
} from './widget'

const options = {
  requestTimeout: 20000,
  headersTimeout: 10000,
  keepAliveTimeout: 5000,
  maxHeaderSize: 16384,
}

export async function read(req: IncomingMessage, maximum: number) {
  if (req.headers['content-type'] !== 'application/json')
    throw new RequestError(415, 'Expected JSON.')
  const limit = () => new RequestError(413, 'Request too large.')
  if (Number(req.headers['content-length']) > maximum) throw limit()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maximum) throw limit()
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>
  } catch {
    /* reject below */
  }
  throw new RequestError(400, 'Invalid JSON.')
}

// Caddy overwrites the incoming client address. No trust in X-Forwarded-For.
export function limits() {
  const counts = new Map<string, number>()
  let reset = 0
  return (key: string, max: number) => {
    if (Date.now() >= reset) {
      counts.clear()
      reset = Date.now() + 60000
    }
    const n = (counts.get(key) ?? 0) + 1
    if ((counts.size >= 8192 && !counts.has(key)) || n > max)
      throw new RequestError(429, 'Too many requests. Try again in a minute.')
    counts.set(key, n)
  }
}

export function service(
  cfg: Config,
  file: string,
  keys?: { google: JWTVerifyGetKey; openai: JWTVerifyGetKey },
  storage?: { file: string; key?: Buffer },
) {
  const library = new Library(file)
  const searches = widgetSearches(library)
  const identity = new Identity(cfg, keys?.google)
  const plan = cfg.enableChatGPT
    ? new Plan(
        library,
        keys?.openai,
        undefined,
        storage && { ...storage, origin: cfg.origin, owner: cfg.ownerEmail },
      )
    : undefined
  const limit = limits()
  const host = new URL(cfg.origin).host
  const ai = plan && aiRoutes(plan, limit)
  const callback = ai?.callback
  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? ''
    const path = url.split('?')[0]
    const ip = req.headers['x-real-ip']
    if (
      req.headers.host !== host ||
      req.headers['x-forwarded-proto'] !== 'https' ||
      typeof ip !== 'string' ||
      !isIP(ip)
    )
      throw new RequestError(403, 'Invalid request origin.')
    if (url === '/api/widget/entries' && req.method === 'GET') {
      limit('widget:' + ip, 12)
      return widgetFeed(
        library,
        req.headers.authorization,
        req.headers['x-widget-after']?.toString(),
      )
    }
    if (url === '/api/search/submit' && req.method === 'POST') {
      limit('search:' + ip, 30)
      const { query } = await read(req, 32768)
      return searches.submit(req.headers.authorization, query)
    }
    if (path === '/api/auth/callback' && req.method === 'GET') {
      limit('login:' + ip, 30)
      let target = '/?signin=failed'
      const cookies = [clearLogin]
      try {
        const sub = await identity.finish(req, new URL(url, cfg.origin).searchParams)
        library.pinOwner(sub)
        cookies.push(identity.issue(req, sub))
        target = '/'
      } catch {
        /* never reflect or log callback parameters or provider errors */
      }
      res.writeHead(303, { Location: target, 'Set-Cookie': cookies }).end()
      return
    }
    if (req.method !== 'POST' || url !== path) throw new RequestError(405, 'POST required.')
    if (
      req.headers.origin !== cfg.origin ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    )
      throw new RequestError(403, 'Invalid request origin.')
    if (path === '/api/auth/start') {
      limit('login:' + ip, 30)
      await read(req, 100)
      const result = identity.start()
      res.setHeader('Set-Cookie', result.cookie)
      return { url: result.url }
    }
    const session = identity.require(req)
    limit('owner', 360)
    const body = await read(req, path === '/api/sync' ? 2_000_000 : 65536)
    if (identity.require(req) !== session) throw new RequestError(401, 'Sign in again.')
    switch (path) {
      case '/api/session':
        return {
          subject: session.subject,
          email: cfg.ownerEmail,
          until: session.until,
          plan: plan?.status() ?? { enabled: false, registrations: [] },
        }
      case '/api/widget/status':
        return widgetStatus(library)
      case '/api/widget/create':
        return createWidgetToken(library)
      case '/api/widget/revoke':
        return revokeWidgetToken(library)
      case '/api/search/status':
        return widgetStatus(library, 'search')
      case '/api/search/create':
        return createWidgetToken(library, 'search')
      case '/api/search/revoke':
        return searches.revoke()
      case '/api/search/take':
        return searches.take(body.id)
      case '/api/logout':
        plan?.cancel(session)
        identity.logout(req)
        res.setHeader('Set-Cookie', clearSession)
        return { ok: true }
      case '/api/sync':
        if (body.subject !== session.subject) throw new RequestError(403, 'Wrong library owner.')
        return library.sync(body)
    }
    if (ai) return ai.route(req, res, path, session, body)
    throw new RequestError(404, 'Unavailable.')
  }
  const api = createServer(options, jsonHandler(route))
  return {
    api,
    callback,
    close: async () => {
      for (const server of [api, callback])
        if (server?.listening) {
          server.close()
          server.closeAllConnections()
        }
      await plan?.shutdown()
      library.close()
    },
  }
}

export function aiRoutes(plan: Plan, limit: ReturnType<typeof limits>) {
  let activeAI = 0
  const callback = createServer(options, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    res.setHeader('Referrer-Policy', 'no-referrer')
    // Only the loopback SSH helper can poll this. Never return identity or OAuth data.
    if (
      req.method === 'GET' &&
      req.headers.host === '127.0.0.1:1455' &&
      req.url === '/helper/status' &&
      !req.headers.origin
    ) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ mylexicon: true, completed: plan.completed }))
      return
    }
    if (
      req.method !== 'GET' ||
      req.headers.host !== '127.0.0.1:1455' ||
      !req.url?.startsWith('/auth/callback?') ||
      !plan.callback(new URLSearchParams(req.url.slice('/auth/callback?'.length)))
    ) {
      res.writeHead(400).end('Invalid or expired sign-in.')
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      .end('Return to MyLexicon to check your ChatGPT connection. You can close this window.')
  })
  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    session: OwnerSession,
    body: Record<string, unknown>,
  ) {
    switch (path) {
      case '/api/ai/start':
        limit('start', 6)
        return plan.start(session, body.clientId)
      case '/api/ai/cancel':
        plan.cancel(session)
        return { ok: true }
      case '/api/ai/finish':
        return plan.finish(session)
      case '/api/ai/disconnect':
        return plan.disconnect()
      case '/api/ai/models':
      case '/api/ai/lookup':
      case '/api/ai/translate': {
        limit('ai', 30)
        if (activeAI >= 3) throw new RequestError(429, 'Wait for a previous lookup to finish.')
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const action = path.endsWith('models')
          ? 'models'
          : path.endsWith('translate')
            ? 'translate'
            : 'lookup'
        const stream = action !== 'models' && req.headers.accept === 'text/event-stream'
        const preview = (value: LookupPreview | string) => {
          if (controller.signal.aborted) return
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
            res.setHeader('Cache-Control', 'private, no-store, no-transform')
          }
          res.write('event: preview\ndata: ' + JSON.stringify(value) + '\n\n')
        }
        activeAI++
        try {
          const result = await plan.request(
            action,
            body,
            controller.signal,
            stream ? preview : undefined,
          )
          // Keep JSON for existing browsers and models that omit text deltas.
          if (res.headersSent) res.end('event: complete\ndata: ' + JSON.stringify(result) + '\n\n')
          return result
        } catch (error) {
          if (!res.headersSent) throw error
          const failure =
            error instanceof PlanError
              ? { error: error.message, status: error.status, disconnected: error.status === 401 }
              : {
                  error:
                    action === 'translate'
                      ? 'Translation interrupted.'
                      : 'Lookup interrupted. Nothing was saved.',
                  status: 502,
                }
          res.end('event: failure\ndata: ' + JSON.stringify(failure) + '\n\n')
        } finally {
          activeAI--
        }
      }
    }
    throw new RequestError(404, 'Unavailable.')
  }
  return { callback, route }
}

export function jsonHandler(
  route: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>,
) {
  return (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    void route(req, res)
      .then((value) => {
        if (!res.writableEnded) res.end(JSON.stringify(value))
      })
      .catch((error) => {
        if (res.headersSent) return res.end()
        // A provider 401 must not log out a valid Google session.
        if (error instanceof PlanError) {
          res
            .writeHead(error.status === 401 ? 409 : error.status)
            .end(JSON.stringify({ error: error.message, disconnected: error.status === 401 }))
        } else if (error instanceof RequestError) {
          res
            .writeHead(error.status, { Connection: 'close' })
            .end(JSON.stringify({ error: error.message }))
        } else res.writeHead(500).end(JSON.stringify({ error: 'Request failed. Please retry.' }))
      })
  }
}
