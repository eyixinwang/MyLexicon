import type { EntryData } from './model'

export const wordFormLabels = {
  base: ['Base form', '原形'],
  pastTense: ['Past tense', '过去式'],
  pastParticiple: ['Past participle', '过去分词'],
  thirdPersonSingular: ['Third-person singular', '三单'],
  presentParticiple: ['Present participle', '现在分词'],
  plural: ['Plural', '复数'],
  comparative: ['Comparative', '比较级'],
  superlative: ['Superlative', '最高级'],
} as const

export type WordFormKind = keyof typeof wordFormLabels
export interface WordForm {
  kind: WordFormKind
  value: string
}
export const wordFormKinds = Object.keys(wordFormLabels) as WordFormKind[]
export const wordFormLimit = 80

// Keep identical spellings in different roles (e.g. put, put, put).
export function wordFormsFor(data: Pick<EntryData, 'kind' | 'wordForms' | 'text'>): WordForm[] {
  if (data.kind !== 'word' || !data.wordForms?.length) return []
  const forms = new Map(data.wordForms.map(({ kind, value }) => [kind, value.trim()]))
  return wordFormKinds.flatMap((kind) => {
    const value = forms.get(kind)
    if (!value || (kind === 'base' && value === data.text.trim())) return []
    return [{ kind, value }]
  })
}

export function compactWordForms(forms: WordForm[]) {
  return forms.map(({ kind, value }) => wordFormLabels[kind][1] + ' ' + value).join(' · ')
}

// Only fill a blank set. A different sense of the same spelling may inflect differently.
export function addMissingWordForms(saved: EntryData, draft: EntryData): EntryData | undefined {
  if (
    saved.kind !== 'word' ||
    saved.text.trim() !== draft.text.trim() ||
    wordFormsFor(saved).length ||
    (saved.partOfSpeech?.trim() &&
      saved.partOfSpeech.trim().toLowerCase() !== draft.partOfSpeech?.trim().toLowerCase())
  )
    return
  const wordForms = wordFormsFor(draft)
  if (wordForms.length) return { ...saved, wordForms }
}
