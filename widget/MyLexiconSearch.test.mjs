import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { Library } from '../src/server/database'
import { createWidgetToken, widgetSearches } from '../src/server/widget'
import { linkedSearchId } from '../src/data/entryLink'
import { QUERY_LIMIT } from '../src/ai/entry'

const source = readFileSync(new URL('./MyLexiconSearch.js', import.meta.url), 'utf8')
const site = 'https://mylexicon.ethanyxw.dev'
const scriptURL = 'scriptable:///run?scriptName=MyLexicon%20Search'
const token = 'mls_' + 'x'.repeat(43)

async function phone({ family, inputs = [], send, paired = true, shortcut, inApp }) {
  const secrets = new Map(paired ? [['MyLexicon.Search.' + site, token]] : [])
  const opened = []
  const output = []
  const prompts = []
  let widget
  class Alert {
    addAction() {}
    addCancelAction() {}
    addTextField(_, text) {
      this.text = text
    }
    addSecureTextField() {
      this.secure = true
    }
    async presentAlert() {
      if (!inputs.length) throw Error('Unexpected prompt')
      prompts.push(this)
      this.input = inputs.shift()
      return this.input === null ? -1 : 0
    }
    textFieldValue() {
      return this.input
    }
  }
  class ListWidget {
    setPadding() {}
    addStack() {
      return this
    }
    addSpacer() {}
    centerAlignContent() {}
    addText() {
      return {}
    }
    addImage() {
      return {}
    }
  }
  class Request {
    constructor(url) {
      this.url = url
    }
    async loadJSON() {
      const [statusCode, body] = send(this)
      this.response = { statusCode }
      return body
    }
  }
  await runInNewContext('(async () => {' + source + '\n})()', {
    config: {
      runsInApp: inApp ?? (!family && shortcut === undefined),
      runsInWidget: !!family,
      runsWithSiri: shortcut !== undefined,
      widgetFamily: family,
    },
    args: { shortcutParameter: shortcut },
    Alert,
    Request,
    ListWidget,
    URLScheme: { forRunningScript: () => scriptURL },
    Safari: { open: (url) => opened.push(url) },
    Script: {
      setShortcutOutput: (value) => output.push(value),
      setWidget: (value) => {
        widget = value
      },
      complete() {},
    },
    Keychain: {
      contains: (key) => secrets.has(key),
      get: (key) => secrets.get(key),
      set: (key, value) => secrets.set(key, value),
      remove: (key) => secrets.delete(key),
    },
    Font: { semiboldSystemFont() {}, systemFont() {} },
    SFSymbol: { named: () => ({}) },
    Size: class {},
    Color: class {
      static dynamic() {}
    },
  })
  return { widget, opened, secrets, prompts, output }
}

it.each([true, false])(
  'lets Shortcuts own input and open exactly one URL (in app %s)',
  async (inApp) => {
    const id = 'a-_9'.repeat(8)
    const send = vi.fn(() => [200, { id }])
    const result = await phone({ shortcut: '  Hello #1 世界? 👋  ', inApp, send })
    expect(result.prompts).toEqual([])
    expect(result.opened).toEqual([])
    expect(result.output).toEqual([site + '/#search=' + id])
    expect(send).toHaveBeenCalledOnce()
    const request = send.mock.calls[0][0]
    expect(request.headers.Authorization).toBe('Bearer ' + token)
    expect(JSON.parse(request.body)).toEqual({ query: 'Hello #1 世界? 👋' })
  },
)

it('stops Shortcuts without navigation on missing input, invalid credentials or a bad response', async () => {
  const send = vi.fn()
  for (const shortcut of [null, '  ', 42, 'x'.repeat(QUERY_LIMIT + 1)])
    await expect(phone({ shortcut, send })).rejects.toThrow(/input|characters/i)
  await expect(phone({ shortcut: 'test', paired: false, send })).rejects.toThrow(/connect/)
  expect(send).not.toHaveBeenCalled()
  for (const reply of [[401], [500], [200, { id: 'https://example.com' }]]) {
    await expect(phone({ shortcut: 'test', send: () => reply })).rejects.toThrow(/declined|submit/)
  }
})

it('opens only Scriptable on tap and sends nothing on cancel, blank input or excessive length', async () => {
  const send = vi.fn()
  for (const family of ['small', 'medium']) {
    const result = await phone({ family, send })
    expect(result.widget.url).toBe(scriptURL)
    expect(result.opened).toEqual([])
  }
  for (const inputs of [[null], ['   '], ['x'.repeat(QUERY_LIMIT + 1), null]])
    expect((await phone({ inputs, send })).opened).toEqual([])
  expect(send).not.toHaveBeenCalled()
})

it('pairs and sends the finished text once, with only a short-lived ID in the browser link', async () => {
  const db = new Library(':memory:')
  try {
    const searches = widgetSearches(db)
    const { token } = createWidgetToken(db, 'search')
    const query = '我想说 “C++” & tea #1? 👋'
    const send = vi.fn((req) => [
      200,
      searches.submit(req.headers.Authorization, JSON.parse(req.body).query),
    ])
    const { opened, prompts } = await phone({
      paired: false,
      inputs: [token, '  ' + query + ' '],
      send,
    })
    expect(prompts[0].secure).toBe(true)
    expect(send).toHaveBeenCalledOnce()
    const request = send.mock.calls[0][0]
    expect(request.url).toBe(site + '/api/search/submit')
    expect(request.method).toBe('POST')
    expect(request.onRedirect()).toBeNull()
    expect(opened).toHaveLength(1)
    const id = linkedSearchId(new URL(opened[0]).hash)
    expect(opened[0]).toBe(site + '/#search=' + id)
    expect(searches.take(id)).toEqual({ query })
    vi.useFakeTimers()
    const pending = searches.submit('Bearer ' + token, query)
    vi.advanceTimersByTime(300000)
    expect(() => searches.take(pending.id)).toThrow(/expired/)
  } finally {
    vi.useRealTimers()
    db.close()
  }
})

it('keeps text for a retry and clears rejected credentials without opening the browser', async () => {
  const retry = await phone({ inputs: ['draft', null], send: () => [503] })
  expect(retry.prompts[1].text).toBe('draft')
  expect(retry.opened).toEqual([])
  const denied = await phone({ inputs: ['draft', 'OK'], send: () => [401] })
  expect(denied.secrets.size).toBe(0)
  expect(denied.opened).toEqual([])
})
