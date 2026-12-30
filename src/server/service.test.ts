import tutor from '../ai/prompts/tutor.md?raw'
import reading from '../ai/prompts/reading.md?raw'
import { promptText } from '../ai/prompts'
import { request, type Server } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configuration } from './identity'
import { service } from './service'
import { emptyEntry, newEntryOperation } from '../domain/model'

const origin = 'https://words.example.org'
const cfg = {
  googleClient: 'test.apps.googleusercontent.com',
  googleSecret: 'private-google-secret',
  ownerEmail: 'owner@gmail.com',
  origin,
  enableChatGPT: true,
}
const keys = await generateKeyPair('RS256')
const publicKey = async () => keys.publicKey
const files = () =>
  readdirSync(dir)
    .map((f) => readFileSync(join(dir, f)).toString())
    .join('')
let dir: string, app: ReturnType<typeof service>
async function start(enableChatGPT = true) {
  app = service({ ...cfg, enableChatGPT }, join(dir, 'test.db'), {
    google: publicKey,
    openai: publicKey,
  })
  for (const server of [app.api, app.callback]) {
    if (!server) continue
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
  }
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lexicon-server-'))
  await start()
})
afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

function send(
  path: string,
  body: object | null = {},
  cookie = '',
  headers: Record<string, string> = {},
  server: Server = app.api,
) {
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  return new Promise<{
    status: number
    data: any
    cookies: string[]
    redirect?: string
    cache?: string
  }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path,
        method: body ? 'POST' : 'GET',
        headers: {
          Host: new URL(origin).host,
          Origin: origin,
          'X-Real-IP': '192.0.2.3',
          'X-Forwarded-Proto': 'https',
          'Content-Type': 'application/json',
          Cookie: cookie,
          ...headers,
        },
      },
      (res) => {
        let raw = ''
        res.setEncoding('utf8')
        res.on('data', (s) => (raw += s))
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            data: raw && res.headers['content-type'] === 'application/json' ? JSON.parse(raw) : raw,
            cookies: res.headers['set-cookie'] ?? [],
            redirect: res.headers.location,
            cache: res.headers['cache-control'],
          }),
        )
      },
    )
    req.once('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}
async function attempt(change: Record<string, unknown> = {}) {
  const result = await send('/api/auth/start')
  expect(result.cookies[0]).toContain('Secure; HttpOnly; SameSite=Lax')
  const login = result.cookies[0].split(';')[0]
  const params = new URL(result.data.url).searchParams
  expect(params.get('scope')).toBe('openid email')
  expect(params.get('redirect_uri')).toBe(origin + '/api/auth/callback')
  const jwt = await new SignJWT({
    email: cfg.ownerEmail,
    email_verified: true,
    sub: 'owner',
    nonce: params.get('nonce'),
    aud: cfg.googleClient,
    iss: 'https://accounts.google.com',
    ...change,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg: 'RS256' })
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  const fetch = vi.fn(async (_: string, init: RequestInit) => {
    const form = init.body as URLSearchParams
    expect(form.get('client_secret')).toBe(cfg.googleSecret)
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(
      params.get('code_challenge'),
    )
    return Response.json({ id_token: jwt })
  })
  vi.stubGlobal('fetch', fetch)
  return { login, fetch, callback: '/api/auth/callback?code=fake&state=' + params.get('state') }
}
async function authorize() {
  const { login, callback } = await attempt()
  const result = await send(callback, null, login)
  expect(result.redirect).toBe('/')
  expect(result.cookies[1]).toContain('__Host-mylexicon=')
  expect(result.cookies[1]).toContain('Secure; HttpOnly; SameSite=Lax')
  return result.cookies[1].split(';')[0]
}

it('requires explicit origin, Google configuration and owner', () => {
  expect(() => configuration({})).toThrow()
  const env = {
    APP_ORIGIN: origin,
    GOOGLE_CLIENT_ID: cfg.googleClient,
    GOOGLE_CLIENT_SECRET: 'secret',
    OWNER_EMAIL: cfg.ownerEmail,
  }
  expect(configuration(env).enableChatGPT).toBe(false)
  for (const bad of [
    'http://words.example.org',
    'https://name@evil.com',
    'https://example.org/',
    'https://example.org/path',
  ])
    expect(() => configuration({ ...env, APP_ORIGIN: bad })).toThrow()
})
it('denies anonymous data and AI access and rejects cross-site and malformed requests', async () => {
  for (const path of [
    'session',
    'sync',
    'ai/start',
    'ai/models',
    'ai/lookup',
    'ai/translate',
    'ai/disconnect',
    'logout',
  ]) {
    const response = await send('/api/' + path)
    expect(response.status).toBe(401)
    expect(response.cache).toContain('no-store')
  }
  const owner = await authorize()
  const bad: Record<string, string>[] = [
    { Host: 'evil.test' },
    { Origin: 'https://evil.test' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'X-Forwarded-Proto': 'http' },
  ]
  for (const headers of bad) {
    expect((await send('/api/sync', {}, owner, headers)).status).toBe(403)
  }
  expect((await send('/api/sync', {}, owner, { 'Content-Type': 'text/plain' })).status).toBe(415)
  expect((await send('/api/sync', { subject: 'foreign' }, owner)).status).toBe(403)
  expect((await send('/api/ai/lookup', { query: 'x'.repeat(70000) }, owner)).status).toBe(413)
  expect((await send('/api/ai/start', null, owner)).status).toBe(405)
  expect((await send('/api/.env', {}, owner)).status).toBe(404)
  expect((await send('/api/session', {}, owner + '; ' + owner)).status).toBe(401)
})
it.each([
  { email: 'stranger@gmail.com' },
  { email_verified: false },
  { aud: 'other' },
  { nonce: 'invalid' },
  { iss: 'https://evil.test' },
])('rejects a signed but unauthorized Google identity %o', async (change) => {
  const { login, callback } = await attempt(change)
  const result = await send(callback, null, login)
  expect(result.redirect).toBe('/?signin=failed')
  expect(result.cookies).toHaveLength(1)
})
it('requires browser-bound state, consumes it once and pins the verified subject', async () => {
  const { login, fetch, callback } = await attempt()
  expect((await send(callback, null)).redirect).toBe('/?signin=failed')
  expect((await send(callback + 'wrong', null, login)).redirect).toBe('/?signin=failed')
  expect(fetch).not.toHaveBeenCalled()
  expect((await send(callback, null, login)).redirect).toBe('/')
  expect((await send(callback, null, login)).redirect).toBe('/?signin=failed')
  const other = await attempt({ sub: 'somebody-else' })
  expect((await send(other.callback, null, other.login)).redirect).toBe('/?signin=failed')
})
it('isolates device sessions, expires them and preserves data through a restart', async () => {
  const a = await authorize(),
    b = await authorize()
  const op = newEntryOperation('one', [], emptyEntry(), 'phone')
  const batch = { subject: 'owner', cursor: '', operations: [op] }
  expect((await send('/api/sync', batch, a)).data.operations).toEqual([op])
  expect((await send('/api/logout', {}, a)).status).toBe(200)
  expect((await send('/api/session', {}, a)).status).toBe(401)
  expect((await send('/api/session', {}, b)).status).toBe(200)
  await app.close()
  await start()
  expect((await send('/api/session', {}, b)).status).toBe(401)
  const c = await authorize()
  expect((await send('/api/sync', { ...batch, operations: [] }, c)).data.operations).toEqual([op])
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 86400000)
  expect((await send('/api/session', {}, c)).status).toBe(401)
  expect(files()).not.toContain(c.split('=')[1])
})
it('limits attempts to start login', async () => {
  for (let i = 0; i < 30; i++) expect((await send('/api/auth/start')).status).toBe(200)
  expect((await send('/api/auth/start')).status).toBe(429)
})
it('connects an owner through the separate callback, shares a renewable grant and revokes on disconnect', async () => {
  const a = await authorize(),
    b = await authorize()
  const ai = (action: string, body = {}, cookie = a) => send('/api/ai/' + action, body, cookie)
  const start = await ai('start')
  const params = new URL(start.data.url).searchParams
  expect(params.get('client_id')).toBe('dynamic_agent_client')
  expect(params.get('redirect_uri')).toBe('http://127.0.0.1:1455/auth/callback')
  expect(params.get('ext_agent_host_id')).toMatch(/^urn:uuid:/)
  const back = '/auth/callback?code=private-code&client_id=issued&state=' + params.get('state')
  const loop = (path: string) => send(path, null, '', { Host: '127.0.0.1:1455' }, app.callback)
  const helper = () =>
    send('/helper/status', null, '', { Host: '127.0.0.1:1455', Origin: '' }, app.callback)
  expect((await helper()).data).toEqual({ mylexicon: true, completed: 0 })
  expect((await loop('/helper/status')).status).toBe(400)
  expect((await send(back, null, a)).status).toBe(405)
  expect((await loop(back + 'wrong')).status).toBe(400)
  expect((await loop(back)).status).toBe(200)
  expect((await loop(back)).status).toBe(400)
  expect((await ai('finish', {}, b)).status).toBe(409)
  const id = await new SignJWT({ nonce: params.get('nonce'), email: 'me@test.example' })
    .setIssuer('https://auth.openai.com')
    .setSubject('my-plan')
    .setAudience('issued')
    .setProtectedHeader({ alg: 'RS256' })
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  let refreshes = 0,
    revoked = ''
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const form = init.body as URLSearchParams
      if (url.endsWith('/oauth/token')) {
        const renewing = form.get('grant_type') === 'refresh_token'
        if (renewing) {
          refreshes++
          expect(form.get('refresh_token')).toBe('private-refresh')
        } else
          expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(
            params.get('code_challenge'),
          )
        return Response.json({
          id_token: id,
          access_token: renewing ? 'new-access' : 'private-access',
          refresh_token: renewing ? 'rotated' : 'private-refresh',
          scope: 'resource.invoke chatgpt.tokens.use.direct',
          expires_in: 3600,
        })
      }
      if (url.endsWith('/revoke')) {
        revoked = form.get('token')!
        return new Response('')
      }
      expect(init.headers).toMatchObject({ Authorization: 'Bearer new-access' })
      if (url.endsWith('/models'))
        return Response.json({
          models: [
            { slug: 'allowed', visibility: 'list' },
            { slug: 'other', visibility: 'hide' },
          ],
        })
      const body = JSON.parse(init.body as string)
      expect(body.store).toBe(false)
      expect(body.stream).toBe(true)
      expect(init.body).not.toContain('private.example')
      if (body.input[0].content === '明天见。') {
        expect(body.instructions).toContain('into English')
        expect(body.text).toBeUndefined()
        return new Response(
          [
            { type: 'response.output_text.delta', delta: 'See you' },
            { type: 'response.output_text.delta', delta: ' tomorrow.' },
            {
              type: 'response.completed',
              response: {
                status: 'completed',
                output: [
                  {
                    type: 'message',
                    content: [{ type: 'output_text', text: 'See you tomorrow.' }],
                  },
                ],
              },
            },
          ]
            .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
            .join(''),
        )
      }
      const preview =
        'data: ' +
        JSON.stringify({
          type: 'response.output_text.delta',
          delta: JSON.stringify({
            text: 'hello',
            kind: 'word',
            meaningZh: '你好',
            definitionEn: 'unfinished',
          }),
        }) +
        '\n\n'
      if (body.input[0].content === 'quota')
        return new Response(
          preview +
            'data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n',
        )
      if (body.input[0].content.includes('surroundingText'))
        expect(body.instructions).toBe(promptText(tutor, reading))
      return new Response(
        preview +
          'data: ' +
          JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              output: [
                {
                  type: 'message',
                  content: [
                    {
                      type: 'output_text',
                      text: JSON.stringify({ ...emptyEntry(), text: 'hello', meaningZh: '你好' }),
                    },
                  ],
                },
              ],
            },
          }) +
          '\n\n',
      )
    }),
  )
  const result = await ai('finish')
  expect(result.data.email).toBe('me@test.example')
  expect((await helper()).data).toEqual({ mylexicon: true, completed: 1 })
  expect(JSON.stringify(result.data)).not.toContain('private-')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600000)
  const [left, right] = await Promise.all([ai('models'), ai('models', {}, b)])
  expect(left.data).toHaveLength(1)
  expect(right.data).toEqual(left.data)
  expect(refreshes).toBe(1)
  expect((await ai('lookup', { query: 'hello', model: 'other' })).status).toBe(400)
  const answer = await ai(
    'lookup',
    {
      query: 'hello',
      model: 'allowed',
      reading: { context: 'hello there', url: 'https://private.example' },
    },
    b,
  )
  expect(answer.data).toMatchObject({
    text: 'hello',
    meaningZh: '你好',
    source: { provider: 'openai', plan: 'chatgpt' },
  })
  const stream = (query: string, cookie = b) =>
    send('/api/ai/lookup', { query, model: 'allowed' }, cookie, { Accept: 'text/event-stream' })
  expect((await stream('hello', '')).status).toBe(401)
  const ok = await stream('hello')
  expect(ok.cache).toContain('no-transform')
  expect(ok.data).toContain(
    'event: preview\ndata: {"text":"hello","meaningZh":"你好"}\n\nevent: complete',
  )
  expect(ok.data).not.toMatch(/unfinished|new-access|private-refresh/)
  const translated = await send('/api/ai/translate', { query: '明天见。', model: 'allowed' }, b, {
    Accept: 'text/event-stream',
  })
  expect(translated.status).toBe(200)
  expect(translated.data).toBe(
    'event: preview\ndata: "See you"\n\nevent: preview\ndata: " tomorrow."\n\nevent: complete\ndata: "See you tomorrow."\n\n',
  )
  const failed = await stream('quota')
  expect(failed.data).toContain('event: preview')
  expect(failed.data).toContain('event: failure')
  expect(failed.data).toContain('usage limit')
  expect(failed.data).not.toContain('event: complete')
  expect((await ai('disconnect')).data.revoked).toBe(true)
  expect(revoked).toBe('rotated')
  expect((await ai('models', {}, b)).data.disconnected).toBe(true)
  expect((await send('/api/session', {}, b)).status).toBe(200)
  expect(files()).not.toMatch(
    /private-access|private-refresh|rotated|new-access|private-code|private-google-secret/,
  )
})

