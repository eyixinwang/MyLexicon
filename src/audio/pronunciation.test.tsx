import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntryPronunciation } from '../components/EntryPronunciation'
import { emptyEntry, type EntryData } from '../domain/model'
import { pronounceWord } from './pronunciation'

function markup(fields: Partial<EntryData>) {
  return renderToStaticMarkup(
    <EntryPronunciation data={{ ...emptyEntry(), kind: 'word', text: 'tomato', ...fields }} />,
  )
}

describe('word playback controls', () => {
  it('puts each accent button directly after its IPA, avoiding duplicate legacy IPA', () => {
    const html = markup({
      pronunciationUk: '/təˈmɑːtəʊ/',
      pronunciationUs: '/təˈmeɪtoʊ/',
      pronunciation: ' /təˈmeɪtoʊ/ ',
    })
    expect(html).toMatch(/mɑːtəʊ\/<\/span><button[^>]*British English pronunciation of tomato/)
    expect(html).toMatch(/meɪtoʊ\/<\/span><button[^>]*American English pronunciation of tomato/)
    expect(html.match(/<button/g)).toHaveLength(2)
  })

  it('supports a single accent, legacy IPA and words without IPA', () => {
    expect(markup({ pronunciationUk: '/uk/' }).match(/<button/g)).toHaveLength(1)
    expect(markup({ pronunciation: '/old/' })).toContain('/old/</span><button')
    expect(markup({})).toContain('Play English pronunciation of tomato')
    expect(markup({ text: '  ' })).toBe('')
  })

  it.each(['phrase', 'sentence'] as const)('leaves %s entries text-only', (kind) => {
    const html = markup({ kind, pronunciationUk: '/uk/', pronunciationUs: '/us/' })
    expect(html).toContain('/uk/')
    expect(html).not.toContain('<button')
    expect(markup({ kind })).toBe('')
  })
})

class Utterance {
  constructor(public text: string) {}
  onend?: () => void
  onerror?: () => void
}

function browser() {
  vi.useFakeTimers()
  const synth = Object.assign(new EventTarget(), {
    getVoices: vi.fn(() => [
      { lang: 'en-GB', localService: false, default: true },
      { lang: 'en-US', localService: true, default: true },
      { lang: 'en_GB', localService: true, default: false },
    ]),
    speak: vi.fn<(u: Utterance) => void>(),
    cancel: vi.fn(),
  })
  vi.stubGlobal('window', { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance })
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  return synth
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('on-device pronunciation', () => {
  it('reads the word with the selected local accent and ignores stale completion events', () => {
    const synth = browser()
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = pronounceWord(' tomato ', 'en-GB', first)
    const uk = synth.speak.mock.calls[0][0]
    expect(uk).toMatchObject({ text: 'tomato', voice: { lang: 'en_GB', localService: true } })
    pronounceWord('tomato', 'en-US', second)
    const us = synth.speak.mock.calls[1][0]
    expect(us).toMatchObject({ voice: { lang: 'en-US' } })
    stopFirst?.()
    uk.onerror?.()
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    us.onend?.()
    expect(second).toHaveBeenCalledWith(undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits for delayed voices and stops without restarting', () => {
    const synth = browser()
    synth.getVoices.mockReturnValueOnce([])
    const stop = pronounceWord('test', 'en', vi.fn())
    expect(synth.speak).not.toHaveBeenCalled()
    synth.dispatchEvent(new Event('voiceschanged'))
    expect(synth.speak.mock.calls[0][0]).toMatchObject({ lang: 'en-US' })
    stop?.()
    synth.dispatchEvent(new Event('voiceschanged'))
    expect(synth.speak).toHaveBeenCalledTimes(1)
    expect(synth.cancel).toHaveBeenCalledOnce()
  })

  it('never substitutes a remote or differently accented voice', () => {
    const synth = browser()
    synth.getVoices.mockReturnValue(synth.getVoices().slice(0, 2))
    const done = vi.fn()
    pronounceWord('test', 'en-GB', done)
    expect(synth.speak).not.toHaveBeenCalled()
    expect(done).toHaveBeenCalledWith(expect.stringContaining('British English'))
  })

  it('recovers from missing voices, speech errors and unresponsive engines', () => {
    const synth = browser()
    const done = vi.fn()
    synth.getVoices.mockReturnValueOnce([])
    pronounceWord('test', 'en', done)
    vi.runAllTimers()
    synth.dispatchEvent(new Event('voiceschanged'))
    expect(synth.speak).not.toHaveBeenCalled()
    pronounceWord('test', 'en', done)
    synth.speak.mock.calls[0][0].onerror?.()
    pronounceWord('test', 'en', done)
    vi.runAllTimers()
    expect(synth.cancel).toHaveBeenCalledOnce()
    expect(done.mock.calls.flat()).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ])
  })

  it('reports unsupported browsers', () => {
    vi.stubGlobal('window', {})
    const done = vi.fn()
    pronounceWord('test', 'en', done)
    expect(done).toHaveBeenCalledWith(expect.stringContaining('unavailable'))
  })
})
