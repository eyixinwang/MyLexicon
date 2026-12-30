// Server only. Only the server holds credentials during a live plan session.
import { createHash, randomBytes } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import {
  entrySpec,
  readingEntry,
  lookupInput,
  parseGeneratedEntry,
  type ReadingContext,
} from '../entry'
import { completeTranslation, translationInstructions } from '../translate'
import { previewReader, type LookupPreview } from './preview'

const issuer = 'https://auth.openai.com'
const api = 'https://api.openai.com/v1'
const auth = issuer + '/api/accounts'
const keySet = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'))
const random = () => randomBytes(32).toString('base64url')
const digest = (text: string) => createHash('sha256').update(text).digest('base64url')

export class PlanError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message)
  }
}

export interface Registration {
  clientId: string
  subjectHash: string
  email?: string
  number?: number
}

export function authorization(redirect: string, hostId: string, saved?: Registration) {
  const verifier = random()
  const state = random()
  const nonce = random()
  const url = new URL(auth + '/authorize')
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: saved?.clientId ?? 'dynamic_agent_client',
    ...(!saved && { agent_name_hint: 'MyLexicon' }),
    ext_agent_host_id: hostId,
    redirect_uri: redirect,
    resource: api,
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    code_challenge_method: 'S256',
    code_challenge: digest(verifier),
    state,
    nonce,
  }).toString()
  return { url: url.href, redirect, verifier, state, nonce, saved }
}

export async function revoke(clientId: string, refreshToken: string) {
  if (!refreshToken) return true
  try {
    const response = await fetch(auth + '/oauth/revoke', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId,
        token: refreshToken,
        token_type_hint: 'refresh_token',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    return response.ok
  } catch {
    return false
  }
}

export async function exchange(
  attempt: ReturnType<typeof authorization>,
  callback: URLSearchParams,
  keys: JWTVerifyGetKey = keySet,
) {
  const code = callback.get('code')
  const clientId = callback.get('client_id') ?? attempt.saved?.clientId
  if (callback.get('state') !== attempt.state || callback.has('error') || !code)
    throw new PlanError('ChatGPT sign-in was cancelled or denied.', 400)
  if (
    !clientId ||
    clientId === 'dynamic_agent_client' ||
    !/^[\w-]{1,256}$/.test(clientId) ||
    (attempt.saved && clientId !== attempt.saved.clientId) ||
    (callback.has('iss') && callback.get('iss') !== issuer)
  )
    throw new PlanError('The ChatGPT registration did not match. Try signing in again.', 400)
  const response = await fetch(auth + '/oauth/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: attempt.verifier,
      redirect_uri: attempt.redirect,
      resource: api,
    }),
  })
  if (!response.ok) throw new PlanError('ChatGPT could not complete sign-in. Try again.')
  const tokens = await response.json()
  const refresh = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : ''
  try {
    const { payload } = await jwtVerify(tokens.id_token, keys, {
      issuer,
      audience: clientId,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub', 'nonce'],
    })
    if (
      payload.nonce !== attempt.nonce ||
      !payload.sub ||
      (attempt.saved && digest(payload.sub) !== attempt.saved.subjectHash)
    )
      throw new Error('Unexpected identity')
    if (
      typeof tokens.access_token !== 'string' ||
      !tokens.access_token ||
      !Number.isFinite(tokens.expires_in) ||
      tokens.expires_in <= 30
    )
      throw new Error('Missing access token or expiry')
    const scopes = new Set(String(tokens.scope).split(/\s+/))
    if (!scopes.has('chatgpt.tokens.use.direct') || !scopes.has('resource.invoke'))
      throw new PlanError(
        'ChatGPT plan usage was not granted. Enable plan usage during sign-in.',
        403,
      )
    return {
      access: tokens.access_token as string,
      refresh,
      registration: { clientId, subjectHash: digest(payload.sub) },
      email: typeof payload.email === 'string' ? payload.email : 'ChatGPT account',
      expiresAt: Date.now() + (Math.min(tokens.expires_in, 3600) - 30) * 1000,
    }
  } catch (error) {
    void revoke(clientId, refresh)
    if (error instanceof PlanError) throw error
    throw new PlanError('Could not verify the ChatGPT account. Sign in again.')
  }
}

function failure(status: number, code?: string): never {
  if (status === 401 || code === 'subscription_sharing_invalid_user')
    throw new PlanError('ChatGPT access expired. Reconnect in Settings.', 401)
  if (status === 429 || code === 'subscription_sharing_usage_limit_exceeded')
    throw new PlanError('ChatGPT usage limit reached. Check Manage usage in Settings.', 429)
  if (status === 403 || code === 'subscription_sharing_user_not_eligible')
    throw new PlanError('ChatGPT plan usage is unavailable for this account or workspace.', 403)
  if (status === 400 || code === 'subscription_sharing_unsupported_capability')
    throw new PlanError('This model rejected the lookup format. Choose another ChatGPT model.', 400)
  throw new PlanError('ChatGPT is unavailable. Try again later.')
}

