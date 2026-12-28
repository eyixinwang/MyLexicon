import {
  deriveLibrary,
  needsExplanation,
  type EntryData,
  type EntryView,
  type LibraryView,
  type Operation,
} from '../domain/model'
import { searchEntries } from '../domain/search'
import { validateQuery } from './entry'

// Only an explicit comparison may bypass an exact saved match.
export type LookupMode = 'saved-first' | 'exact' | 'compare'

type LookupResult =
  | { source: 'saved' | 'related'; exact: EntryView[]; related: EntryView[] }
  | { source: 'generated'; data: EntryData }

export async function resolveQuery(
  query: string,
  snapshot: LibraryView | Operation[],
  generate: (query: string) => Promise<EntryData>,
  mode: LookupMode = 'saved-first',
): Promise<LookupResult> {
  const text = validateQuery(query)
  const library = Array.isArray(snapshot) ? deriveLibrary(snapshot) : snapshot
  const matches =
    mode === 'compare'
      ? undefined
      : searchEntries(
          library.entries.filter((e) => !needsExplanation(e.data)),
          text,
          mode === 'saved-first' ? 'lookup' : 'exact',
        )
  if (matches?.exact.length) return { source: 'saved', ...matches }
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
  if (matches?.related.length) return { source: 'related', ...matches }
  return { source: 'generated', data: await generate(text) }
}
