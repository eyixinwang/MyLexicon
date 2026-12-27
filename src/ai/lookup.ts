import {
  deriveLibrary,
  needsExplanation,
  type EntryData,
  type EntryView,
  type LibraryView,
  type Operation,
} from '../domain/model'
import { searchEntries } from '../domain/search'
import { isChineseSelection, validateQuery } from './entry'

// Only an explicit comparison may bypass an exact saved translation.
export type LookupMode = 'saved-first' | 'exact' | 'compare'

type LookupResult =
  { source: 'saved' | 'related'; entries: EntryView[] } | { source: 'generated'; data: EntryData }

export async function resolveQuery(
  query: string,
  snapshot: LibraryView | Operation[],
  generate: (query: string) => Promise<EntryData>,
  mode: LookupMode = 'saved-first',
): Promise<LookupResult> {
  const text = validateQuery(query)
  const library = Array.isArray(snapshot) ? deriveLibrary(snapshot) : snapshot
  const matches = searchEntries(
    library.entries.filter((e) => !needsExplanation(e.data)),
    text,
    mode === 'saved-first' ? 'lookup' : 'exact',
  )
  if (matches.exact.length && !(mode === 'compare' && isChineseSelection(text)))
    return { source: 'saved', entries: matches.exact }
  const conflictMatches = library.conflicts.some((conflict) =>
    conflict.versions.some(
      (version) =>
        version.value &&
        searchEntries(
          [
            {
              id: version.entryId,
              revision: version.id,
              updatedAt: version.at,
              data: version.value,
            },
          ],
          text,
          'exact',
        ).exact.length > 0,
    ),
  )
  if (conflictMatches)
    throw new Error(
      'Saved versions of this expression have a conflict. Resolve it in Settings first.',
    )
  if (matches.related.length) return { source: 'related', entries: matches.related }
  return { source: 'generated', data: await generate(text) }
}