it('serves the library without an AI listener or inference routes when subscription access is disabled', async () => {
  await app.close()
  await start(false)
  expect(app.callback).toBeUndefined()
  const cookie = await authorize()
  expect((await send('/api/session', {}, cookie)).data.plan.enabled).toBe(false)
  expect((await send('/api/ai/start', {}, cookie)).status).toBe(404)
  expect((await send('/api/ai/lookup', {}, cookie)).status).toBe(404)
  expect(
    (await send('/api/sync', { subject: 'owner', cursor: '', operations: [] }, cookie)).status,
  ).toBe(200)
})

it('isolates a revocable widget token from browser sessions and sync', async () => {
  const feed = '/api/widget/entries'
  for (const action of ['status', 'create', 'revoke'])
    expect((await send('/api/widget/' + action)).status).toBe(401)
  const owner = await authorize()
  expect((await send('/api/widget/status', {}, owner)).data).toEqual({ active: false })
  expect((await send(feed, null, owner)).status).toBe(401)
  expect(
    (await send('/api/widget/create', {}, owner, { Origin: 'https://evil.test' })).status,
  ).toBe(403)
  const issued = await send('/api/widget/create', {}, owner)
  expect(issued.cache).toContain('no-store')
  const { token } = issued.data
  expect(token).toMatch(/^mlx_[\w-]{43}$/)
  expect(files()).not.toContain(token)
  expect((await send('/api/widget/create', {}, owner)).status).toBe(409)
  expect((await send('/api/widget/status', {}, owner)).data).toEqual({ active: true })
  const headers = { Authorization: 'Bearer ' + token }
  for (const route of [
    'sync',
    'session',
    'widget/status',
    'widget/create',
    'widget/revoke',
    'ai/models',
  ])
    expect((await send('/api/' + route, {}, '', headers)).status).toBe(401)
  expect((await send(feed + '?token=' + token, null, '', headers)).status).toBe(405)
  expect((await send(feed, null, '', { ...headers, 'X-Forwarded-Proto': 'http' })).status).toBe(403)
  expect((await send(feed, null, '', { ...headers, 'X-Widget-After': '!!' })).status).toBe(400)
  await send('/api/logout', {}, owner)
  await app.close()
  await start(false)
  const result = await send(feed, null, '', headers)
  expect(result.cache).toContain('no-store')
  expect(result.data).toEqual({ entries: [] })
  const fresh = await authorize()
  expect((await send('/api/widget/revoke', {}, fresh)).data).toEqual({ active: false })
  expect((await send(feed, null, '', headers)).status).toBe(401)
  expect((await send('/api/widget/create', {}, fresh)).data.token).not.toBe(token)
  expect((await send(feed, null, '', headers)).status).toBe(401)
})

