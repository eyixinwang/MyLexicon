import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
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
function excerpt(value: string) {
  const chars = Array.from(value.trim().replace(/\s+/gu, ' '))
  return chars.length > 240 ? chars.slice(0, 239).join('') + '…' : chars.join('')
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
    })
    if (entries.length === 48) break
  }
  return { entries }
}
