// MyLexicon Search · Supports Shortcuts → Ask for Input → Run Script → Open URLs.
const site = 'https://mylexicon.ethanyxw.dev'
const limit = 5000
const key = 'MyLexicon.Search.' + site

function render() {
  const widget = new ListWidget()
  // Tapping anywhere runs this script in Scriptable, where the keyboard is available.
  widget.url = URLScheme.forRunningScript()
  const small = config.widgetFamily === 'small'
  const color = (light, dark) => Color.dynamic(new Color(light), new Color(dark))
  const ink = color('#183E34', '#F7F2E5')
  const muted = color('#51665D', '#BED2C9')
  widget.backgroundColor = color('#FCFAF4', '#192F29')
  widget.setPadding(14, 14, 14, 14)
  function label(container, value, font, tint) {
    const text = container.addText(value)
    text.font = font
    text.textColor = tint
    text.lineLimit = 1
    text.minimumScaleFactor = 0.8
  }
  label(widget, 'MyLexicon', Font.semiboldSystemFont(15), ink)
  widget.addSpacer()
  const bar = widget.addStack()
  bar.centerAlignContent()
  bar.backgroundColor = color('#EAF0E8', '#254139')
  bar.cornerRadius = 18
  bar.setPadding(10, 12, 10, 12)
  const icon = bar.addImage(SFSymbol.named('magnifyingglass').image)
  icon.imageSize = new Size(16, 16)
  icon.tintColor = ink
  bar.addSpacer(8)
  label(bar, small ? 'Search' : 'Search English or Chinese', Font.systemFont(15), ink)
  bar.addSpacer()
  widget.addSpacer()
  label(widget, small ? 'English / 中文' : 'Word, phrase or sentence', Font.systemFont(12), muted)
  return widget
}

async function submit(text) {
  const request = new Request(site + '/api/search/submit')
  request.method = 'POST'
  request.headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + Keychain.get(key),
  }
  request.body = JSON.stringify({ query: text })
  request.timeoutInterval = 10
  request.onRedirect = () => null
  let result
  try {
    result = await request.loadJSON()
  } catch {
    // Scriptable may reject the request before returning an HTTP error body.
  }
  const status = request.response && request.response.statusCode
  if (status === 200 && typeof result?.id === 'string' && /^[\w-]{32}$/.test(result.id))
    return { url: site + '/#search=' + result.id }
  if (status === 401) {
    Keychain.remove(key)
    return {
      error: 'Search token declined. Reconnect with a token from Settings → iPhone search widget.',
    }
  }
  return { error: 'Could not submit your search. Check your connection and try again.' }
}

// Shortcuts owns both the prompt and navigation. Never return an error as a
// URL or accept search text from an untrusted scriptable:// link.
async function fromShortcut(input) {
  if (typeof input !== 'string' || !input.trim())
    throw new Error('Pass the text from Ask for Input to the Scriptable Parameter field.')
  const text = input.trim()
  if (text.length > limit) throw new Error('Keep your query within ' + limit + ' characters.')
  if (!Keychain.contains(key))
    throw new Error('Run MyLexicon Search in Scriptable once to connect your Search token.')
  const result = await submit(text)
  if (!result.url) throw new Error(result.error)
  Script.setShortcutOutput(result.url)
}

async function search() {
  if (!Keychain.contains(key)) {
    const setup = new Alert()
    setup.title = 'Connect MyLexicon Search'
    setup.message = 'Paste the token from Settings → iPhone search widget at ' + site
    setup.addSecureTextField('Search token', '')
    setup.addAction('Continue')
    setup.addCancelAction('Cancel')
    if ((await setup.presentAlert()) !== 0) return
    const token = setup.textFieldValue(0).trim()
    if (!/^mls_[\w-]{43}$/.test(token)) return 'Check your Search token and run the script again.'
    Keychain.set(key, token)
  }
  let text = ''
  let error = ''
  while (true) {
    const dialog = new Alert()
    dialog.title = 'MyLexicon Search'
    dialog.message =
      text.length > limit ? 'Keep your query within ' + limit + ' characters.' : error
    dialog.addTextField('English or 中文', text)
    dialog.addAction('Search')
    dialog.addCancelAction('Cancel')
    if ((await dialog.presentAlert()) !== 0) return
    text = dialog.textFieldValue(0).trim()
    if (!text) return
    if (text.length > limit) continue
    const result = await submit(text)
    if (result.url) {
      Safari.open(result.url)
      return
    }
    error = result.error
    if (!Keychain.contains(key)) return error
  }
}

if (!config.runsInWidget && (config.runsWithSiri || args.shortcutParameter != null)) {
  await fromShortcut(args.shortcutParameter)
} else if (config.runsInApp) {
  const message = await search()
  if (message) {
    const alert = new Alert()
    alert.title = 'MyLexicon Search'
    alert.message = message
    alert.addAction('OK')
    await alert.presentAlert()
  }
} else Script.setWidget(render())
Script.complete()
