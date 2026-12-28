import type { EntryData } from '../domain/model'
import { wordFormLabels, wordFormsFor } from '../domain/wordForms'

export function WordForms({ data }: { data: EntryData }) {
  const forms = wordFormsFor(data)
  if (!forms.length) return null
  return (
    <dl className="word-forms" aria-label="Word forms">
      {forms.map(({ kind, value }) => (
        <div key={kind}>
          <dt>
            {wordFormLabels[kind][0]} · <span lang="zh">{wordFormLabels[kind][1]}</span>
          </dt>
          <dd lang="en">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
