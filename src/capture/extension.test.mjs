import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SERVICE, isServiceTab, serviceAddress } from '../../extension/config.js'

const workerSource = (
  await readFile(new URL('../../extension/background.js', import.meta.url), 'utf8')
).replace(/^import .*\n/, '')
function event() {
  const listeners = []
  return { addListener: (fn) => listeners.push(fn), listeners }
}
function worker() {
  let activeService = 10
  const session = {}
  const serviceTabs = [10, 11].map((id) => ({
    id,
    windowId: 1,
    url: DEFAULT_SERVICE,
    status: 'complete',
    active: id === 10,
  }))
  const sendMessage = vi.fn(async (id, message) => {
    const request = message.request
    if (request.action === 'ping') return { ok: true, result: { ready: true } }
    if (request.action === 'explain')
      return { ok: true, result: { token: 'preview-token', data: { text: 'example' } } }
    if (request.action === 'save')
      return { ok: true, result: { entryId: 'entry-id', collection: 'revisit' } }
    return { ok: true, result: { discarded: true } }
  })
  const chrome = {
    runtime: {
      id: 'extension-id',
      sendMessage: vi.fn(async () => {}),
      getURL: (path) => 'chrome-extension://extension-id/' + path,
      onMessage: event(),
      onInstalled: event(),
      openOptionsPage: vi.fn(),
      getPlatformInfo: vi.fn(async () => ({})),
    },
    contextMenus: { onClicked: event(), removeAll: vi.fn(), create: vi.fn() },
    action: { onClicked: event() },
    commands: { onCommand: event() },
    scripting: { executeScript: vi.fn(async () => {}) },
    tabs: {
      query: vi.fn(async () =>
        serviceTabs.map((tab) => ({ ...tab, active: tab.id === activeService })),
      ),
      get: vi.fn(async (id) => serviceTabs.find((tab) => tab.id === id)),
      create: vi.fn(async (options) => ({ id: 12, windowId: 1, status: 'complete', ...options })),
      update: vi.fn(async () => {}),
      sendMessage,
    },
    windows: { update: vi.fn(async () => {}) },
    storage: {
      local: { get: vi.fn(async () => ({ serviceUrl: DEFAULT_SERVICE })) },
      session: {
        get: async (key) => (key === null ? { ...session } : { [key]: session[key] }),
        set: async (data) => Object.assign(session, data),
        remove: async (key) => {
          for (const k of [key].flat()) delete session[k]
        },
      },
    },
  }
  runInNewContext(workerSource, {
    chrome,
    DEFAULT_SERVICE,
    serviceAddress,
    isServiceTab,
    URL,
    setInterval,
    clearInterval,
    setTimeout,
    Date,
  })
  async function request(
    value,
    sender = { id: 'extension-id', tab: { id: 1 }, url: 'https://example.com/article' },
  ) {
    return new Promise((resolve, reject) => {
      const accepted = chrome.runtime.onMessage.listeners[0](
        { action: 'capture-request', request: value },
        sender,
        resolve,
      )
      if (!accepted) reject(new Error('rejected sender'))
    })
  }
  return {
    chrome,
    request,
    session,
    switchService: () => {
      activeService = 11
    },
  }
}