it('feeds only current display fields, including ungraded Revisit and legacy Library entries', async () => {
  const owner = await authorize()
  const { token } = (await send('/api/widget/create', {}, owner)).data
  const entry = (id: string, text: string, parents: string[] = []) =>
    newEntryOperation(
      id,
      parents,
      { ...emptyEntry(), text, meaningZh: '中文', notes: 'private', context: 'private' },
      'browser',
    )
  const old = entry('a', 'old')
  const edited = entry('a', '  current\n  expression  ', [old.id])
  Object.assign(edited.value!, {
    partOfSpeech: 'noun',
    wordForms: [{ kind: 'plural', value: '  expressions  ' }],
    pronunciationUk: ' /a/ ',
    pronunciationUs: '/b/',
    pronunciation: 'redundant legacy text',
    domain: ' Business ',
    register: 'neutral',
    usage: 'common\npattern',
    examples: [
      { en: 'current expression', zh: '重复' },
      { en: '  ', zh: '空白' },
      { en: 'This is a much longer example.', zh: '更长的例句。' },
      { en: ' A short example. ', zh: '简短的例句。' },
    ],
  })
  const capture = entry('b', 'captured')
  capture.value!.collection = 'revisit'
  capture.value!.kind = 'sentence'
  capture.value!.meaningZh = '字'.repeat(250)
  Object.assign(capture.value!, {
    medium: 'spoken',
    domain: '日常交流',
    usage: 'private words from the source',
    pronunciationUk: 'unused',
    wordForms: [{ kind: 'pastTense', value: 'unused' }],
    partOfSpeech: 'unused',
    examples: [{ en: 'unused', zh: 'unused' }],
    capture: {
      text: 'captured',
      context: 'private passage',
      url: 'https://example.org/private',
      title: 'private title',
      capturedAt: capture.at,
    },
  })
  const removed = entry('c', 'discarded')
  const conflict = entry('d', 'one')
  const operations = [
    old,
    edited,
    capture,
    newEntryOperation(
      'raw',
      [],
      { ...capture.value!, text: 'private unfinished capture', meaningZh: '' },
      'browser',
    ),
    removed,
    newEntryOperation('c', [removed.id], null, 'phone'),
    conflict,
    newEntryOperation('d', [], null, 'phone'),
    entry('e', '  '),
    { ...old, id: 'review', type: 'review', rating: 4 },
  ]
  expect(
    (await send('/api/sync', { subject: 'owner', cursor: '', operations }, owner)).status,
  ).toBe(200)
  const response = await send('/api/widget/entries', null, '', { Authorization: 'Bearer ' + token })
  expect(response.data.entries).toEqual([
    {
      cursor: 'YQ',
      text: 'current expression',
      meaningZh: '中文',
      kind: 'word',
      collection: 'library',
      partOfSpeech: 'noun',
      wordForms: '复数 expressions',
      pronunciationUk: '/a/',
      pronunciationUs: '/b/',
      medium: 'both',
      domain: 'Business',
      register: 'neutral',
      usage: 'common pattern',
      example: { en: 'A short example.', zh: '简短的例句。' },
    },
    {
      cursor: 'Yg',
      text: 'captured',
      meaningZh: '字'.repeat(239) + '…',
      kind: 'sentence',
      collection: 'revisit',
      medium: 'spoken',
      domain: '日常交流',
    },
  ])
  expect(
    (await send('/api/sync', { subject: 'owner', cursor: '', operations: [] }, owner)).data
      .operations,
  ).toHaveLength(operations.length)
})

