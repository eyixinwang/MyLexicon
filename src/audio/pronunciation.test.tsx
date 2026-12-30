import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntryPronunciation } from '../components/EntryPronunciation'
import { emptyEntry, type EntryData } from '../domain/model'
import { PronunciationSettings } from '../components/PronunciationSettings'
import { pronounceWord, selectVoice } from './pronunciation'

function markup(fields: Partial<EntryData>) {
  return renderToStaticMarkup(
    <EntryPronunciation data={{ ...emptyEntry(), kind: 'word', text: 'tomato', ...fields }} />,
  )
}

describe('word playback controls', () => {
  it('groups both regional voice selectors in Pronunciation settings', () => {
    const html = renderToStaticMarkup(<PronunciationSettings />)
    expect(html).toContain('<h2>Pronunciation</h2>')
    expect(html).toContain('British English (UK)')
    expect(html).toContain('American English (US)')
    expect(html.match(/<select/g)).toHaveLength(2)
  })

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
  it('keeps the previous US preference while choosing and resetting each accent independently', () => {
    const synth = browser()
    const memory = new Map([['mylexicon-us-voice', 'us-choice']])
    Object.assign(window, {
      localStorage: {
        getItem: (key: string) => memory.get(key),
        setItem: (key: string, value: string) => memory.set(key, value),
      },
    })
    const uk = { lang: 'en_GB', localService: true, default: true, voiceURI: 'uk-default' }
    const us = { ...uk, lang: 'en-US', voiceURI: 'us-default' }
    const voices = [
      uk,
      us,
      { ...uk, default: false, voiceURI: 'uk-choice' },
      { ...us, default: false, voiceURI: 'us-choice' },
    ]
    synth.getVoices.mockReturnValue(voices)
    function expectPair(expectedUK: string, expectedUS: string) {
      for (const [accent, voiceURI] of [
        ['en-GB', expectedUK],
        ['en-US', expectedUS],
      ] as const) {
        pronounceWord('schedule', accent, vi.fn())
        const utterance = synth.speak.mock.calls.at(-1)![0]
        expect(utterance).toMatchObject({ lang: accent, voice: { voiceURI } })
        expect(utterance).not.toHaveProperty('rate')
        utterance.onend?.()
      }
    }
    expectPair('uk-default', 'us-choice')
    selectVoice('en-GB', 'uk-choice')
    expectPair('uk-choice', 'us-choice')
    synth.getVoices.mockReturnValueOnce([uk, us])
    expectPair('uk-default', 'us-choice')
    selectVoice('en-US', '')
    expectPair('uk-choice', 'us-default')
    selectVoice('en-GB', 'us-choice')
    expectPair('uk-default', 'us-default')
    selectVoice('en-GB', '')
    expectPair('uk-default', 'us-default')
  })

  it('reads the word with the selected local accent and ignores stale completion events', () => {
    const synth = browser()
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = pronounceWord(' tomato ', 'en-GB', first)
    const uk = synth.speak.mock.calls[0][0]
    expect(uk).toMatchObject({ text: 'tomato', voice: { lang: 'en_GB', localService: true } })
    expect(uk).not.toHaveProperty('rate')
    pronounceWord('tomato', 'en-US', second)
    const us = synth.speak.mock.calls[1][0]
    expect(us).toMatchObject({ voice: { lang: 'en-US' } })
    expect(us).not.toHaveProperty('rate')
    expect(us).not.toHaveProperty('pitch')
    expect(us).not.toHaveProperty('volume')
    stopFirst?.()
    uk.onerror?.()
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    us.onend?.()
    expect(second).toHaveBeenCalledWith(undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('prefers a local enhanced US voice, honors a saved choice and recovers if it disappears', () => {
    const synth = browser()
    const memory = new Map()
    Object.assign(window, {
      localStorage: {
        getItem: (key: string) => memory.get(key),
        setItem: (key: string, value: string) => memory.set(key, value),
      },
    })
    const basic = { lang: 'en-US', localService: true, default: true, name: 'Basic', voiceURI: 'a' }
    const enhanced = {
      ...basic,
      lang: 'en_US',
      default: false,
      name: 'Ava (Enhanced)',
      voiceURI: 'b',
    }
    const remote = { ...enhanced, localService: false, voiceURI: 'c' }
    synth.getVoices.mockReturnValue([remote, basic, enhanced])
    const play = () => {
      pronounceWord('schedule', 'en-US', vi.fn())
      const utterance = synth.speak.mock.calls.at(-1)![0]
      utterance.onend?.()
      return utterance
    }
    expect(play()).toMatchObject({ lang: 'en-US', voice: enhanced })
    selectVoice('en-US', 'a')
    expect(play()).toMatchObject({ voice: basic })
    synth.getVoices.mockReturnValue([remote, enhanced])
    expect(play()).toMatchObject({ voice: enhanced })
    selectVoice('en-US', 'c')
    expect(play()).toMatchObject({ voice: enhanced })
  })

  it('waits for an installed voice when the first list has only remote US voices', () => {
    const synth = browser()
    synth.getVoices.mockReturnValueOnce([{ lang: 'en-US', localService: false, default: true }])
    pronounceWord('schedule', 'en-US', vi.fn())
    expect(synth.speak).not.toHaveBeenCalled()
    synth.dispatchEvent(new Event('voiceschanged'))
    expect(synth.speak.mock.calls[0][0]).toMatchObject({ voice: { localService: true } })
    synth.speak.mock.calls[0][0].onend?.()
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
    vi.runAllTimers()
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
