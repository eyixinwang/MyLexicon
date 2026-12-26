// MyLexicon Glance · Copy this script from Settings → iPhone widget.
// Run once in Scriptable to connect. Never put a token in the script.
const site = 'https://mylexicon.ethanyxw.dev'
const key = 'MyLexicon.Glance.' + site
const files = FileManager.local()
const path = files.joinPath(files.libraryDirectory(), 'glance-' + site.slice(8) + '.json')
const interval = 30 * 60 * 1000
const refresh = 4 * 60 * 60 * 1000
const maxAge = 24 * 60 * 60 * 1000

function disconnect() {
  if (Keychain.contains(key)) Keychain.remove(key)
  if (files.fileExists(path)) files.remove(path)
}

function valid(entries) {
  return (
    Array.isArray(entries) &&
    entries.length <= 48 &&
    entries.every(
      (e) =>
        e &&
        typeof e.text === 'string' &&
        e.text.trim() &&
        typeof e.meaningZh === 'string' &&
        typeof e.cursor === 'string' &&
        /^[\w-]{1,400}$/.test(e.cursor) &&
        ['word', 'phrase', 'sentence'].includes(e.kind) &&
        ['library', 'revisit'].includes(e.collection),
    )
  )
}

function loadCache(now) {
  if (!files.fileExists(path)) return null
  try {
    const cache = JSON.parse(files.readString(path))
    if (
      valid(cache.entries) &&
      Number.isInteger(cache.index) &&
      cache.index >= 0 &&
      cache.index < Math.max(1, cache.entries.length) &&
      Number.isFinite(cache.fetched) &&
      cache.fetched <= cache.shown &&
      cache.shown <= now &&
      now - cache.fetched < maxAge
    )
      return cache
  } catch {
    // Replace incomplete writes on the next successful download.
  }
  files.remove(path)
  return null
}

async function download(token, cursor) {
  const request = new Request(site + '/api/widget/entries')
  const headers = { Authorization: 'Bearer ' + token }
  if (cursor) headers['X-Widget-After'] = cursor
  request.headers = headers
  request.timeoutInterval = 5
  request.onRedirect = () => null
  let body
  try {
    body = await request.loadString()
  } catch {
    // Check the status even when Scriptable rejects a non-2xx response.
  }
  const status = request.response && request.response.statusCode
  if (status === 401 || status === 403) return 'denied'
  if (status !== 200 || !body) return null
  try {
    const { entries } = JSON.parse(body)
    return valid(entries) ? entries : null
  } catch {
    return null
  }
}

async function setup() {
  if (Keychain.contains(key)) {
    const menu = new Alert()
    menu.title = 'MyLexicon Glance'
    menu.message = site
    menu.addAction('Refresh and preview')
    menu.addAction('Replace token')
    menu.addDestructiveAction('Forget this phone')
    menu.addCancelAction('Cancel')
    const choice = await menu.presentAlert()
    if (choice < 0) return null
    if (choice === 0) return rotate(true)
    if (choice === 2) {
      disconnect()
      return { message: 'Local data cleared. Revoke the token in MyLexicon Settings.' }
    }
  }
  const dialog = new Alert()
  dialog.title = 'MyLexicon Glance'
  dialog.message = 'Paste the read-only token from Settings → iPhone widget at ' + site
  dialog.addSecureTextField('Widget token', '')
  dialog.addAction('Connect')
  dialog.addCancelAction('Cancel')
  if ((await dialog.presentAlert()) < 0) return null
  const token = dialog.textFieldValue(0).trim()
  if (!/^mlx_[\w-]{43}$/.test(token))
    return { message: 'Check the token and run the script again.' }
  const entries = await download(token)
  if (entries === 'denied') return { message: 'Token declined. Check MyLexicon Settings.' }
  if (!entries) return { message: 'Could not reach the widget feed. Try again online.' }
  disconnect()
  Keychain.set(key, token)
  const now = Date.now()
  return { entries, index: 0, fetched: now, shown: now }
}

async function rotate(force = false) {
  if (!Keychain.contains(key)) return { message: 'Run MyLexicon in Scriptable to connect.' }
  const now = Date.now()
  const cache = loadCache(now)
  if (!force && cache && now - cache.shown < interval) return cache

  if (force || !cache || !cache.entries.length || now - cache.fetched >= refresh) {
    const current = cache && cache.entries[cache.index]
    const entries = await download(Keychain.get(key), current && current.cursor)
    if (entries === 'denied') {
      disconnect()
      return { message: 'Access ended. Reconnect in Scriptable.' }
    }
    if (entries) return { entries, index: 0, fetched: now, shown: now }
    if (!cache || !cache.entries.length) return { message: 'Connect to the internet to refresh.' }
  }
  return { ...cache, index: (cache.index + 1) % cache.entries.length, shown: now }
}

function render(state) {
  const widget = new ListWidget()
  const color = (light, dark) => Color.dynamic(new Color(light), new Color(dark))
  const ink = color('#183E34', '#F7F2E5')
  const muted = color('#51665D', '#BED2C9')
  const accent = color('#92532A', '#F3BF8B')
  widget.backgroundColor = color('#FCFAF4', '#192F29')
  widget.setPadding(12, 16, 12, 16)
  widget.refreshAfterDate = new Date((state.shown || Date.now()) + interval)
  widget.url = site
  function label(container, value, font, tint, lines = 1) {
    const text = container.addText(value)
    text.font = font
    text.textColor = tint
    text.lineLimit = lines
    text.minimumScaleFactor = 0.75
  }
  const entry = state.entries && state.entries[state.index]
  const title = widget.addStack()
  title.centerAlignContent()
  label(title, 'MyLexicon', Font.semiboldSystemFont(13), ink)
  title.addSpacer()
  if (entry)
    label(title, entry.collection === 'revisit' ? 'Revisit' : 'Library', Font.systemFont(12), muted)
  widget.addSpacer()
  if (entry) {
    label(widget, entry.text, new Font('Georgia', entry.text.length > 30 ? 19 : 24), ink, 2)
    widget.addSpacer(4)
    label(widget, entry.meaningZh || '尚未添加中文释义', Font.systemFont(15), muted, 2)
    widget.addSpacer()
    label(widget, entry.kind.toUpperCase(), Font.semiboldSystemFont(10), accent)
  } else {
    label(
      widget,
      state.message || 'Save and sync your first expression in MyLexicon.',
      Font.systemFont(16),
      ink,
      3,
    )
    widget.addSpacer()
  }
  return widget
}

const state = config.runsInApp ? await setup() : await rotate()
if (state) {
  if (state.entries) files.writeString(path, JSON.stringify(state))
  const widget = render(state)
  if (config.runsInApp) await widget.presentMedium()
  else Script.setWidget(widget)
}
Script.complete()
