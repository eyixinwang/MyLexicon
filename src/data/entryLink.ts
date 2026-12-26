// Glance's feed cursor is the UTF-8 record ID encoded as unpadded base64url.
// Keep it in the fragment so navigation doesn't send it to the web server.
export function linkedEntryId(hash: string): string | undefined {
  if (!hash.startsWith('#entry=')) return undefined
  const cursor = hash.slice(7)
  if (!/^[\w-]{1,400}$/.test(cursor)) return ''
  try {
    const bytes = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))
    const id = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(bytes, (char) => char.charCodeAt(0)),
    )
    return id.length <= 100 ? id : ''
  } catch {
    return ''
  }
}

export function linkedSearchId(hash: string): string | undefined {
  return /^#search=([\w-]{32})$/.exec(hash)?.[1]
}

function validLink(hash: string) {
  return linkedEntryId(hash) || linkedSearchId(hash)
}

const pending = 'mylexicon-entry-after-login'

// The Google callback lands on /. Remember only a validated fragment in this tab.
export function rememberWidgetLink(hash: string) {
  try {
    if (validLink(hash)) sessionStorage.setItem(pending, JSON.stringify({ hash, at: Date.now() }))
    else sessionStorage.removeItem(pending)
  } catch {
    // Sign-in still works when the browser blocks tab storage.
  }
}

export function takeWidgetLink(): string {
  try {
    const saved = sessionStorage.getItem(pending)
    sessionStorage.removeItem(pending)
    if (saved) {
      const { hash, at } = JSON.parse(saved)
      if (typeof hash === 'string' && validLink(hash) && Date.now() - at < 300_000) return hash
    }
  } catch {
    // Ignore invalid or unavailable storage.
  }
  return ''
}
