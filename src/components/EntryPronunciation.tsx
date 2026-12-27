import { useEffect, useRef, useState } from 'react'
import { accentNames, pronounceWord, type Accent } from '../audio/pronunciation'
import type { EntryData } from '../domain/model'

export function SpeakWord({ word, accent }: { word: string; accent: Accent }) {
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState<string>()
  const stop = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])

  function toggle() {
    if (playing) return stop.current?.()
    setError(undefined)
    setPlaying(true)
    stop.current = pronounceWord(word, accent, (message) => {
      setPlaying(false)
      setError(message)
    })
  }

  const label = playing
    ? 'Stop pronunciation'
    : `Play ${accentNames[accent]} pronunciation of ${word}`
  return (
    <>
      <button
        type="button"
        className="pronunciation-button"
        aria-label={label}
        title={label}
        onClick={toggle}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
          {playing ? (
            <rect x="5" y="5" width="14" height="14" rx="2" />
          ) : (
            <>
              <path d="M2 9h4l6-5v16l-6-5H2z" />
              <path
                d="M15.5 8a6 6 0 0 1 0 8M18.5 5a10 10 0 0 1 0 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          )}
        </svg>
      </button>
      {error && <small role="status">{error}</small>}
    </>
  )
}

export function EntryPronunciation({ data }: { data: EntryData }) {
  const word = data.kind === 'word' ? data.text.trim() : ''
  const uk = data.pronunciationUk?.trim()
  const us = data.pronunciationUs?.trim()
  const existing = data.pronunciation?.trim()
  const showExisting = existing && existing !== uk && existing !== us
  if (!uk && !us && !existing && !word) return null
  return (
    <div className="entry-pronunciations" aria-label="Pronunciations">
      {uk && (
        <p>
          <b>British (UK)</b> <span>{uk}</span>
          {word && <SpeakWord key={word} word={word} accent="en-GB" />}
        </p>
      )}
      {us && (
        <p>
          <b>American (US)</b> <span>{us}</span>
          {word && <SpeakWord key={word} word={word} accent="en-US" />}
        </p>
      )}
      {(showExisting || (word && !uk && !us)) && (
        <p className="existing-pronunciation">
          <b>Pronunciation</b> {existing && <span>{existing}</span>}
          {word && <SpeakWord key={word} word={word} accent="en" />}
        </p>
      )}
    </div>
  )
}
