import { DEFAULT_SERVICE, serviceAddress, isServiceTab } from './config.js'

let opening
const pending = new Map()
const panels = new Map()
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function configuredService() {
  const { serviceUrl = DEFAULT_SERVICE } = await chrome.storage.local.get('serviceUrl')
  return serviceAddress(serviceUrl)
}
async function candidates(service) {
  const url = new URL(service)
  const tabs = await chrome.tabs.query({ url: url.protocol + '//' + url.hostname + '/*' })
  return tabs
    .filter((t) => isServiceTab(t.url, service))
    .sort((a, b) => Number(b.active) - Number(a.active))
}
async function openService(entryId) {
  const service = await configuredService()
  if (typeof entryId === 'string' && entryId && entryId.length <= 100) {
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(entryId)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
    await chrome.tabs.create({ url: service + '#entry=' + encoded, active: true })
    return
  }
  const [tab] = await candidates(service)
  if (!tab) return chrome.tabs.create({ url: service, active: true })
  await chrome.tabs.update(tab.id, { active: true })
  await chrome.windows.update(tab.windowId, { focused: true })
}
const relay = (id, request) =>
  chrome.tabs.sendMessage(id, { channel: 'mylexicon-service', request }, { frameId: 0 })
async function probe(tabId, service) {
  const tab = await chrome.tabs.get(tabId)
  if (!isServiceTab(tab.url, service)) {
    if (tab.status === 'loading' && isServiceTab(tab.pendingUrl, service)) return
    throw new Error('MyLexicon tab changed. Please reopen it.')
  }
  if (tab.status !== 'complete') return
  await chrome.scripting.executeScript({ target: { tabId }, files: ['service-bridge.js'] })
  const ping = await relay(tabId, { action: 'ping' })
  if (ping?.ok) return { ...ping.result, tabId, service }
}
async function choose(service, action) {
  let tabs = await candidates(service)
  if (!tabs.length) {
    opening ??= chrome.tabs.create({ url: service, active: false }).finally(() => {
      opening = undefined
    })
    tabs = [await opening]
  }
  const until = Date.now() + 10000
  do {
    const results = await Promise.all(
      tabs.map((tab) => probe(tab.id, service).catch(() => undefined)),
    )
    const usable = results
      .filter((t) => t?.ready && !t.locked)
      .sort((a, b) => (b.version ?? 1) - (a.version ?? 1))
    const compatible = action === 'translate' ? usable.filter((t) => t.canTranslate) : usable
    const best =
      (['explain', 'translate'].includes(action) && compatible.find((t) => t.aiReady)) ||
      compatible[0]
    if (usable.length && !compatible.length)
      throw new Error('请更新并刷新 MyLexicon 页面以使用快速翻译。')
    if (best) return best
    if (results.every((t) => t?.locked)) throw new Error('请先打开 MyLexicon 并登录。')
    await pause(200)
  } while (Date.now() < until)
  throw new Error('无法连接。请打开 MyLexicon，更新或刷新页面后重试。')
}
async function requestService(request, reader) {
  if (request.action === 'cancel') {
    const live = pending.get(request.requestId)
    if (live) {
      live.cancelled = true
      if (live.tabId) await relay(live.tabId, request)
    }
    return { cancelled: true }
  }
  const key = request.token ? 'preview:' + request.token : undefined
  const live = { reader }
  const streaming = ['explain', 'translate'].includes(request.action)
  if (streaming) pending.set(request.requestId, live)
  try {
    const service = (live.service = await configuredService())
    let route
    if (key) {
      const saved = (await chrome.storage.session.get(key))[key]
      if (!saved || saved.service !== service || saved.expires < Date.now()) {
        if (request.action === 'discard') return { discarded: true }
        throw new Error(
          'This preview is no longer connected. Check Revisit or look up the selection again.',
        )
      }
      route = await probe(saved.tabId, service)
      if (!route?.ready || route.locked) throw new Error('请打开 MyLexicon 并登录后重试。')
    } else route = await choose(service, request.action)
    if (live.cancelled) throw new Error('Cancelled')
    if (request.action === 'quick' && route.version !== 2)
      throw new Error('请更新并刷新 MyLexicon 以使用快速收藏。')
    if (
      request.action === 'explain' &&
      route.version !== 2 &&
      /\p{Script=Han}/u.test(request.input?.text || '')
    )
      throw new Error('请更新并刷新 MyLexicon 以使用中译英。')
    live.tabId = route.tabId
    const response = await relay(route.tabId, request)
    if (!response?.ok) throw new Error(response?.error || '请刷新 MyLexicon 后重试。')
    const result = response.result
    if (result.token) {
      const session = await chrome.storage.session.get(null)
      const expired = Object.keys(session).filter(
        (k) => k.startsWith('preview:') && session[k]?.expires < Date.now(),
      )
      if (expired.length) await chrome.storage.session.remove(expired)
      const record = {
        tabId: route.tabId,
        service,
        expires: Date.now() + (request.action === 'explain' ? 1800000 : 30000),
      }
      await chrome.storage.session.set({ ['preview:' + result.token]: record })
    }
    if (request.action === 'discard') await chrome.storage.session.remove(key)
    return result
  } finally {
    if (streaming) pending.delete(request.requestId)
  }
}

