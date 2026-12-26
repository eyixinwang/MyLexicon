import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { EntryData } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'
import { Library, RequestError } from './database'

const key = 'widgetTokenHash'
const digest = (token: string) => createHash('sha256').update(token).digest()

export function widgetStatus(library: Library) {
  return { active: !!library.get(key) }
}

export function createWidgetToken(library: Library) {
  if (widgetStatus(library).active)
    throw new RequestError(409, 'Revoke the existing widget token before creating another.')
  const token = 'mlx_' + randomBytes(32).toString('base64url')
  library.set(key, digest(token).toString('hex'))
  return { active: true, token }
}

export function revokeWidgetToken(library: Library) {
  library.set(key, '')
  return { active: false }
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
      pronunciationUk: uk || undefined,
      pronunciationUs: us || undefined,
      pronunciation: !uk && !us ? excerpt(data.pronunciation, 80) || undefined : undefined,
      example: example ? { en: excerpt(example.en, 120), zh: excerpt(example.zh, 80) } : undefined,
    }),
  }
}

export function widgetFeed(library: Library, authorization?: string, after = '') {
  const token = /^Bearer (mlx_[\w-]{43})$/.exec(authorization ?? '')?.[1]
  const stored = library.get(key)
  if (!token || !stored || !timingSafeEqual(digest(token), Buffer.from(stored, 'hex')))
    throw new RequestError(401, 'Widget access denied.')
  if (!/^[\w-]{0,400}$/.test(after)) throw new RequestError(400, 'Invalid widget cursor.')

  const entries = []
  for (const { id, data } of library.widgetEntries(Buffer.from(after, 'base64url').toString())) {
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
