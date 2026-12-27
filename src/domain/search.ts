import type { EntryData, EntryView, UsageMedium } from './model'

export type UsageFilter = UsageMedium | 'all' | 'unclassified'

export function filterLibraryEntries(
  entries: EntryView[],
  query: string,
  medium: UsageFilter,
): EntryView[] {
  const matches = query.trim() ? searchEntries(entries, query) : undefined
  const searched = matches ? [...matches.exact, ...matches.related] : entries
  return searched.filter(({ data }) => {
    if (medium === 'all') return true
    if (medium === 'unclassified') return data.medium === undefined
    if (medium === 'both') return data.medium === 'both'
    return data.medium === medium || data.medium === 'both'
  })
}

export function normalizeQuery(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?。！？]+$/u, '')
    .trim()
}

const exactFields = (data: EntryData) => [
  data.text,
  data.meaningZh,
  data.spokenVersion ?? '',
  data.writtenVersion ?? '',
  data.sharedVersion ?? '',
  data.source?.query ?? '',
  ...(data.alternatives ?? []).map((alternative) => alternative.en),
]

// Each saved revision has immutable data. A new revision gets a fresh key,
// and obsolete records can be collected when their library is released.
type SearchFields = { exact: string[]; extra?: string[] }
const fields = new WeakMap<EntryData, SearchFields>()

function indexed(data: EntryData) {
  let row = fields.get(data)
  if (!row) {
    row = { exact: exactFields(data).filter(Boolean).map(normalizeQuery) }
    fields.set(data, row)
  }
  return row
}

function relatedMatch(data: EntryData, term: string) {
  const row = indexed(data)
  if (row.exact.some((part) => part.includes(term))) return true
  row.extra ??= [
    data.definitionEn,
    data.capture?.text ?? '',
    data.capture?.title ?? '',
    data.capture?.url ?? '',
    data.context,
    data.usage,
    data.register,
    data.toneNotes,
    data.notes,
    data.partOfSpeech ?? '',
    data.domain ?? '',
    ...data.tags,
    ...(data.examples ?? []).flatMap((example) => [example.en, example.zh]),
    ...(data.alternatives ?? []).flatMap((alternative) => [
      alternative.domainZh ?? '',
      alternative.exampleEn ?? '',
      alternative.contextZh,
      alternative.meaningNotesZh,
    ]),
  ]
    .filter(Boolean)
    .map(normalizeQuery)
  return row.extra.some((part) => part.includes(term))
}

export function searchEntries(
  entries: EntryView[],
  query: string,
  mode: 'all' | 'lookup' | 'exact' = 'all',
) {
  const term = normalizeQuery(query)
  if (!term) return { exact: [] as EntryView[], related: [] as EntryView[] }
  const exact = entries.filter((entry) => indexed(entry.data).exact.includes(term))
  if (mode === 'exact' || (mode === 'lookup' && exact.length)) return { exact, related: [] }
  const ids = new Set(exact.map((entry) => entry.id))
  const related = entries.filter((entry) => !ids.has(entry.id) && relatedMatch(entry.data, term))
  return { exact, related }
}