it('keeps legacy pronunciation, matches the correct sense and bounds widget details', async () => {
  const owner = await authorize()
  const { token } = (await send('/api/widget/create', {}, owner)).data
  const value = {
    ...emptyEntry(),
    text: 'in hindsight',
    kind: 'phrase' as const,
    medium: undefined,
    pronunciation: ' /legacy/ ',
    domain: '字'.repeat(90),
    usage: 'fallback',
    alternatives: [
      {
        en: 'looking back',
        contextZh: '另一个表达',
        medium: 'spoken' as const,
        meaningNotesZh: '',
      },
      {
        en: 'in  hindsight',
        contextZh: '回顾过去的决定',
        medium: 'written' as const,
        meaningNotesZh: '',
      },
    ],
    examples: [{ en: 'a'.repeat(160), zh: '字'.repeat(100) }],
  }
  const operations = [newEntryOperation('phrase', [], value, 'phone')]
  await send('/api/sync', { subject: 'owner', cursor: '', operations }, owner)
  const response = await send('/api/widget/entries', null, '', { Authorization: 'Bearer ' + token })
  expect(response.data.entries[0]).toMatchObject({
    pronunciation: '/legacy/',
    medium: 'written',
    usage: '回顾过去的决定',
    domain: '字'.repeat(49) + '…',
    example: { en: 'a'.repeat(119) + '…', zh: '字'.repeat(79) + '…' },
  })
})

