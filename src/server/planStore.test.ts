import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Library } from './database'
import { emptyEntry } from '../domain/model'
import { Plan } from './plan'
import { PlanStore } from './planStore'

const keys = await generateKeyPair('RS256')
const owner = { subject: 'google-owner', until: Infinity }
const key = randomBytes(32)
let dir: string, file: string, library: Library
const config = () => ({ file, key, origin: 'https://example.org', owner: 'owner@example.org' })
const create = () => new Plan(library, async () => keys.publicKey, undefined, config())
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plan-'))
  file = join(dir, 'chatgpt.enc')
  library = new Library(join(dir, 'test.db'))
  library.pinOwner(owner.subject)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  library.close()
  rmSync(dir, { recursive: true, force: true })
})
async function login(plan: Plan, clientId = 'first', saved = '') {
  const params = new URL(plan.start(owner, saved).url).searchParams
  expect(params.get('client_id')).toBe(saved || 'dynamic_agent_client')
  expect(
    plan.callback(
      new URLSearchParams({ state: params.get('state')!, code: 'temp', client_id: clientId }),
    ),
  ).toBe(true)
  const id = await new SignJWT({ nonce: params.get('nonce'), email: 'same@example.org' })
    .setIssuer('https://auth.openai.com')
    .setSubject(clientId)
    .setAudience(clientId)
    .setProtectedHeader({ alg: 'RS256' })
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        id_token: id,
        access_token: 'secret-access',
        refresh_token: 'secret-refresh-' + clientId,
        expires_in: 3600,
        scope: 'resource.invoke chatgpt.tokens.use.direct',
      }),
    )
    .mockResolvedValue(new Response(''))
  vi.stubGlobal('fetch', fetch)
  const status = await plan.finish(owner)
  expect(JSON.stringify(status)).not.toContain('secret-')
  return fetch
}
const models = (plan: Plan) => plan.request('models', {}, new AbortController().signal)
it('restores after shutdown and persists the latest rotation before another restart', async () => {
  const first = create()
  const signin = await login(first)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(readFileSync(file).toString()).not.toMatch(/secret-|same@example/)
  await first.shutdown()
  expect(signin).toHaveBeenCalledTimes(1)
  library.close()
  library = new Library(join(dir, 'test.db'))
  const second = create()
  expect(second.status()).toMatchObject({
    persistent: true,
    email: 'same@example.org',
    active: 'first',
  })
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }),
    )
    .mockResolvedValueOnce(Response.json({ models: [] }))
    .mockResolvedValueOnce(new Response(''))
  vi.stubGlobal('fetch', fetch)
  await expect(models(second)).rejects.toThrow(/renew/)
  expect(existsSync(file)).toBe(true)
  await expect(models(second)).resolves.toEqual([])
  expect(fetch.mock.calls[1][1].body.get('refresh_token')).toBe('secret-refresh-first')
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer new')
  await second.shutdown()
  await create().disconnect()
  expect(fetch.mock.calls[3][1].body.get('token')).toBe('rotated')
  expect(existsSync(file)).toBe(false)
  expect(create().status().email).toBeUndefined()
})
it('keeps the previous session on cancel and distinguishes registrations with identical emails', async () => {
  const plan = create()
  await login(plan)
  plan.start(owner, '')
  plan.cancel(owner)
  expect(create().status().active).toBe('first')
  const fetch = await login(plan, 'second')
  expect(fetch.mock.calls[1][1].body.get('token')).toBe('secret-refresh-first')
  expect(create().status()).toMatchObject({
    active: 'second',
    labels: ['same@example.org · Account 2', 'same@example.org · Account 1'],
  })
  await login(plan, 'first', 'first')
  expect(create().status().labels?.[0]).toBe('same@example.org · Account 1')
})
it('does not resurrect a disconnected grant after an in-flight refresh', async () => {
  await login(create())
  const plan = create()
  let resolve!: (value: Response) => void
  const pending = new Promise<Response>((done) => {
    resolve = done
  })
  const fetch = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(new Response(''))
  vi.stubGlobal('fetch', fetch)
  const lookup = models(plan)
  await plan.disconnect()
  resolve(Response.json({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }))
  await expect(lookup).rejects.toThrow(/Reconnect/)
  expect(existsSync(file)).toBe(false)
  expect(fetch.mock.calls[2][1].body.get('token')).toBe('rotated')
})
it('clears rejected credentials and remembers the account for reauthorization', async () => {
  await login(create())
  const plan = create()
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
      .mockResolvedValue(new Response('')),
  )
  await expect(models(plan)).rejects.toThrow(/Reconnect/)
  expect(existsSync(file)).toBe(false)
  expect(create().status().registrations).toEqual(['first'])
})
it('excludes access tokens and rejects tampering, wrong keys and different owners', async () => {
  const store = new PlanStore(file, key, 'owner')
  store.save({
    email: 'user',
    access: 'secret',
    refresh: 'refresh',
    registration: { clientId: 'id', subjectHash: 'hash' },
    expiresAt: 123,
  })
  expect(store.load()).toMatchObject({ access: '', expiresAt: 0 })
  expect(() => new PlanStore(file, randomBytes(32), 'owner').load()).toThrow()
  expect(() => new PlanStore(file, key, 'other').load()).toThrow()
  const data = readFileSync(file)
  data[30] ^= 1
  writeFileSync(file, data)
  expect(() => store.load()).toThrow()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const plan = create()
  expect(plan.status().storageError).toBe(true)
  expect(() => plan.start(owner, '')).toThrow(/storage/)
  expect(readFileSync(file)).toEqual(data)
})

it('loads allowed models for a saved phone selection after restart without opening Settings', async () => {
  const first = create()
  await login(first)
  await first.shutdown()
  const plan = create()
  const text = JSON.stringify({ ...emptyEntry(), text: 'draft', meaningZh: '草稿' })
  const event = {
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    },
  }
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        models: [
          { slug: 'allowed', visibility: 'list' },
          { slug: 'hidden', visibility: 'hide' },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response('data: ' + JSON.stringify(event) + '\n\n'))
  vi.stubGlobal('fetch', fetch)
  const lookup = (model: string) =>
    plan.request('lookup', { query: 'draft', model }, new AbortController().signal)
  await expect(lookup('allowed')).resolves.toMatchObject({ meaningZh: '草稿' })
  await expect(lookup('hidden')).rejects.toThrow(/listed ChatGPT model/)
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop())).toEqual([
    'token',
    'models',
    'responses',
  ])
})

it('shares overlapping model discovery without cancelling other callers or caching failures', async () => {
  const plan = create()
  await login(plan)
  const catalog = { models: [{ slug: 'allowed', visibility: 'list' }] }
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json({ models: [] }))
  vi.stubGlobal('fetch', fetch)
  await expect(models(plan)).rejects.toThrow(/unavailable/)
  const controller = new AbortController()
  const first = plan.request('models', {}, controller.signal)
  const second = models(plan)
  await Promise.resolve()
  controller.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await expect(second).resolves.toMatchObject([{ name: 'allowed' }])
  expect(fetch).toHaveBeenCalledTimes(2)
  await expect(models(plan)).resolves.toEqual([])
  expect(fetch).toHaveBeenCalledTimes(3)
})