async function showSelection(tab, text = '', frameId = 0, quick = false) {
  if (!tab?.id || !/^https?:/i.test(tab.url || '')) return showPanel(tab, text, quick)
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId] },
      files: ['capture.js'],
    })
  } catch {
    if (frameId) return showSelection(tab, text, 0, quick)
    return showPanel(tab, text, quick)
  }
  await chrome.tabs.sendMessage(tab.id, { channel: 'mylexicon-show', text, quick }, { frameId })
}

// Browser PDF viewers may expose selectionText through their menu but deny injection.
// Hand the selection to the extension's own panel, or allow manual paste there.
async function showPanel(tab, text = '', quick = false, frameId, translate = false) {
  if (!tab?.id || !chrome.sidePanel?.open) return chrome.runtime.openOptionsPage()
  const windowId = tab.windowId
  const url = /^https?:/i.test(tab.url || '') ? tab.url : ''
  // Open during the menu gesture, before awaiting content script injection.
  await chrome.sidePanel.open({ windowId })
  let input = {
    text,
    context: '',
    url: url.split(/[?#]/)[0],
    title: tab.title?.slice(0, 500) || '',
  }
  if (text && url && frameId !== undefined) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frameId] },
        files: ['capture.js'],
      })
      input =
        (await chrome.tabs.sendMessage(
          tab.id,
          { channel: 'mylexicon-input', text },
          { frameId },
        )) || input
    } catch {
      /* Restricted viewers only supply the menu selection. */
    }
  }
  const message = { windowId, action: 'panel-input', input, quick, translate }
  panels.set(windowId, message)
  setTimeout(() => {
    if (panels.get(windowId) === message) panels.delete(windowId)
  }, 10000)
  void chrome.runtime.sendMessage({ action: 'panel-ready', windowId }).catch(() => {})
}
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, title] of [
      ['explain-selection', 'Explain / Translate · 中英释义'],
      ['translate-selection', 'Translate only · 快速翻译'],
      ['quick-save', 'Quick Save · 收藏到 Revisit'],
      ['panel', 'Open in side panel · 侧栏阅读'],
    ])
      chrome.contextMenus.create({
        id,
        title,
        contexts: id === 'panel' ? ['selection', 'page', 'action'] : ['selection'],
      })
  })
})
const failed = () => chrome.runtime.openOptionsPage()
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'translate-selection')
    void showPanel(tab, info.selectionText, false, undefined, true).catch(failed)
  else if (info.menuItemId === 'panel')
    void showPanel(tab, info.selectionText, false, info.frameId ?? 0).catch(failed)
  else
    void showSelection(
      tab,
      info.selectionText,
      info.frameId,
      info.menuItemId === 'quick-save',
    ).catch(failed)
})
chrome.commands.onCommand.addListener((command, tab) => {
  if (!['explain-selection', 'quick-save'].includes(command)) return
  void (async () => {
    tab ??= (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    await showSelection(tab, '', 0, command === 'quick-save')
  })().catch(failed)
})

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  const panel = sender.url === chrome.runtime.getURL('panel.html')
  const extensionReader = panel || sender.url === chrome.runtime.getURL('popup.html')
  if (message.action === 'take-panel' && panel) {
    const item = panels.get(message.windowId)
    panels.delete(message.windowId)
    respond(item ?? null)
    return
  }
  if (message.action === 'capture-preview') {
    const live = pending.get(message.requestId)
    if (
      !live ||
      live.cancelled ||
      live.tabId !== sender.tab?.id ||
      !isServiceTab(sender.url, live.service)
    )
      return
    const data = {
      channel: 'mylexicon-preview',
      requestId: message.requestId,
      preview: message.preview,
    }
    const { reader } = live
    void (
      reader.extensionReader
        ? chrome.runtime.sendMessage(data)
        : chrome.tabs.sendMessage(reader.tab.id, data, { frameId: reader.frameId })
    ).catch(() => {})
    return
  }
  let work
  if (message.action === 'open-service') work = openService(message.entryId)
  else if (
    message.action === 'capture-request' &&
    (extensionReader || (sender.tab && /^https?:\/\//i.test(sender.url || '')))
  )
    work = requestService(message.request, { ...sender, extensionReader })
  else return
  const keepAlive = setInterval(() => {
    void chrome.runtime.getPlatformInfo()
  }, 20000)
  void work
    .then(
      (result) => respond({ ok: true, result }),
      (error) => respond({ ok: false, error: error.message || 'Capture failed.' }),
    )
    .finally(() => clearInterval(keepAlive))
  return true
})
