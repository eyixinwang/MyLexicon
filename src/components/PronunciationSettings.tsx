import { useEffect, useId, useState } from 'react'
import {
  accentNames,
  automaticVoice,
  localVoices,
  savedVoice,
  selectVoice,
  type RegionalAccent,
} from '../audio/pronunciation'
import { SpeakWord } from './EntryPronunciation'

function VoiceChoice({
  accent,
  voices,
}: {
  accent: RegionalAccent
  voices: SpeechSynthesisVoice[]
}) {
  const id = useId()
  const [choice, setChoice] = useState(() => savedVoice(accent))
  const matching = localVoices(voices, accent)
  const automatic = automaticVoice(matching, accent)
  const selected = matching.some((voice) => voice.voiceURI === choice) ? choice : ''
  return (
    <div className="field voice-choice">
      <label htmlFor={id}>
        {accentNames[accent]} ({accent === 'en-GB' ? 'UK' : 'US'})
      </label>
      <select
        id={id}
        disabled={!automatic}
        value={selected}
        onChange={(event) => {
          selectVoice(accent, event.target.value)
          setChoice(event.target.value)
        }}
      >
        <option value="">
          {automatic ? 'Automatic · ' + automatic.name : 'No local voice found'}
        </option>
        {matching.map((voice) => (
          <option key={voice.voiceURI} value={voice.voiceURI}>
            {voice.name}
          </option>
        ))}
      </select>
      {automatic ? (
        <SpeakWord key={selected} word="schedule" accent={accent} />
      ) : (
        <small>Check your device’s speech settings for {accentNames[accent]} voices.</small>
      )}
    </div>
  )
}

export function PronunciationSettings() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    const synth = window.speechSynthesis
    if (!synth || !window.SpeechSynthesisUtterance) return
    const refresh = () => setVoices(synth.getVoices())
    synth.addEventListener('voiceschanged', refresh)
    refresh()
    return () => synth.removeEventListener('voiceschanged', refresh)
  }, [])
  return (
    <section className="settings-card">
      <span className="eyebrow">ON THIS DEVICE</span>
      <h2>Pronunciation</h2>
      <p>
        Choose voices for MyLexicon and Capture in this browser. Tap either speaker to hear
        “schedule” at normal speed.
      </p>
      <VoiceChoice accent="en-GB" voices={voices} />
      <VoiceChoice accent="en-US" voices={voices} />
    </section>
  )
}
