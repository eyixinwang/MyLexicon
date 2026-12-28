// MyLexicon Glance · Copy this script from Settings → iPhone widget.
// Run once in Scriptable to connect. Never put a token in the script.
const site = 'https://mylexicon.ethanyxw.dev'
const key = 'MyLexicon.Glance.' + site
const files = FileManager.local()
const path = files.joinPath(files.libraryDirectory(), 'glance-' + site.slice(8) + '.json')
const interval = 30 * 60 * 1000
const refresh = 4 * 60 * 60 * 1000
const maxAge = 24 * 60 * 60 * 1000
const detailFields = [
  'partOfSpeech',
  'wordForms',
  'pronunciationUk',
  'pronunciationUs',
  'pronunciation',
  'domain',
  'register',
  'usage',
]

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
        detailFields.every((field) => e[field] === undefined || typeof e[field] === 'string') &&
        (e.medium === undefined || ['spoken', 'written', 'both'].includes(e.medium)) &&
        (e.example === undefined ||
          (e.example && typeof e.example.en === 'string' && typeof e.example.zh === 'string')) &&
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
    if (choice === 0) return rotate('preview')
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

// Insert an extra turn for each sentence halfway around the cached batch.
// Keep index on the regular card so a refresh never skips intervening entries.
function extraSentence(entries, index) {
  if (entries.length < 3 || entries.every((entry) => entry.kind === 'sentence')) return
  const candidate = entries[(index + Math.ceil(entries.length / 2)) % entries.length]
  if (candidate.kind === 'sentence') return candidate
}

async function rotate(mode) {
  if (!Keychain.contains(key)) return { message: 'Run MyLexicon in Scriptable to connect.' }
  const now = Date.now()
  const cache = loadCache(now)
  if (mode === 'auto' && cache && now - cache.shown < interval) return cache
  const bonus = !!(cache && !cache.bonus && extraSentence(cache.entries, cache.index))

  // A Next tap can exhaust a full batch well before the scheduled download.
  if (
    mode === 'preview' ||
    !cache ||
    !cache.entries.length ||
    (mode === 'next' && cache.entries.length === 1) ||
    (cache.entries.length === 48 && cache.index === 47 && !bonus) ||
    (!bonus && now - cache.fetched >= refresh)
  ) {
    const regular = cache && cache.entries[cache.index]
    const entries = await download(Keychain.get(key), regular && regular.cursor)
    if (entries === 'denied') {
      disconnect()
      return { message: 'Access ended. Reconnect in Scriptable.' }
    }
    if (entries) return { entries, index: 0, fetched: now, shown: now }
    if (!cache || !cache.entries.length) return { message: 'Connect to the internet to refresh.' }
  }
  const index = bonus ? cache.index : (cache.index + 1) % cache.entries.length
  return { ...cache, index, bonus, shown: now }
}

function pronunciation(entry) {
  const uk = entry.pronunciationUk
  const us = entry.pronunciationUs
  if (uk && uk === us) return 'UK & US  ' + uk
  return [uk && 'UK  ' + uk, us && 'US  ' + us].filter(Boolean).join('     ') || entry.pronunciation
}

function displayedEntry(state) {
  if (!state || !state.entries) return
  return state.bonus ? extraSentence(state.entries, state.index) : state.entries[state.index]
}

const playPrefix = 'pronounce:'

async function playWord(cursor, inWidget) {
  // Only read the current card. Playback must never rotate or download a batch.
  const state = Keychain.contains(key) && loadCache(Date.now())
  const entry = displayedEntry(state)
  const current = entry && entry.kind === 'word' && entry.cursor === cursor
  let failed = false
  if (current) {
    try {
      const speech = Speech.speak(entry.text.trim())
      // Scriptable's void API can return before the word finishes. Give the
      // extension a short playback window before handing the widget back to iOS.
      if (inWidget && speech === undefined) {
        await new Promise((resolve) => Timer.schedule(1500, false, resolve))
      } else {
        await speech
      }
    } catch {
      failed = true
    }
  }
  if (inWidget) {
    const unavailable = { message: 'Refresh Glance in Scriptable to load your words.' }
    Script.setWidget(render(state || unavailable, failed))
  } else if (!current || failed) {
    const alert = new Alert()
    alert.title = 'MyLexicon Glance'
    alert.message = failed
      ? 'Could not play this word. Tap the card to try the voices in MyLexicon.'
      : 'This card is no longer current. Refresh Glance and tap the speaker again.'
    alert.addAction('OK')
    await alert.presentAlert()
  }
}

