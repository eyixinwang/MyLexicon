import { existsSync } from 'node:fs'
import { PlanStore } from './planStore'
import { randomUUID } from 'node:crypto'
import type { JWTVerifyGetKey } from 'jose'
import { QUERY_LIMIT, type SpecLoader } from '../ai/entry'
import type { LookupPreview } from '../ai/chatgpt/preview'
import {
  authorization,
  exchange,
  generatePlanEntry,
  generatePlanTranslation,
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
  completed = 0
  private store?: PlanStore
  private storageError = false
  private closing = false
  private pending?: Attempt
  private grant?: Grant
  private renewing?: Promise<Grant>
  private models = new Set<string>()
  private loadingModels?: { grant: Grant; request: ReturnType<typeof listPlanModels> }
  private stop = new AbortController()
  private readonly host: string
  constructor(
    private library: Library,
    private keys?: JWTVerifyGetKey,
    private loadSpec?: SpecLoader,
    private storage?: { file: string; key?: Buffer; origin: string; owner: string },
  ) {
    this.host = library.get('host') ?? 'urn:uuid:' + randomUUID()
    library.set('host', this.host)
    if (storage) {
      try {
        if (!storage.key && existsSync(storage.file)) throw new Error()
        if (library.get('owner')) this.grant = this.getStore()?.load()
        else if (existsSync(storage.file)) throw new Error()
      } catch {
        this.storageError = true
        console.error(
          'ChatGPT storage unavailable. Check the systemd credential and owner binding.',
        )
      }
    }
  }
  private getStore() {
    if (this.storageError) throw new PlanError('Check ChatGPT storage on the server.', 503)
    if (this.storage?.key && !this.store) {
      const subject = this.library.get('owner')
      if (!subject) throw new PlanError('Sign in to Google again.', 403)
      const { file, key, origin, owner } = this.storage
      this.store = new PlanStore(
        file,
        key,
        JSON.stringify(['MyLexicon-v1', origin, owner, subject, this.host]),
      )
    }
    return this.store
  }
  private registrations(): Registration[] {
    const list: Registration[] = JSON.parse(this.library.get('registrations') ?? '[]')
    return list.map((r, i) => ({ ...r, number: r.number ?? list.length - i }))
  }
  status() {
    const saved = this.registrations()
    return {
      enabled: true,
      ...(this.storageError && { storageError: true }),
      ...(this.storage?.key && !this.storageError && { persistent: true }),
      ...(saved.length && {
        labels: saved.map((r) => [r.email, 'Account ' + r.number].filter(Boolean).join(' · ')),
      }),
      active: this.grant?.registration.clientId,
      email: this.grant?.email,
      registrations: saved.map((r) => r.clientId),
    }
  }
  hasSessionOrPendingLogin() {
    return (
      !!this.grant ||
      (!!this.pending && (this.pending.until > Date.now() || !!this.pending.finishing))
    )
  }
  start(owner: OwnerSession, clientId: unknown) {
    if (this.closing || this.pending?.finishing) throw new RequestError(409, 'Sign-in in progress.')
    this.getStore()
    if (this.grant && this.grant.registration.clientId === clientId)
      throw new RequestError(409, 'This account is already connected.')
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
      const saved = previous.find((r) => r.clientId === grant.registration.clientId)
      const old = this.grant
      try {
        if (saved && saved.subjectHash !== grant.registration.subjectHash)
          throw new PlanError('ChatGPT account mismatch.', 400)
        if (this.store && !grant.refresh)
          throw new PlanError('Sign in again and allow offline access.', 400)
        const record: Registration = {
          ...grant.registration,
          email: grant.email,
          number: saved?.number ?? previous.length + 1,
        }
        this.library.set(
          'registrations',
          JSON.stringify([record, ...previous.filter((r) => r.clientId !== record.clientId)]),
        )
        this.store?.save(grant)
      } catch (e) {
        void revoke(grant.registration.clientId, grant.refresh)
        throw e
      }
      this.reset()
      this.grant = grant
      this.completed++
      const revoked =
        !old ||
        old.refresh === grant.refresh ||
        (await revoke(old.registration.clientId, old.refresh))
      return { ...this.status(), first: previous.length === 0, revoked }
    } finally {
      if (this.pending === p) this.pending = undefined
    }
  }
  async shutdown() {
    this.closing = true
    this.pending = undefined
    if (this.storageError) return
    if (!this.store) return this.disconnect()
    // Let a token rotation finish its atomic write before systemd stops Node.
    this.stop.abort()
    await this.renewing?.catch(() => undefined)
  }
  private reset() {
    this.pending = undefined
    this.stop.abort()
    this.stop = new AbortController()
    this.models.clear()
    this.loadingModels = undefined
    this.grant = undefined
    this.renewing = undefined
  }
  async disconnect() {
    const grant = this.grant
    this.getStore()?.clear()
    this.reset()
    return { revoked: grant ? await revoke(grant.registration.clientId, grant.refresh) : true }
  }
  private async current() {
    const grant = this.grant
    if (this.closing || !grant) throw disconnected()
    if (Date.now() < grant.expiresAt) return grant
    // Only one refresh may rotate the credential. Never revive a disconnected grant.
    if (!this.renewing)
      this.renewing = renew(grant)
        .then((next) => {
          if (this.grant !== grant) {
            void revoke(next.registration.clientId, next.refresh)
            throw disconnected()
          }
          try {
            this.store?.save(next)
          } catch {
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
  private async loadModels(grant: Grant, signal: AbortSignal) {
    // A Settings refresh and a first lookup can arrive together. One caller
    // leaving the page must not cancel the other caller's catalog request.
    if (this.loadingModels?.grant !== grant) {
      const shared = AbortSignal.any([this.stop.signal, AbortSignal.timeout(19000)])
      const request = listPlanModels(grant.access, shared)
        .then((models) => {
          shared.throwIfAborted()
          if (this.grant === grant) this.models = new Set(models.map((m) => m.name))
          return models
        })
        .finally(() => {
          if (this.loadingModels?.grant === grant) this.loadingModels = undefined
        })
      this.loadingModels = { grant, request }
    }
    const models = await this.loadingModels.request
    signal.throwIfAborted()
    return models
  }
  async request(
    action: 'models' | 'lookup' | 'translate',
    body: Record<string, unknown>,
    client: AbortSignal,
    onPreview?: (preview: LookupPreview | string) => void,
  ) {
    const controller = this.stop
    const signal = AbortSignal.any([
      controller.signal,
      client,
      AbortSignal.timeout(action === 'models' ? 19000 : 60000),
    ])
    let grant: Grant | undefined
    try {
      grant = await this.current()
      signal.throwIfAborted()
      if (action === 'models') return await this.loadModels(grant, signal)
      const { query, model, reading } = body
      if (
        typeof query !== 'string' ||
        !query.trim() ||
        query.length > QUERY_LIMIT ||
        typeof model !== 'string' ||
        !model ||
        model.length > 256
      )
        throw new RequestError(400, 'Check the query and select a listed model in Settings.')
      const context = (reading as { context?: unknown } | null)?.context
      if (reading !== undefined && (typeof context !== 'string' || context.length > QUERY_LIMIT))
        throw new RequestError(400, 'Invalid reading context.')
      // After a restart a phone can use its saved model before anyone visits Settings.
      if (!this.models.size) await this.loadModels(grant, signal)
      if (!this.models.has(model))
        throw new RequestError(400, 'Choose a listed ChatGPT model in Settings.')
      if (action === 'translate') {
        const translation = await generatePlanTranslation(
          grant.access,
          query,
          model,
          signal,
          onPreview,
        )
        signal.throwIfAborted()
        return translation
      }
      const result = await generatePlanEntry(
        grant.access,
        query,
        model,
        signal,
        typeof context === 'string' ? { context } : undefined,
        onPreview,
        await this.loadSpec?.(query, typeof context === 'string'),
      )
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (
        error instanceof PlanError &&
        error.status === 401 &&
        this.stop === controller &&
        (!grant || grant === this.grant)
      ) {
        await this.disconnect()
      }
      throw error
    }
  }
}
