import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (name) => readFile(new URL('../../extension/' + name, import.meta.url), 'utf8')
const script = await read('panel.js')
const selection = {
  text: 'call',
  context: 'Call the function.',
  title: 'Reference',
  url: 'https://example.org/',
}

function popup(url = selection.url, getInput = async () => selection) {
  const handlers = {}
  const field = {
    value: '',
    maxLength: 5000,
    focus: vi.fn(),
    select: vi.fn(),
    addEventListener: (name, handler) => {
      handlers[name] = handler
    },
    setCustomValidity: (message) => {
      field.message = message
    },
    reportValidity: () => !field.message,
  }
  const form = { requestSubmit: () => form.onsubmit({ preventDefault() {} }) }
  const elements = { textarea: field, form, '#translate': {}, '#collect': {}, '#open': {} }
  const document = {
    body: { classList: { contains: (value) => value === 'popup' } },
    querySelector: (key) => elements[key],
  }
  const capture = { translate: vi.fn(), show: vi.fn(), close: vi.fn() }
  const chrome = {
    tabs: { query: async () => [{ id: 4, url }], sendMessage: vi.fn(getInput) },
    scripting: { executeScript: vi.fn(async () => {}) },
  }
  runInNewContext(script, { document, chrome, __myLexiconCapture: capture })
  return {
    field,
    chrome,
    capture,
    type(value) {
      field.value = value
      handlers.input()
    },
    enter: (options = {}) => handlers.keydown({ key: 'Enter', preventDefault() {}, ...options }),
    translate: () => elements['#translate'].onclick(),
    collect: () => elements['#collect'].onclick(),
  }
}

it('opens an editable popup from the toolbar with the shared reader scripts', async () => {
  const manifest = JSON.parse(await read('manifest.json'))
  expect(manifest.action.default_popup).toBe('popup.html')
  const html = await read(manifest.action.default_popup)
  expect(html).toContain('<textarea')
  expect(html).toContain('src="capture.js"')
  expect(html).toContain('src="panel.js"')
})

it('supports manual lookup on restricted pages and respects line breaks and IME input', async () => {
  const p = popup('chrome://extensions/')
  expect(p.field.focus).toHaveBeenCalled()
  p.type('  ')
  p.enter()
  p.type('  调用  ')
  p.enter({ isComposing: true })
  p.enter({ keyCode: 229 })
  p.enter({ shiftKey: true })
  p.enter({ repeat: true })
  expect(p.capture.show).not.toHaveBeenCalled()
  p.enter()
  expect(p.capture.show).toHaveBeenCalledWith(
    { text: '调用', context: '', title: '', url: '' },
    false,
  )
  await Promise.resolve()
  expect(p.chrome.scripting.executeScript).not.toHaveBeenCalled()
})

it('explains a selection, then clears all source metadata when the text changes', async () => {
  const p = popup()
  await vi.waitFor(() => expect(p.capture.show).toHaveBeenCalledWith(selection))
  expect(p.field.value).toBe('call')
  expect(p.field.select).toHaveBeenCalled()
  p.type('invoke')
  expect(p.capture.close).toHaveBeenCalled()
  p.collect()
  expect(p.capture.show).toHaveBeenLastCalledWith(
    { text: 'invoke', context: '', title: '', url: '' },
    true,
  )
})

it('never replaces typed text with a late selection', async () => {
  let resolve
  const delayed = new Promise((done) => {
    resolve = done
  })
  const p = popup(selection.url, () => delayed)
  await vi.waitFor(() => expect(p.chrome.tabs.sendMessage).toHaveBeenCalled())
  p.type('write')
  resolve(selection)
  await new Promise((done) => setTimeout(done, 0))
  expect(p.field.value).toBe('write')
  expect(p.capture.show).not.toHaveBeenCalled()
})

it('translates just the selected or typed text from either extension form', async () => {
  for (const name of ['popup.html', 'panel.html'])
    expect(await read(name)).toContain('id="translate"')
  const p = popup()
  await vi.waitFor(() => expect(p.capture.show).toHaveBeenCalledWith(selection))
  p.translate()
  expect(p.capture.translate).toHaveBeenCalledWith(selection.text)
  p.type('  方便明天开会吗？ ')
  p.translate()
  expect(p.capture.translate).toHaveBeenLastCalledWith('方便明天开会吗？')
  expect(p.capture.show).toHaveBeenCalledTimes(1)
})