it('continues past a bounded batch and wraps in a stable order', async () => {
  const owner = await authorize()
  const { token } = (await send('/api/widget/create', {}, owner)).data
  const operations = Array.from({ length: 50 }, (_, i) => {
    const text = '词' + String(i).padStart(2, '0')
    return newEntryOperation(text, [], { ...emptyEntry(), text, practiceEnabled: true }, 'browser')
  })
  await send('/api/sync', { subject: 'owner', cursor: '', operations }, owner)
  const page = async (after = '') =>
    (
      await send('/api/widget/entries', null, '', {
        Authorization: 'Bearer ' + token,
        'X-Widget-After': after,
      })
    ).data.entries
  const first = await page()
  expect(first).toHaveLength(48)
  const second = await page(first[47].cursor)
  expect(second.slice(0, 3).map((e: { text: string }) => e.text)).toEqual(['词48', '词49', '词00'])
})

it('hands a submitted search to the signed-in owner once, independently of Glance', async () => {
  const owner = await authorize()
  const { token } = (await send('/api/search/create', {}, owner)).data
  expect(token).toMatch(/^mls_[\w-]{43}$/)
  const auth = { Authorization: 'Bearer ' + token }
  const glance = {
    Authorization: 'Bearer ' + (await send('/api/widget/create', {}, owner)).data.token,
  }
  const query = '如何礼貌地说 “more time” & #1?'
  const submit = '/api/search/submit'
  const take = '/api/search/take'
  expect((await send(submit, { query }, owner)).status).toBe(401)
  expect((await send(submit, { query }, '', glance)).status).toBe(401)
  expect((await send('/api/widget/entries', null, '', auth)).status).toBe(401)
  for (const name of ['search/create', 'search/status', 'search/revoke', 'ai/lookup', 'sync'])
    expect((await send('/api/' + name, {}, '', auth)).status).toBe(401)
  for (const bad of ['  ', 'x'.repeat(5001), null, 1])
    expect((await send(submit, { query: bad }, '', auth)).status).toBe(400)
  const response = await send(submit, { query: ' ' + query + ' ' }, '', auth)
  expect(response.cache).toContain('no-store')
  expect(response.data).toEqual({ id: expect.stringMatching(/^[\w-]{32}$/) })
  expect(files()).not.toContain(token)
  expect(files()).not.toContain(query)
  expect((await send(take, response.data, '', auth)).status).toBe(401)
  expect((await send(take, response.data, owner, { Origin: 'https://evil.test' })).status).toBe(403)
  expect((await send(take, response.data, owner)).data).toEqual({ query })
  expect((await send(take, response.data, owner)).status).toBe(410)
  const next = await send(submit, { query }, '', auth)
  expect((await send('/api/search/revoke', {}, owner)).data).toEqual({ active: false })
  expect((await send(take, next.data, owner)).status).toBe(410)
  expect((await send(submit, { query }, '', auth)).status).toBe(401)
  expect((await send('/api/widget/entries', null, '', glance)).status).toBe(200)
})
