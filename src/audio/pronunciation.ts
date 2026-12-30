export type RegionalAccent = 'en-GB' | 'en-US'
export type Accent = RegionalAccent | 'en'

export const accentNames = {
  'en-GB': 'British English',
  'en-US': 'American English',
  en: 'English',
}

export function localVoices(voices: SpeechSynthesisVoice[], accent: Accent) {
  const requested = accent.toLowerCase()
  return voices.filter((voice) => {
    const lang = voice.lang.replaceAll('_', '-').toLowerCase()
    return voice.localService && (lang === requested || lang.startsWith(requested + '-'))
  })
}

export function automaticVoice(voices: SpeechSynthesisVoice[], accent: Accent) {
  if (accent === 'en-US') {
    const preferred =
      voices.find((voice) => /\b(premium|enhanced|natural|neural)\b/i.test(voice.name)) ??
      voices.find((voice) => /\b(samantha|ava|allison|alex|zira)\b/i.test(voice.name))
    if (preferred) return preferred
  }
  return voices.find((voice) => voice.default) ?? voices[0]
}

const voiceKeys = {
  'en-GB': 'mylexicon-uk-voice',
  'en-US': 'mylexicon-us-voice',
}
const sessionVoices = new Map<RegionalAccent, string>()

export function savedVoice(accent: RegionalAccent) {
  const sessionVoice = sessionVoices.get(accent)
  if (sessionVoice !== undefined) return sessionVoice
  try {
    return window.localStorage.getItem(voiceKeys[accent]) || ''
  } catch {
    return ''
  }
}

export function selectVoice(accent: RegionalAccent, id: string) {
  try {
    window.localStorage.setItem(voiceKeys[accent], id)
    sessionVoices.delete(accent)
  } catch {
    sessionVoices.set(accent, id)
  }
}

// All cards share the browser speech queue. Only its current owner may cancel it.
let stopCurrent: (() => void) | undefined

export function pronounceWord(word: string, accent: Accent, done: (error?: string) => void) {
  stopCurrent?.()
  const synth = window.speechSynthesis
  if (!synth || !window.SpeechSynthesisUtterance) {
    done('Speech playback is unavailable in this browser.')
    return
  }

  const unavailable = `No local ${accentNames[accent]} voice found. Check your device’s speech settings.`
  const failed = 'Could not play this pronunciation. Please try again.'
  let timer: ReturnType<typeof setTimeout>
  let speaking = false

  function finish(error?: string, cancel = false) {
    if (stopCurrent !== stop) return
    stopCurrent = undefined
    clearTimeout(timer)
    synth.removeEventListener('voiceschanged', load)
    if (cancel && speaking) synth.cancel()
    done(error)
  }

  function stop() {
    finish(undefined, true)
  }

  function load() {
    if (stopCurrent !== stop || speaking) return
    try {
      const voices = synth.getVoices()
      if (!voices.length) return // The browser may still be discovering voices.
      const matching = localVoices(voices, accent)
      const selected = accent !== 'en' && savedVoice(accent)
      const voice =
        (selected && matching.find((v) => v.voiceURI === selected)) ||
        automaticVoice(matching, accent)
      // The browser may publish remote voices before the installed ones.
      if (!voice) return

      const utterance = new SpeechSynthesisUtterance(word.trim())
      utterance.voice = voice
      utterance.lang = voice.lang.replaceAll('_', '-')
      utterance.onend = () => finish()
      utterance.onerror = () => finish(failed)
      speaking = true
      clearTimeout(timer)
      timer = setTimeout(() => finish(failed, true), 15000)
      synth.speak(utterance)
    } catch {
      finish(failed)
    }
  }

  stopCurrent = stop
  synth.addEventListener('voiceschanged', load)
  timer = setTimeout(() => finish(unavailable), 2500)
  load()
  return stop
}
