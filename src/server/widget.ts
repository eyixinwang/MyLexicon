import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { QUERY_LIMIT } from '../ai/entry'
import { needsExplanation, type EntryData } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'
import { compactWordForms, wordFormsFor } from '../domain/wordForms'
import { Library, RequestError } from './database'

type Scope = 'glance' | 'search'
const keys = { glance: 'widgetTokenHash', search: 'searchTokenHash' }
const digest = (token: string) => createHash('sha256').update(token).digest()

export function widgetStatus(library: Library, scope: Scope = 'glance') {
  return { active: !!library.get(keys[scope]) }
}

export function createWidgetToken(library: Library, scope: Scope = 'glance') {
  if (widgetStatus(library, scope).active)
    throw new RequestError(409, 'Revoke the existing widget token before creating another.')
  const token = (scope === 'search' ? 'mls_' : 'mlx_') + randomBytes(32).toString('base64url')
  library.set(keys[scope], digest(token).toString('hex'))
  return { active: true, token }
}

export function revokeWidgetToken(library: Library, scope: Scope = 'glance') {
  library.set(keys[scope], '')
  return { active: false }
}

function requireToken(library: Library, scope: Scope, authorization?: string) {
  const token = /^Bearer (ml[xs]_[\w-]{43})$/.exec(authorization ?? '')?.[1]
  const stored = library.get(keys[scope])
  if (!token || !stored || !timingSafeEqual(digest(token), Buffer.from(stored, 'hex')))
    throw new RequestError(401, 'Widget access denied.')
}

// Only the paired script can prepare a lookup. Only the signed-in browser can
// redeem it. Keep the query out of URLs, persistent storage and the Glance feed.
export function widgetSearches(library: Library) {
  const lifetime = 5 * 60 * 1000
  const pending = new Map<string, { query: string; expires: number }>()
  return {
    submit(authorization: string | undefined, query: unknown) {
      requireToken(library, 'search', authorization)
      if (typeof query !== 'string' || !query.trim() || query.length > QUERY_LIMIT)
        throw new RequestError(400, 'Invalid search text.')
      if (pending.size >= 20) pending.delete(pending.keys().next().value!)
      const id = randomBytes(24).toString('base64url')
      pending.set(id, { query: query.trim(), expires: Date.now() + lifetime })
      setTimeout(() => pending.delete(id), lifetime).unref()
      return { id }
    },
    take(id: unknown) {
      const key = typeof id === 'string' ? id : ''
      const item = pending.get(key)
      if (!item || item.expires <= Date.now())
        throw new RequestError(410, 'Search expired or already opened. Try again from the widget.')
      pending.delete(key)
      return { query: item.query }
    },
    revoke() {
      pending.clear()
      return revokeWidgetToken(library, 'search')
    },
  }
}

// Limit the size of long sentences and definitions sent to the Home Screen.
function excerpt(value = '', limit = 240) {
  const chars = Array.from(value.trim().replace(/\s+/gu, ' '))
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('')
}

function learningDetails(data: EntryData) {
  const expression = data.kind !== 'sentence'
  const canonical = versionTextKey(data.text)
  const matching = data.alternatives?.find((option) => versionTextKey(option.en) === canonical)
  const example =
    expression &&
    data.examples
      ?.filter(({ en }) => en.trim() && versionTextKey(en) !== canonical)
      .sort((a, b) => a.en.trim().length - b.en.trim().length)[0]
  const uk = expression && excerpt(data.pronunciationUk, 80)
  const us = expression && excerpt(data.pronunciationUs, 80)

  // Reading lookups use "usage" to explain words in a private passage.
  // Never copy the passage, free-form context or notes into the widget feed.
  const usage = matching?.contextZh.trim() || (data.capture ? '' : data.usage)
  return {
    medium: data.medium ?? matching?.medium,
    domain: excerpt(data.domain, 50) || undefined,
    register: excerpt(data.register, 80) || undefined,
    usage: excerpt(usage, 120) || undefined,
    ...(expression && {
      partOfSpeech: excerpt(data.partOfSpeech, 40) || undefined,
      wordForms: excerpt(compactWordForms(wordFormsFor(data)), 160) || undefined,
      pronunciationUk: uk || undefined,
      pronunciationUs: us || undefined,
      pronunciation: !uk && !us ? excerpt(data.pronunciation, 80) || undefined : undefined,
      example: example ? { en: excerpt(example.en, 120), zh: excerpt(example.zh, 80) } : undefined,
    }),
  }
}

export function widgetFeed(library: Library, authorization?: string, after = '') {
  requireToken(library, 'glance', authorization)
  if (!/^[\w-]{0,400}$/.test(after)) throw new RequestError(400, 'Invalid widget cursor.')

  const entries = []
  for (const { id, data } of library.widgetEntries(Buffer.from(after, 'base64url').toString())) {
    if (needsExplanation(data)) continue
    entries.push({
      cursor: Buffer.from(id).toString('base64url'),
      text: excerpt(data.text),
      meaningZh: excerpt(data.meaningZh),
      kind: data.kind,
      collection: data.collection ?? 'library',
      ...learningDetails(data),
    })
    if (entries.length === 48) break
  }
  return { entries }
}
