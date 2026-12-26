import tutor from '../prompts/tutor.md?raw'
import translation from '../prompts/translation.md?raw'
import { promptText } from '../prompts'
import { createHash, randomUUID } from 'node:crypto'
import { generateKeyPair, SignJWT } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyEntry } from '../../domain/model'
import { canConnect, lookupAI } from '../providerClient'
import { authorization, exchange, generatePlanEntry } from './openai'
import {
  chatGPTLookup,
  updateChatGPT,
  connectChatGPT,
  needsDesktopSignIn,
  checkSharedConnection,
} from './client'

const issuer = 'https://auth.openai.com'
const login = 'owner@example.test'
const client = 'oaiapp_test'
const hostId = 'urn:uuid:' + randomUUID()
const keys = await generateKeyPair('RS256')
const resolveKey = async () => keys.publicKey
const saved = {
  clientId: client,
  subjectHash: createHash('sha256').update('person').digest('base64url'),
}
const answer = JSON.stringify({ ...emptyEntry(), text: 'welcome', meaningZh: '欢迎' })
const event = (data: unknown) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
const complete = (text: string) =>
  event({
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    },
  })
async function tokens(nonce: string, subject = 'person', audience = client) {
  const id = await new SignJWT({ nonce, email: login })
    .setIssuer(issuer)
    .setSubject(subject)
    .setAudience(audience)
    .setProtectedHeader({ alg: 'RS256' })
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  return {
    access_token: 'private-access',
    refresh_token: 'private-refresh',
    id_token: id,
    scope: 'openid email resource.invoke chatgpt.tokens.use.direct',
    expires_in: 3600,
  }
}
afterEach(() => {
  updateChatGPT({ enabled: false, registrations: [] })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows just the leading bilingual fields before completion, even with split JSON escapes', async () => {
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const send = (value: string) => writer.write(new TextEncoder().encode(value))
  const fetch = vi.fn().mockResolvedValue(new Response(stream.readable))
  vi.stubGlobal('fetch', fetch)
  const preview = vi.fn()
  const lookup = generatePlanEntry(
    'access',
    'hi',
    'chosen',
    new AbortController().signal,
    undefined,
    preview,
  )
  const partial = JSON.stringify({
    text: 'Say "hi"',
    kind: 'phrase',
    meaningZh: '打招呼',
    definitionEn: 'private detail',
  })
  const split = partial.indexOf('hi')
  for (const delta of [partial.slice(0, split - 1), partial.slice(split - 1), partial])
    await send(event({ type: 'response.output_text.delta', delta }))
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
  expect(preview).toHaveBeenCalledWith({ text: 'Say "hi"', meaningZh: '打招呼' })
  await send(complete(answer))
  expect(await lookup).toMatchObject({ text: 'welcome', meaningZh: '欢迎' })
  expect(fetch).toHaveBeenCalledTimes(1)
  const body = JSON.parse(fetch.mock.calls[0][1].body)
  expect(body).toMatchObject({ model: 'chosen', store: false, stream: true })
  expect(body.instructions).toBe(promptText(tutor, translation))
})