describe('extension routing and permissions', () => {
  it('delivers streamed and final responses to the toolbar popup without a sender tab', async () => {
    const f = worker()
    const { runtime, tabs } = f.chrome
    const input = { text: '调用', context: '', url: '', title: '' }
    const request = { action: 'explain', requestId: 'typed', input }
    const sender = { id: runtime.id, url: runtime.getURL('popup.html') }
    tabs.sendMessage.mockImplementation(async (id, message) => {
      if (message.request.action === 'ping')
        return { ok: true, result: { ready: true, version: 2 } }
      expect(message.request).toEqual(request)
      runtime.onMessage.listeners[0](
        { action: 'capture-preview', requestId: 'typed', preview: { text: 'call' } },
        { id: runtime.id, tab: { id }, url: DEFAULT_SERVICE },
        () => {},
      )
      return { ok: true, result: { token: 'typed-preview', data: { text: 'call' } } }
    })
    await expect(
      f.request(request, { ...sender, url: runtime.getURL('other.html') }),
    ).rejects.toThrow('rejected sender')
    expect(await f.request(request, sender)).toMatchObject({
      ok: true,
      result: { data: { text: 'call' } },
    })
    expect(runtime.sendMessage).toHaveBeenCalledWith({
      channel: 'mylexicon-preview',
      requestId: 'typed',
      preview: { text: 'call' },
    })
    expect(f.session['preview:typed-preview'].tabId).toBe(10)
  })
  it('routes translation to an updated tab and streams to the popup without issuing a save token', async () => {
    const f = worker()
    const { runtime, tabs } = f.chrome
    const sender = { id: runtime.id, url: runtime.getURL('popup.html') }
    const request = { action: 'translate', requestId: 'plain', text: '请稍候。' }
    expect(await f.request(request, sender)).toMatchObject({
      ok: false,
      error: expect.stringContaining('更新'),
    })
    tabs.sendMessage.mockImplementation(async (id, message) => {
      if (message.request.action === 'ping')
        return {
          ok: true,
          result: { ready: true, version: 2, canTranslate: id === 11, aiReady: true },
        }
      expect(id).toBe(11)
      expect(message.request).toEqual(request)
      runtime.onMessage.listeners[0](
        { action: 'capture-preview', requestId: 'plain', preview: { translation: 'Please' } },
        { id: runtime.id, tab: { id }, url: DEFAULT_SERVICE },
        () => {},
      )
      return { ok: true, result: { translation: 'Please wait.' } }
    })
    expect(await f.request(request, sender)).toEqual({
      ok: true,
      result: { translation: 'Please wait.' },
    })
    expect(runtime.sendMessage).toHaveBeenCalledWith({
      channel: 'mylexicon-preview',
      requestId: 'plain',
      preview: { translation: 'Please' },
    })
    expect(f.session).toEqual({})
  })
  it('accepts only the intended service origin/path and local development', () => {
    expect(serviceAddress(DEFAULT_SERVICE)).toBe(DEFAULT_SERVICE)
    expect(serviceAddress('http://127.0.0.1:5174/')).toBe('http://127.0.0.1:5174/')
    expect(isServiceTab(`${DEFAULT_SERVICE}?view=revisit`, DEFAULT_SERVICE)).toBe(true)
    for (const value of [
      'https://evil.example/',
      'https://wrong.example/other/',
      'http://127.0.0.1:5173/?secret=key',
      'http://user:password@localhost:5173/',
    ])
      expect(() => serviceAddress(value)).toThrow()
    expect(isServiceTab('https://wrong.example/other/', DEFAULT_SERVICE)).toBe(false)
    expect(isServiceTab(`${DEFAULT_SERVICE}extra/`, DEFAULT_SERVICE)).toBe(false)
  })
  it('prefers an AI-ready service, forwards only its preview and expires stale session routes', async () => {
    const f = worker()
    f.session['preview:old'] = { expires: 0 }
    const sender = { id: 'extension-id', tab: { id: 5 }, frameId: 2, url: 'https://example.org/' }
    const forwarded = []
    f.chrome.tabs.sendMessage.mockImplementation(async (id, message, options) => {
      if (message.channel === 'mylexicon-preview') {
        forwarded.push({ id, message, options })
        return
      }
      if (message.request.action === 'ping')
        return { ok: true, result: { ready: true, version: 2, aiReady: id === 11 } }
      expect(id).toBe(11)
      for (const tab of [10, 11])
        f.chrome.runtime.onMessage.listeners[0](
          {
            action: 'capture-preview',
            requestId: 'reading',
            preview: { text: 'flux', meaningZh: '通量' },
          },
          { id: 'extension-id', tab: { id: tab }, url: DEFAULT_SERVICE },
          () => {},
        )
      return { ok: true, result: { token: 'abc' } }
    })
    await f.request({ action: 'explain', requestId: 'reading' }, sender)
    expect(forwarded).toMatchObject([
      {
        id: 5,
        message: { requestId: 'reading', preview: { meaningZh: '通量' } },
        options: { frameId: 2 },
      },
    ])
    expect(f.session['preview:abc'].tabId).toBe(11)
    expect(f.session['preview:old']).toBeUndefined()
  })
  it('stops before sending selections to locked tabs or Quick Save to an old service', async () => {
    const f = worker()
    expect(await f.request({ action: 'quick' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('更新'),
    })
    f.chrome.tabs.sendMessage.mockResolvedValue({ ok: true, result: { locked: true } })
    expect(await f.request({ action: 'explain' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('登录'),
    })
    expect(f.chrome.tabs.sendMessage.mock.calls.every(([, m]) => m.request.action === 'ping')).toBe(
      true,
    )
  })
  it('routes Quick Save to the selected frame and keeps Explain a separate command', async () => {
    const f = worker()
    const tab = { id: 22, url: 'https://example.com/' }
    f.chrome.tabs.sendMessage.mockResolvedValue({ shown: true })
    f.chrome.commands.onCommand.listeners[0]('quick-save', tab)
    f.chrome.contextMenus.onClicked.listeners[0](
      { menuItemId: 'explain-selection', selectionText: 'reading', frameId: 3 },
      tab,
    )
    await vi.waitFor(() => expect(f.chrome.tabs.sendMessage).toHaveBeenCalledTimes(2))
    expect(f.chrome.tabs.sendMessage).toHaveBeenCalledWith(
      22,
      { channel: 'mylexicon-show', text: '', quick: true },
      { frameId: 0 },
    )
    expect(f.chrome.tabs.sendMessage).toHaveBeenCalledWith(
      22,
      { channel: 'mylexicon-show', text: 'reading', quick: false },
      { frameId: 3 },
    )
  })
  it('routes a save and discard to the original service tab even after another service tab becomes active', async () => {
    const f = worker()
    await f.request({ action: 'explain', requestId: 'lookup-id', input: {} })
    expect(f.session['preview:preview-token'].tabId).toBe(10)
    expect(f.session['request:lookup-id']).toBeUndefined()
    f.switchService()
    const saved = await f.request({ action: 'save', token: 'preview-token' })
    expect(saved).toMatchObject({ ok: true, result: { collection: 'revisit' } })
    expect(f.chrome.tabs.sendMessage).toHaveBeenLastCalledWith(
      10,
      expect.objectContaining({ request: { action: 'save', token: 'preview-token' } }),
      { frameId: 0 },
    )
    await f.request({ action: 'discard', token: 'preview-token' })
    expect(f.session['preview:preview-token']).toBeUndefined()
    expect(f.chrome.tabs.create).not.toHaveBeenCalled()
    expect(f.chrome.tabs.update).not.toHaveBeenCalled()
  })
  it('rejects other extensions and unknown save routes without opening or writing anything', async () => {
    const f = worker()
    await expect(
      f.request(
        { action: 'save', token: 'forged' },
        { id: 'other-extension', tab: { id: 1 }, url: 'https://example.com/' },
      ),
    ).rejects.toThrow('rejected')
    await expect(f.request({ action: 'save', token: 'forged' })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('no longer connected'),
    })
    expect(f.chrome.tabs.sendMessage).not.toHaveBeenCalled()
    expect(f.chrome.tabs.create).not.toHaveBeenCalled()
  })
})
