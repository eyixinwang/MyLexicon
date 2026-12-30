import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../extension/capture.js', import.meta.url), 'utf8')
const uk = { name: 'UK', lang: 'en_GB', voiceURI: 'british', localService: true }
const us = { name: 'US', lang: 'en-US', voiceURI: 'american', localService: true }
const voices = [
  { ...uk, name: 'UK default', voiceURI: 'uk-default', default: true },
  { ...us, name: 'US Enhanced', voiceURI: 'enhanced' },
  { ...us, voiceURI: 'remote', localService: false },
  uk,
  us,
]

// Run the actual shared reader with a tiny shadow DOM and an isolated speech queue.
async function reader() {
  vi.useFakeTimers()
  const nodes = new Map()
  const element = () => ({
    classList: { add() {}, remove() {}, toggle() {} },
    children: [],
    append(child) {
      this.children.push(child)
    },
    setAttribute() {},
    replaceChildren() {
      this.children = []
    },
    attachShadow: () => document,
    remove() {},
  })
  const document = {
    createElement: element,
    addEventListener() {},
    querySelector(id) {
      if (!nodes.has(id)) nodes.set(id, element())
      return nodes.get(id)
    },
  }
  const choices = { 'en-GB': uk.voiceURI, 'en-US': us.voiceURI }
  const refresh = vi.fn(async () => ({ ok: true, result: { ...choices } }))
  const runtime = {
    onMessage: { addListener() {} },
    sendMessage: async ({ request }) => {
      if (request.action === 'voices') return refresh(request)
      return {
        ok: true,
        result: {
          token: 'preview',
          voices: { ...choices },
          data: {
            kind: 'word',
            text: 'schedule',
            pronunciationUk: '/uk/',
            pronunciationUs: '/us/',
          },
        },
      }
    },
  }
  const synth = Object.assign(new EventTarget(), {
    getVoices: vi.fn(() => voices),
    speak: vi.fn(),
    cancel: vi.fn(),
  })
  const context = {
    document,
    chrome: { runtime },
    crypto,
    AbortController,
    setTimeout,
    clearTimeout,
    location: { protocol: 'chrome-extension:' },
    addEventListener() {},
    speechSynthesis: synth,
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text
      }
    },
  }
  context.window = context
  runInNewContext(source, context)
  context.__myLexiconCapture.show({ text: 'schedule', context: '' })
  await vi.advanceTimersByTimeAsync(0)
  const tap = async (index) => {
    nodes.get('.sound').children[index].onclick({ isTrusted: true })
    await vi.advanceTimersByTimeAsync(0)
  }
  return { tap, synth, refresh, choices, close: context.__myLexiconCapture.close }
}
afterEach(() => vi.useRealTimers())

it('plays both selected voices at normal speed and updates an open reader on the next tap', async () => {
  const { tap, synth, refresh, choices } = await reader()
  await tap(0)
  expect(refresh).toHaveBeenCalledWith({ action: 'voices', token: 'preview' })
  expect(synth.speak.mock.calls[0][0]).toMatchObject({ text: 'schedule', lang: 'en-GB', voice: uk })
  await tap(1)
  expect(synth.cancel).toHaveBeenCalledOnce()
  const utterance = synth.speak.mock.calls[1][0]
  expect(utterance.voice).toBe(us)
  expect(utterance).not.toHaveProperty('rate')
  utterance.onend()
  choices['en-US'] = ''
  await tap(1)
  expect(synth.speak.mock.calls[2][0].voice.voiceURI).toBe('enhanced')
  choices['en-GB'] = 'american'
  await tap(0)
  expect(synth.speak.mock.calls[3][0].voice.voiceURI).toBe('uk-default')
  choices['en-US'] = 'remote'
  await tap(1)
  expect(synth.speak.mock.calls[4][0].voice.voiceURI).toBe('enhanced')
})

it('uses the snapshot if disconnected, waits for voices and ignores late replies after close', async () => {
  const { tap, synth, refresh, close } = await reader()
  refresh.mockRejectedValueOnce(Error('tab closed'))
  synth.getVoices.mockReturnValue([])
  await tap(1)
  expect(synth.speak).not.toHaveBeenCalled()
  synth.getVoices.mockReturnValue(voices)
  synth.dispatchEvent(new Event('voiceschanged'))
  expect(synth.speak.mock.calls[0][0].voice).toBe(us)
  synth.speak.mock.calls[0][0].onend()
  refresh.mockImplementation(() => new Promise(() => {}))
  await tap(0)
  await vi.advanceTimersByTimeAsync(350)
  expect(synth.speak.mock.calls[1][0].voice).toBe(uk)
  await tap(1)
  close()
  await vi.advanceTimersByTimeAsync(500)
  expect(synth.speak).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})