const previewEvent = 'event: preview\ndata: {"text":"welcome","meaningZh":"欢迎"}\n\n'
const streamed = (content: string) =>
  new Response(content, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
it('keeps the browser preview separate from the final entry and accepts older JSON servers', async () => {
  updateChatGPT({ enabled: true, email: login, registrations: [] })
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(streamed(previewEvent + 'event: complete\ndata: ' + answer + '\n\n'))
    .mockResolvedValueOnce(Response.json(JSON.parse(answer)))
  vi.stubGlobal('fetch', fetch)
  const preview = vi.fn()
  for (let i = 0; i < 2; i++) {
    const entry = await chatGPTLookup(
      'hi',
      'chosen',
      new AbortController().signal,
      undefined,
      preview,
    )
    expect(entry).toEqual(JSON.parse(answer))
  }
  expect(fetch.mock.calls[0][1].headers.Accept).toBe('text/event-stream')
  expect(preview).toHaveBeenCalledExactlyOnceWith({ text: 'welcome', meaningZh: '欢迎' })
})

it.each([
  ['', /interrupted/],
  ['event: failure\ndata: {"status":429,"error":"Usage limit reached"}\n\n', /Usage limit/],
  ['event: complete\ndata: {}\n\n', /invalid entry/],
] as const)(
  'discards preview on truncated, failed or invalid completion %#',
  async (end, message) => {
    updateChatGPT({ enabled: true, email: login, registrations: [] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamed(previewEvent + end)))
    const preview = vi.fn()
    await expect(
      chatGPTLookup('hi', 'chosen', new AbortController().signal, undefined, preview),
    ).rejects.toThrow(message)
    expect(preview).toHaveBeenCalledOnce()
  },
)

it('never accepts a completed entry after the user cancels the preview', async () => {
  updateChatGPT({ enabled: true, email: login, registrations: [] })
  const stop = new AbortController()
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(streamed(previewEvent + 'event: complete\ndata: ' + answer + '\n\n')),
  )
  await expect(
    chatGPTLookup('hi', 'chosen', stop.signal, undefined, () => stop.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' })
})

it.each(['nonce', 'subject', 'audience', 'permission', 'client'] as const)(
  'rejects an invalid returning %s',
  async (invalid) => {
    const attempt = authorization('http://127.0.0.1:5173/auth/callback', hostId, saved)
    expect(new URL(attempt.url).searchParams.get('client_id')).toBe(client)
    const grant = await tokens(
      invalid === 'nonce' ? 'other' : attempt.nonce,
      invalid === 'subject' ? 'another' : 'person',
      invalid === 'audience' ? 'invalid' : client,
    )
    if (invalid === 'permission') grant.scope = 'openid'
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValue(new Response(''))
    vi.stubGlobal('fetch', fetch)
    const callback = new URLSearchParams({ state: attempt.state, code: 'code' })
    if (invalid === 'client') callback.set('client_id', 'other')
    await expect(exchange(attempt, callback, resolveKey)).rejects.toThrow(/ChatGPT/)
    if (invalid === 'client') expect(fetch).not.toHaveBeenCalled()
  },
)

it.each([
  ['', /complete entry/],
  [
    event({
      type: 'response.failed',
      response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
    }),
    /usage limit/,
  ],
  [event({ type: 'response.incomplete' }), /complete entry/],
  [complete('{}'), /invalid entry/],
] as const)('rejects invalid or incomplete streams after text deltas %#', async (end, reason) => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(event({ type: 'response.output_text.delta', delta: answer }) + end),
    )
  vi.stubGlobal('fetch', fetch)
  await expect(
    generatePlanEntry('access', 'hi', 'model', new AbortController().signal),
  ).rejects.toThrow(reason)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('never substitutes a saved key for a disconnected subscription', async () => {
  const profile = { provider: 'chatgpt' as const, key: 'unrelated', model: 'test-model' }
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  expect(canConnect(profile)).toBe(false)
  await expect(lookupAI('hi', profile, new AbortController().signal)).rejects.toThrow(
    'Connect ChatGPT',
  )
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  { userAgent: 'Mozilla/5.0 (iPhone) Mobile Safari' },
  { userAgent: 'Mozilla/5.0 (Macintosh) Safari', platform: 'MacIntel', maxTouchPoints: 5 },
  { userAgent: 'Mozilla/5.0 (Linux; Android 15)' },
])(
  'avoids starting loopback sign-in on a mobile browser and picks up the Mac session %#',
  async (device) => {
    vi.stubGlobal('navigator', device)
    const open = vi.fn()
    vi.stubGlobal('window', { open })
    const plan = { enabled: true, email: login, registrations: [] }
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ plan }))
      .mockResolvedValueOnce(Response.json(JSON.parse(answer)))
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    expect(needsDesktopSignIn()).toBe(true)
    await expect(connectChatGPT('', signal)).rejects.toThrow(/on your Mac/)
    expect(open).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(await checkSharedConnection()).toBe(true)
    expect(await chatGPTLookup('hi', 'chosen', signal)).toMatchObject({ text: 'welcome' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/session', '/api/ai/lookup'])
  },
)

it('keeps sign-in available on the Mac running the helper', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Macintosh) Safari',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  })
  expect(needsDesktopSignIn()).toBe(false)
})
