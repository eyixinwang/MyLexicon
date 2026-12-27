import { useEffect, useState } from 'react'
import type { TranslationAlternative } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'

const mediumLabels = {
  spoken: '口语',
  written: '书面',
  both: '口语 / 书面',
}

function CopyChoice({ text, position }: { text: string; position: number }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 2500)
    return () => clearTimeout(timer)
  }, [status])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Copied')
    } catch {
      setStatus('Select and copy manually')
    }
  }

  return (
    <button
      type="button"
      className="text-button"
      onClick={copy}
      aria-label={status || `Copy English choice ${position}`}
      aria-live="polite"
    >
      {status || 'Copy'}
    </button>
  )
}

export function TranslationAlternatives({
  alternatives,
  canonical,
}: {
  alternatives?: TranslationAlternative[]
  canonical: string
}) {
  if (!alternatives?.length) return null
  const primary = versionTextKey(canonical)
  return (
    <section className="translation-alternatives" aria-label="English choices">
      <h4>
        English choices · <span lang="zh">语境对照</span>
      </h4>
      <ol>
        {alternatives.map((option, index) => (
          <li key={index + option.en}>
            <div className="alternative-heading">
              <div lang="zh">
                {alternatives.length > 1 && versionTextKey(option.en) === primary && <b>首选</b>}
                {option.domainZh && <strong>{option.domainZh}</strong>}
                <span>{mediumLabels[option.medium]}</span>
              </div>
              <CopyChoice text={option.en} position={index + 1} />
            </div>
            <strong className="alternative-english" lang="en">
              {option.en}
            </strong>
            {option.exampleEn && (
              <p className="alternative-example" lang="en">
                {option.exampleEn}
              </p>
            )}
            {option.contextZh && <p lang="zh">{option.contextZh}</p>}
            {option.meaningNotesZh && (
              <p className="alternative-nuance" lang="zh">
                <b>含义差别：</b>
                {option.meaningNotesZh}
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