async function send(access: string, signal: AbortSignal, body?: object) {
  const response = await fetch(api + (body ? '/responses' : '/models'), {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + access,
      ...(body && { 'Content-Type': 'application/json', Accept: 'text/event-stream' }),
    },
    body: body && JSON.stringify(body),
    signal,
    redirect: 'error',
  })
  if (!response.ok) {
    const details = await response.json().catch(() => null)
    failure(response.status, details?.error?.code)
  }
  return response
}

export async function listPlanModels(access: string, signal: AbortSignal) {
  const { models } = await (await send(access, signal)).json()
  if (!Array.isArray(models)) throw new PlanError('Invalid ChatGPT model list.')
  return models.flatMap((item) =>
    item?.visibility === 'list' &&
    typeof item.slug === 'string' &&
    item.slug &&
    item.slug.length <= 256
      ? [
          {
            name: item.slug as string,
            description: typeof item.display_name === 'string' ? item.display_name : '',
            selectable: true,
          },
        ]
      : [],
  )
}

export async function generatePlanEntry(
  access: string,
  query: string,
  model: string,
  signal: AbortSignal,
  reading?: ReadingContext,
  onPreview?: (preview: LookupPreview) => void,
  spec = entrySpec(query, !!reading),
) {
  const preview = onPreview && previewReader(onPreview)
  const response = await send(access, signal, {
    model,
    store: false,
    stream: true,
    instructions: spec.instructions,
    input: [{ role: 'user', content: lookupInput(query, reading) }],
    text: {
      format: { type: 'json_schema', name: 'lexicon_entry', strict: true, schema: spec.schema },
    },
  })
  const text = await readPlanText(
    response,
    preview,
    'ChatGPT did not return a complete entry. Nothing was saved.',
  )
  try {
    // Keep the existing OpenAI provenance identifier compatible with existing backups.
    const entry = parseGeneratedEntry(
      JSON.parse(text),
      query,
      new Date().toISOString(),
      model,
      'chatgpt',
    )
    if (entry.source) entry.source = { ...entry.source, provider: 'openai', plan: 'chatgpt' }
    return readingEntry(entry, query, reading)
  } catch {
    throw new PlanError('ChatGPT returned an invalid entry. Nothing was saved.')
  }
}

export async function generatePlanTranslation(
  access: string,
  query: string,
  model: string,
  signal: AbortSignal,
  onDelta?: (delta: string) => void,
) {
  const response = await send(access, signal, {
    model,
    store: false,
    stream: true,
    instructions: translationInstructions(query),
    input: [{ role: 'user', content: query.trim() }],
  })
  const text = await readPlanText(response, onDelta, 'ChatGPT did not finish the translation.')
  return completeTranslation(text)
}

async function readPlanText(
  response: Response,
  preview: ((delta: string) => void) | undefined,
  message: string,
) {
  const incomplete = new PlanError(message)
  if (!response.body) throw incomplete
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 2_000_000 }))
    .getReader()
  try {
    // Only the terminal object is authoritative. A quota error may follow valid-looking deltas.
    while (true) {
      const { value, done } = await reader.read()
      if (done || value.data === '[DONE]') throw incomplete
      const event = JSON.parse(value.data)
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string')
        preview?.(event.delta)
      if (event.type === 'response.failed' || event.type === 'error')
        failure(502, event.response?.error?.code ?? event.error?.code ?? event.code)
      if (event.type === 'response.incomplete' || event.type === 'response.refusal.delta')
        throw incomplete
      if (event.type !== 'response.completed') continue
      const result = event.response
      if (result?.status !== 'completed' || !Array.isArray(result.output)) throw incomplete
      const parts = result.output.flatMap((item: { type: string; content?: unknown[] }) =>
        item.type === 'message' ? (item.content ?? []) : [],
      )
      if (
        parts.length !== 1 ||
        parts[0]?.type !== 'output_text' ||
        typeof parts[0].text !== 'string'
      )
        throw incomplete
      return parts[0].text as string
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export type Grant = Awaited<ReturnType<typeof exchange>>

export async function renew(grant: Grant): Promise<Grant> {
  const invalid = () => new PlanError('Reconnect ChatGPT in Settings.', 401)
  if (!grant.refresh) throw invalid()
  const response = await fetch(auth + '/oauth/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      client_id: grant.registration.clientId,
      resource: api,
    }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const code = body?.error?.code ?? body?.error ?? body?.code
    if (
      [
        'invalid_grant',
        'invalid_refresh_token',
        'token_expired',
        'refresh_token_expired',
        'refresh_token_invalidated',
        'refresh_token_reused',
      ].includes(code)
    )
      throw invalid()
    throw new PlanError('Could not renew ChatGPT. Try again later.')
  }
  const tokens = await response.json()
  const scopes = new Set(String(tokens?.scope).split(/\s+/))
  if (
    !tokens ||
    typeof tokens.access_token !== 'string' ||
    !tokens.access_token ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 30 ||
    (tokens.scope !== undefined &&
      (!scopes.has('resource.invoke') || !scopes.has('chatgpt.tokens.use.direct')))
  )
    throw invalid()
  return {
    ...grant,
    access: tokens.access_token,
    refresh: (typeof tokens.refresh_token === 'string' && tokens.refresh_token) || grant.refresh,
    expiresAt: Date.now() + (Math.min(tokens.expires_in, 3600) - 30) * 1000,
  }
}
