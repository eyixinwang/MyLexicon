import { randomUUID } from 'node:crypto'
import type { JWTVerifyGetKey } from 'jose'
import { QUERY_LIMIT } from '../ai/entry'
import type { LookupPreview } from '../ai/chatgpt/preview'
import {
  authorization,
  exchange,
  type entrySpec,
  generatePlanEntry,
  listPlanModels,
  PlanError,
  renew,
  revoke,
  type Grant,
  type Registration,
} from '../ai/chatgpt/openai'
import { RequestError, type Library } from './database'
import type { OwnerSession } from './identity'

type Attempt = {
  login: ReturnType<typeof authorization>
  owner: OwnerSession
  callback?: URLSearchParams
  until: number
  finishing?: boolean
}
const disconnected = () => new PlanError('Reconnect ChatGPT in Settings.', 401)

export class Plan {
  private pending?: Attempt
  private grant?: Grant
  private renewing?: Promise<Grant>
  private models = new Set<string>()
  private stop = new AbortController()
  private readonly host: string
  constructor(
    private library: Library,
    private keys?: JWTVerifyGetKey,
    private loadSpec?: (reading: boolean) => Promise<ReturnType<typeof entrySpec>>,
  ) {
    this.host = library.get('host') ?? 'urn:uuid:' + randomUUID()
    library.set('host', this.host)
  }
  private registrations(): Registration[] {
    return JSON.parse(this.library.get('registrations') ?? '[]')
  }
  status() {
    return {
      enabled: true,
      email: this.grant?.email,
      registrations: this.registrations().map((r) => r.clientId),
    }
  }
  hasSessionOrPendingLogin() {
    return (
      !!this.grant ||
      (!!this.pending && (this.pending.until > Date.now() || !!this.pending.finishing))
    )
  }
  start(owner: OwnerSession, clientId: unknown) {
    if (this.grant || this.pending?.finishing)
      throw new RequestError(409, 'Disconnect the current ChatGPT session first.')
    const saved = this.registrations().find((r) => r.clientId === clientId)
    if (clientId && !saved) throw new RequestError(400, 'Unknown registration.')
    const login = authorization('http://127.0.0.1:1455/auth/callback', this.host, saved)
    this.pending = { login, owner, until: Date.now() + 600000 }
    return { url: login.url }
  }
  callback(params: URLSearchParams) {
    const p = this.pending
    if (!p || p.until <= Date.now() || p.callback || params.get('state') !== p.login.state)
      return false
    p.callback = params
    return true
  }
  cancel(owner: OwnerSession) {
    if (this.pending?.owner === owner) this.pending = undefined
  }
  async finish(owner: OwnerSession) {
    const p = this.pending
    if (!p || p.owner !== owner || p.until <= Date.now() || p.finishing)
      throw new RequestError(409, 'Sign-in expired or replaced.')
    if (!p.callback) return { pending: true }
    p.finishing = true
    try {
      const grant = await exchange(p.login, p.callback, this.keys)
      if (this.pending !== p || owner.until <= Date.now()) {
        void revoke(grant.registration.clientId, grant.refresh)
        throw disconnected()
      }
      const previous = this.registrations()
      this.library.set(
        'registrations',
        JSON.stringify([
          grant.registration,
          ...previous.filter((r) => r.clientId !== grant.registration.clientId),
        ]),
      )
      this.grant = grant
      return { ...this.status(), first: previous.length === 0 }
    } finally {
      if (this.pending === p) this.pending = undefined
    }
  }
  async disconnect() {
    this.pending = undefined
    this.stop.abort()
    this.stop = new AbortController()
    this.models.clear()
    const grant = this.grant
    this.grant = undefined
    this.renewing = undefined
    return { revoked: grant ? await revoke(grant.registration.clientId, grant.refresh) : true }
  }
  private async current() {
    const grant = this.grant
    if (!grant) throw disconnected()
    if (Date.now() < grant.expiresAt) return grant
    // Only one refresh may rotate the credential. Never revive a disconnected grant.
    if (!this.renewing)
      this.renewing = renew(grant)
        .then((next) => {
          if (this.grant !== grant) {
            void revoke(next.registration.clientId, next.refresh)
            throw disconnected()
          }
          this.grant = next
          return next
        })
        .finally(() => {
          if (this.grant === grant || this.grant?.registration === grant.registration)
            this.renewing = undefined
        })
    return this.renewing
  }
  async request(
    action: 'models' | 'lookup',
    body: Record<string, unknown>,
    client: AbortSignal,
    onPreview?: (preview: LookupPreview) => void,
  ) {
    const controller = this.stop
    const signal = AbortSignal.any([
      controller.signal,
      client,
      AbortSignal.timeout(action === 'models' ? 19000 : 60000),
    ])
    try {
      const grant = await this.current()
      signal.throwIfAborted()
      if (action === 'models') {
        const models = await listPlanModels(grant.access, signal)
        signal.throwIfAborted()
        this.models = new Set(models.map((m) => m.name))
        return models
      }
      const { query, model, reading } = body
      if (
        typeof query !== 'string' ||
        !query.trim() ||
        query.length > QUERY_LIMIT ||
        typeof model !== 'string' ||
        !this.models.has(model)
      )
        throw new RequestError(400, 'Check the query and select a listed model in Settings.')
      const context = (reading as { context?: unknown } | null)?.context
      if (reading !== undefined && (typeof context !== 'string' || context.length > QUERY_LIMIT))
        throw new RequestError(400, 'Invalid reading context.')
      const result = await generatePlanEntry(
        grant.access,
        query,
        model,
        signal,
        typeof context === 'string' ? { context } : undefined,
        onPreview,
        await this.loadSpec?.(typeof context === 'string'),
      )
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (error instanceof PlanError && error.status === 401 && this.stop === controller)
        void this.disconnect()
      throw error
    }
  }
}
