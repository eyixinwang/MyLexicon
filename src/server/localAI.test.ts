import { createServer, request } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { entrySpec } from '../ai/entry'
import { localAI } from './localAI'

const key = randomUUID()
let app: ReturnType<typeof localAI>
let server: ReturnType<typeof createServer>
beforeEach(async () => {
  app = localAI(':memory:', async (query, reading) => entrySpec(query, reading))
  server = createServer(app.handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
afterEach(async () => {
  server.close()
  await app.close()
})

function send(path: string, headers: Record<string, string> = {}) {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing local server')
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: address.port,
        method: 'POST',
        path,
        headers: {
          Host: '127.0.0.1:5173',
          Origin: 'http://127.0.0.1:5173',
          'Content-Type': 'application/json',
          'X-MyLexicon-Local': key,
          ...headers,
        },
      },
      (res) => {
        let data = ''
        res.on('data', (chunk) => (data += chunk))
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(data) }))
      },
    )
    req.on('error', reject)
    req.end('{}')
  })
}

it('restricts the local AI session to a browser key and the exact local origin', async () => {
  expect(await send('/api/ai/status')).toEqual({
    status: 200,
    body: { enabled: true, registrations: [] },
  })
  for (const invalid of [
    { 'X-MyLexicon-Local': 'wrong' },
    { Origin: 'https://mylexicon.ethanyxw.dev' },
    { Host: 'example.org' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ] as Record<string, string>[]) {
    expect((await send('/api/ai/start', invalid)).status).toBe(403)
  }
  for (const path of ['/api/auth/start', '/api/session', '/api/sync', '/api/logout'])
    expect((await send(path)).status).toBe(404)
  expect((await send('/api/ai/lookup')).status).toBe(409)
})

it('uses a separate persistent host identity per database with a direct Mac callback', async () => {
  const start = async () => new URL(String((await send('/api/ai/start')).body.url)).searchParams
  const first = await start()
  expect(first.get('redirect_uri')).toBe('http://127.0.0.1:1455/auth/callback')
  expect(first.get('ext_agent_host_id')).toMatch(/^urn:uuid:/)
  const second = await start()
  expect(second.get('ext_agent_host_id')).toBe(first.get('ext_agent_host_id'))
  expect(second.get('state')).not.toBe(first.get('state'))
  expect(app.callback.listening).toBe(false)
  expect((await send('/api/ai/cancel')).status).toBe(200)
  expect((await send('/api/ai/finish')).status).toBe(409)
})

it('binds a pending login to the initiating tab and releases it on cancellation', async () => {
  const other = { 'X-MyLexicon-Local': randomUUID() }
  expect((await send('/api/ai/status', other)).status).toBe(200)
  expect((await send('/api/ai/start')).status).toBe(200)
  for (const action of ['status', 'start', 'finish', 'cancel', 'models', 'lookup', 'disconnect'])
    expect((await send('/api/ai/' + action, other)).status).toBe(403)
  expect((await send('/api/ai/finish')).body.pending).toBe(true)
  expect((await send('/api/ai/cancel')).status).toBe(200)
  expect((await send('/api/ai/start', other)).status).toBe(200)
})
