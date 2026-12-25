import { createHash, randomUUID } from 'node:crypto'
import { generateKeyPair, SignJWT } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyEntry } from '../../domain/model'
import { canConnect, lookupAI } from '../providerClient'
import { authorization, exchange, generatePlanEntry } from './openai'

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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
