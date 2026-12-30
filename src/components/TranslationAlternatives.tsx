import { CopyText } from './CopyText'
import type { TranslationAlternative } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'

const mediumLabels = {
  spoken: '口语',
  written: '书面',
  both: '口语 / 书面',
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
              <CopyText text={option.en} label={`Copy English choice ${index + 1}`} />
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
