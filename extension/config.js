export const DEFAULT_SERVICE = 'http://127.0.0.1:5173/'

export function serviceAddress(value) {
  const url = new URL(value)
  const local =
    new URL(DEFAULT_SERVICE).protocol === 'http:' &&
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname)
  if (
    (!local && url.href !== DEFAULT_SERVICE) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('Use the MyLexicon address configured for this extension.')
  return url.href
}

export function isServiceTab(url, service) {
  try {
    const candidate = new URL(url)
    const expected = new URL(service)
    return (
      candidate.origin === expected.origin &&
      (candidate.pathname === expected.pathname ||
        candidate.pathname === `${expected.pathname}index.html`)
    )
  } catch {
    return false
  }
}
