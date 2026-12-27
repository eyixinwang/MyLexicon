import { emptyEntry, needsExplanation, type EntryData, type LibraryView } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'
import { isChineseSelection } from '../ai/entry'
import type { CaptureInput } from './protocol'

export function rawCapture(input: CaptureInput): EntryData {
  const { text, context } = input
  return {
    ...emptyEntry(),
    text,
    context,
    medium: undefined,
    kind: /[.!?。！？]$/u.test(text) ? 'sentence' : /\s/u.test(text) ? 'phrase' : 'word',
    collection: 'revisit',
    encounters: 1,
    capture: { ...input, capturedAt: new Date().toISOString() },
  }
}

// Keep the reader's own annotations and original provenance when filling a capture.
export function enrichCapture(original: EntryData, answer: EntryData): EntryData {
  if (!needsExplanation(original) || !answer.meaningZh.trim() || !/[a-z]/i.test(answer.text))
    throw new Error('A complete English expression and Chinese explanation are required.')
  const merged = { ...original }
  for (const key of Object.keys(emptyEntry()) as (keyof EntryData)[]) {
    const value = original[key]
    if (!value || (Array.isArray(value) && !value.length))
      Object.assign(merged, { [key]: answer[key] })
  }
  return {
    ...merged,
    text: isChineseSelection(original.text) ? answer.text : original.text,
    kind: answer.kind,
    context: original.context,
    source: answer.source,
    collection: 'revisit',
    practiceEnabled: false,
  }
}

export function findCapture(library: LibraryView, input: CaptureInput) {
  const word = versionTextKey(input.text)
  const context = versionTextKey(input.context)
  const matches = (value: EntryData) =>
    versionTextKey(
      value.capture && isChineseSelection(value.capture.text) ? value.capture.text : value.text,
    ) === word &&
    versionTextKey(value.context) === context &&
    (!value.capture || value.collection !== 'revisit' || value.capture.url === input.url)
  if (library.conflicts.some((c) => c.versions.some((v) => v.value && matches(v.value))))
    throw new Error('This expression has a sync conflict. Resolve it in MyLexicon Settings first.')
  return library.entries.find((e) => matches(e.data))
}
