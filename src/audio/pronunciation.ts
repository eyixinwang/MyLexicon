export type Accent = 'en-GB' | 'en-US' | 'en'

export const accentNames = {
  'en-GB': 'British English',
  'en-US': 'American English',
  en: 'English',
}

function localVoice(voices: SpeechSynthesisVoice[], accent: Accent) {
  const matching = voices.filter((voice) => {
    const lang = voice.lang.replaceAll('_', '-').toLowerCase()
    const requested = accent.toLowerCase()
    return voice.localService && (lang === requested || lang.startsWith(requested + '-'))
  })
  return matching.find((voice) => voice.default) ?? matching[0]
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
      const voice = localVoice(voices, accent)
      if (!voice) return finish(unavailable)

      const utterance = new SpeechSynthesisUtterance(word.trim())
      utterance.voice = voice
      utterance.lang = voice.lang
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