function render(state, speechFailed = false) {
  const widget = new ListWidget()
  const entry = displayedEntry(state)
  const forms = entry && entry.kind === 'word' && entry.wordForms
  let playInApp
  const large = config.runsInApp || config.widgetFamily === 'large'
  const color = (light, dark) => Color.dynamic(new Color(light), new Color(dark))
  const ink = color('#183E34', '#F7F2E5')
  const muted = color('#51665D', '#BED2C9')
  const accent = color('#92532A', '#F3BF8B')
  widget.backgroundColor = color('#FCFAF4', '#192F29')
  if (large) widget.setPadding(14, 18, 14, 18)
  else widget.setPadding(10, 16, 10, 16)
  widget.refreshAfterDate = new Date((state.shown || Date.now()) + interval)
  function label(container, value, font, tint, lines = 1) {
    const text = container.addText(value)
    text.font = font
    text.textColor = tint
    text.lineLimit = lines
    text.minimumScaleFactor = 0.75
  }
  function wordLine(value, font, tint, lines, audio) {
    if (!audio || entry.kind !== 'word' || (!large && config.widgetFamily !== 'medium')) {
      return label(widget, value, font, tint, lines)
    }
    const row = widget.addStack()
    row.centerAlignContent()
    label(row, value, font, tint, lines)
    row.addSpacer(5)
    const run = URLScheme.forRunningScript()
    const url = run + (run.includes('?') ? '&' : '?') + 'pronounce=' + entry.cursor
    const canPlayHere =
      !config.runsInApp &&
      interactive &&
      typeof Speech !== 'undefined' &&
      typeof Speech.speak === 'function'
    if (canPlayHere) playInApp = url
    const action = { id: playPrefix + entry.cursor }
    if (canPlayHere && typeof row.setAction !== 'function') {
      row.addButton('🔊', action)
      return
    }
    const speaker = row.addStack()
    speaker.setPadding(4, 7, 4, 7)
    speaker.backgroundColor = color('#EAF0E8', '#254139')
    speaker.cornerRadius = 12
    const icon = speaker.addImage(SFSymbol.named('speaker.wave.2.fill').image)
    icon.imageSize = new Size(17, 16)
    icon.tintColor = ink
    if (canPlayHere) speaker.setAction('Pronounce word', action)
    else speaker.url = url
  }
  function largeCard(entry) {
    const sentence = entry.kind === 'sentence'
    const part = !sentence && entry.partOfSpeech
    const ipa = !sentence && pronunciation(entry)
    const example = !sentence && entry.example
    const medium = { spoken: 'Speaking', written: 'Writing', both: 'Speaking & writing' }[
      entry.medium
    ]
    const classification = [medium, entry.domain].filter(Boolean).join('  ·  ')
    const guidance = [...new Set([entry.register, entry.usage].filter(Boolean))].join('  ·  ')
    const dense = !!(forms || example || ipa || guidance)
    // Save vertical space when a pronunciation or translation needs a second line.
    const wrapIpa = ipa && ipa.length > (entry.kind === 'word' ? 35 : 42)
    const wraps = entry.text.length > 18 || entry.meaningZh.length > 15 || wrapIpa
    const compact = (example && wraps) || (forms && (wraps || forms.length > 32))
    const size = entry.text.length > 65 ? 20 : wraps || forms ? 23 : dense ? 28 : 32
    const lines = example || forms ? 2 : dense ? 3 : 4

    label(
      widget,
      [entry.kind.toUpperCase(), part].filter(Boolean).join('  ·  '),
      Font.semiboldSystemFont(12),
      accent,
    )
    widget.addSpacer(dense ? 4 : 10)
    wordLine(entry.text, new Font('Georgia', size), ink, lines, !ipa)
    if (ipa) {
      widget.addSpacer(3)
      wordLine(ipa, Font.systemFont(compact ? 13 : 14), muted, wrapIpa ? 2 : 1, true)
    }
    widget.addSpacer(dense ? 5 : 12)
    label(
      widget,
      entry.meaningZh || '尚未添加中文释义',
      Font.systemFont(dense ? 17 : 19),
      ink,
      lines,
    )
    if (forms) {
      widget.addSpacer(5)
      label(widget, forms, Font.semiboldSystemFont(13), ink, 3)
    }
    if (classification || guidance) widget.addSpacer(forms ? 5 : 8)
    if (classification) label(widget, classification, Font.semiboldSystemFont(13), accent)
    if (guidance) {
      if (classification) widget.addSpacer(3)
      label(widget, guidance, Font.systemFont(13), muted, compact ? 1 : 2)
    }
    if (example && example.en) {
      widget.addSpacer(8)
      const box = widget.addStack()
      box.layoutVertically()
      box.backgroundColor = color('#EAF0E8', '#254139')
      box.cornerRadius = 10
      box.setPadding(7, 10, 7, 10)
      label(box, example.en, Font.systemFont(15), ink, forms && compact ? 1 : 2)
      // Keep the English example readable when the headword or translation wraps.
      if (example.zh && !compact) {
        box.addSpacer(2)
        label(box, example.zh, Font.systemFont(13), muted)
      }
    }
  }
  // The cursor encodes the stable record ID. Keep credentials out of links.
  widget.url = entry ? site + '/#entry=' + entry.cursor : site
  const title = widget.addStack()
  title.centerAlignContent()
  label(title, 'MyLexicon', Font.semiboldSystemFont(large ? 16 : 13), ink)
  title.addSpacer()
  const interactive =
    typeof title.addButton === 'function' &&
    (large || config.widgetFamily === 'medium') &&
    parseInt(Device.systemVersion(), 10) >= 17
  if (interactive && state.entries) title.addButton(entry ? '↻ Next' : 'Refresh', { id: 'next' })
  widget.addSpacer()
  if (entry) {
    const collection = entry.collection === 'revisit' ? 'Revisit' : 'Library'
    const kind = entry.kind.toUpperCase()
    if (large) largeCard(entry)
    else if (forms && config.widgetFamily === 'medium') {
      wordLine(entry.text, new Font('Georgia', 20), ink, 1, true)
      widget.addSpacer(3)
      label(widget, entry.meaningZh || '尚未添加中文释义', Font.systemFont(14), muted)
      widget.addSpacer(4)
      label(widget, forms, Font.semiboldSystemFont(12), ink, 2)
    } else {
      wordLine(entry.text, new Font('Georgia', entry.text.length > 30 ? 18 : 22), ink, 2, true)
      widget.addSpacer(4)
      label(widget, entry.meaningZh || '尚未添加中文释义', Font.systemFont(15), muted, 2)
    }
    widget.addSpacer()
    const footer = widget.addStack()
    label(
      footer,
      large ? collection : kind + ' · ' + collection,
      Font.semiboldSystemFont(large ? 13 : 10),
      muted,
    )
    footer.addSpacer()
    // Speech may fail silently in a widget. Keep the app link independently tappable.
    if (playInApp) {
      const fallback = footer.addStack()
      fallback.url = playInApp
      label(
        fallback,
        speechFailed ? 'Try in app ↗' : 'Play in app ↗',
        Font.semiboldSystemFont(large ? 13 : 11),
        speechFailed ? accent : ink,
      )
      footer.addSpacer()
    }
    label(footer, 'Open entry ↗', Font.semiboldSystemFont(large ? 13 : 11), ink)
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

const actionId = args.widgetAction && args.widgetAction.id
if (!config.runsInApp && typeof actionId === 'string' && actionId.startsWith(playPrefix)) {
  await playWord(actionId.slice(playPrefix.length), true)
} else if (
  config.runsInApp &&
  args.queryParameters &&
  args.queryParameters.pronounce !== undefined
) {
  await playWord(args.queryParameters.pronounce, false)
} else {
  const next = actionId === 'next'
  const state = next
    ? await rotate('next')
    : config.runsInApp
      ? await setup()
      : await rotate('auto')
  if (state) {
    if (state.entries) files.writeString(path, JSON.stringify(state))
    const widget = render(state)
    if (config.runsInApp && !next) await widget.presentLarge()
    else Script.setWidget(widget)
  }
}
Script.complete()
