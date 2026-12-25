import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { RequestError } from './database'

export interface Config {
  origin: string
  googleClient: string
  googleSecret: string
  ownerEmail: string
  ownerSubject?: string
  enableChatGPT: boolean
}

export function configuration(env: NodeJS.ProcessEnv): Config {
  const origin = env.APP_ORIGIN ?? ''
  const email = env.OWNER_EMAIL?.toLowerCase()
  if (
    !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/.test(origin) ||
    new URL(origin).origin !== origin ||
    !env.GOOGLE_CLIENT_ID?.endsWith('.apps.googleusercontent.com') ||
    !env.GOOGLE_CLIENT_SECRET ||
    !email ||
    !/^[^\s@]+@[^\s@]+$/.test(email) ||
    email.endsWith('@example.com')
  )
    throw new Error('Set the canonical HTTPS origin, Google web credentials and exact owner email.')
  return {
    origin,
    ownerEmail: email,
    googleClient: env.GOOGLE_CLIENT_ID,
    googleSecret: env.GOOGLE_CLIENT_SECRET,
    ownerSubject: env.OWNER_GOOGLE_SUB || undefined,
    enableChatGPT: env.ENABLE_CHATGPT === 'true',
  }
}
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const random = () => randomBytes(32).toString('base64url')
const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
const denied = () => new RequestError(403, 'Sign in with the authorized account.')
const sessionName = '__Host-mylexicon'
const loginName = '__Host-login'
export const clearLogin = cookie(loginName, '', 0)
export const clearSession = cookie(sessionName, '', 0)
function cookie(name: string, value: string, seconds: number) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds
}
function read(req: IncomingMessage, name: string) {
  const matches = (req.headers.cookie ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + '='))
  return matches.length === 1 ? matches[0].slice(name.length + 1) : ''
}
type Attempt = { state: string; nonce: string; verifier: string; until: number }
export type OwnerSession = { subject: string; until: number }
export class Identity {
  private pending = new Map<string, Attempt>()
  private sessions = new Map<string, OwnerSession>()
  constructor(
    private cfg: Config,
    private keys: JWTVerifyGetKey = googleKeys,
  ) {}
  private redirect() {
    return this.cfg.origin + '/api/auth/callback'
  }
  start() {
    for (const [key, v] of this.pending) if (v.until <= Date.now()) this.pending.delete(key)
    if (this.pending.size >= 256) throw new RequestError(429, 'Try again later.')
    const key = random(),
      state = random(),
      nonce = random(),
      verifier = random()
    this.pending.set(key, { state, nonce, verifier, until: Date.now() + 300000 })
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: this.cfg.googleClient,
      redirect_uri: this.redirect(),
      response_type: 'code',
      scope: 'openid email',
      prompt: 'select_account',
      nonce,
      state,
      code_challenge: digest(verifier),
      code_challenge_method: 'S256',
    }).toString()
    return { url: url.href, cookie: cookie(loginName, key, 300) }
  }
  async finish(req: IncomingMessage, params: URLSearchParams) {
    const key = read(req, loginName)
    const attempt = this.pending.get(key)
    const code = params.get('code')
    if (
      !attempt ||
      attempt.until <= Date.now() ||
      params.get('state') !== attempt.state ||
      !code ||
      params.has('error')
    )
      throw denied()
    this.pending.delete(key)
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      body: new URLSearchParams({
        code,
        client_id: this.cfg.googleClient,
        client_secret: this.cfg.googleSecret,
        redirect_uri: this.redirect(),
        grant_type: 'authorization_code',
        code_verifier: attempt.verifier,
      }),
    })
    if (!response.ok) throw denied()
    const { payload } = await jwtVerify((await response.json()).id_token, this.keys, {
      algorithms: ['RS256'],
      issuer: ['accounts.google.com', 'https://accounts.google.com'],
      audience: this.cfg.googleClient,
      requiredClaims: ['exp', 'iat', 'sub', 'nonce'],
    })
    if (
      !payload.sub ||
      payload.nonce !== attempt.nonce ||
      payload.email_verified !== true ||
      typeof payload.email !== 'string' ||
      payload.email.toLowerCase() !== this.cfg.ownerEmail ||
      (payload.azp && payload.azp !== this.cfg.googleClient) ||
      (this.cfg.ownerSubject
        ? payload.sub !== this.cfg.ownerSubject
        : !this.cfg.ownerEmail.endsWith('@gmail.com') && !payload.hd)
    )
      throw denied()
    return payload.sub
  }
  issue(req: IncomingMessage, subject: string) {
    this.logout(req)
    for (const [key, v] of this.sessions) if (v.until <= Date.now()) this.sessions.delete(key)
    if (this.sessions.size >= 32) this.sessions.delete(this.sessions.keys().next().value!)
    const token = random(),
      seconds = 7 * 86400
    this.sessions.set(digest(token), { subject, until: Date.now() + seconds * 1000 })
    return cookie(sessionName, token, seconds)
  }
  require(req: IncomingMessage) {
    const session = this.sessions.get(digest(read(req, sessionName)))
    if (!session || session.until <= Date.now())
      throw new RequestError(401, 'Sign in to MyLexicon again.')
    return session
  }
  logout(req: IncomingMessage) {
    this.sessions.delete(digest(read(req, sessionName)))
  }
}
