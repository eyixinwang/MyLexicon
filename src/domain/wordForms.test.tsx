import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EntryCard } from '../App'
import { EntryEditor } from '../components/EntryEditor'
import { WordForms } from '../components/WordForms'
import { entrySpec, parseGeneratedEntry } from '../ai/entry'
import { enrichCapture, rawCapture } from '../capture/entries'
import { deriveLibrary, emptyEntry, newEntryOperation, type EntryData } from './model'
import { searchEntries } from './search'
import { isEntryData, parseOperations } from './validation'
import { addMissingWordForms, compactWordForms, wordFormsFor, wordFormKinds } from './wordForms'

const write: EntryData = {
  ...emptyEntry(),
  text: 'write',
  meaningZh: '写',
  partOfSpeech: 'verb',
  wordForms: [
    { kind: 'pastTense', value: 'wrote' },
    { kind: 'pastParticiple', value: 'written' },
    { kind: 'thirdPersonSingular', value: 'writes' },
    { kind: 'presentParticiple', value: 'writing' },
  ],
}
function parse(data: unknown) {
  return parseGeneratedEntry(data, 'write', '2026-12-27T00:00:00Z', 'example', 'deepseek')
}

describe('word forms', () => {
  it('requests the same structured forms in ordinary, translation and reading lookups', () => {
    for (const query of ['write', '写'])
      for (const reading of [true, false]) {
        const { instructions, schema } = entrySpec(query, reading)
        expect(instructions).toContain('pastParticiple')
        expect(schema.required).toContain('wordForms')
        expect(schema.properties.wordForms.items.properties.kind.enum).toEqual(wordFormKinds)
      }
  })
  it('keeps irregular forms in order through capture, backup, lookup and display', () => {
    const data = parse({ ...write, wordForms: [...write.wordForms!].reverse() })
    expect(data.wordForms).toEqual(write.wordForms)
    const captured = enrichCapture(
      rawCapture({ text: 'write', context: 'We write often.', url: '', title: '' }),
      data,
    )
    expect(captured.wordForms).toEqual(write.wordForms)
    const backup = { schemaVersion: 1, operations: [newEntryOperation('word', [], data, 'device')] }
    const { entries } = deriveLibrary(parseOperations(JSON.parse(JSON.stringify(backup))))
    const html = renderToStaticMarkup(<EntryCard entry={entries[0]} />)
    for (const { value } of write.wordForms!) {
      expect(searchEntries(entries, value.toUpperCase()).exact).toEqual(entries)
      expect(html).toContain(value)
    }
    expect(html).toContain('过去分词')
    expect(html).toContain('Past tense')
    const editor = renderToStaticMarkup(
      <EntryEditor initialData={data} onCancel={() => {}} onSave={async () => {}} />,
    )
    expect(editor).toContain('value="written"')
    expect(editor).toContain('Comparative')
  })
  it('keeps shared spellings and shows the base when the headword is inflected', () => {
    const forms = wordFormsFor({
      ...write,
      text: 'called',
      wordForms: [
        { kind: 'base', value: 'call' },
        { kind: 'pastTense', value: 'called' },
        { kind: 'pastParticiple', value: 'called' },
      ],
    })
    expect(compactWordForms(forms)).toBe('原形 call · 过去式 called · 过去分词 called')
    expect(wordFormsFor({ ...write, text: 'call', wordForms: forms })).toHaveLength(2)
  })
  it('supports multiword comparisons, plurals and spelling variants', () => {
    const careful = parse({
      ...write,
      text: 'careful',
      partOfSpeech: 'adjective',
      wordForms: [
        { kind: 'comparative', value: 'more careful' },
        { kind: 'superlative', value: 'most careful' },
      ],
    })
    expect(compactWordForms(wordFormsFor(careful))).toBe(
      '比较级 more careful · 最高级 most careful',
    )
    const index = parse({
      ...write,
      text: 'index',
      partOfSpeech: 'noun',
      wordForms: [{ kind: 'plural', value: 'indexes / indices' }],
    })
    const entries = [{ id: 'x', revision: 'v', updatedAt: '', data: index }]
    expect(searchEntries(entries, 'indices').exact).toEqual(entries)
  })
  it('leaves legacy records, inapplicable words and non-words without a forms panel', () => {
    const legacy = { ...write }
    delete legacy.wordForms
    expect(isEntryData(legacy)).toBe(true)
    for (const data of [
      legacy,
      { ...write, wordForms: [] },
      parse({ ...write, kind: 'sentence' }),
      parse({ ...write, kind: 'phrase' }),
    ]) {
      expect(renderToStaticMarkup(<WordForms data={data} />)).toBe('')
    }
  })
  it('rejects invalid, duplicate or unbounded fields', () => {
    for (const wordForms of [
      null,
      {},
      [null],
      [{ kind: 'constructor', value: 'x' }],
      [{ kind: 'pastTense', value: ' ' }],
      [{ kind: 'pastTense', value: 'a'.repeat(81) }],
      [{ kind: 'pastTense', value: 42 }],
      [write.wordForms![0], write.wordForms![0]],
    ]) {
      expect(() => parse({ ...write, wordForms })).toThrow('invalid')
    }
  })
  it('only adds missing forms to a matching word, preserving personal data', () => {
    const old = {
      ...write,
      wordForms: undefined,
      notes: 'keep',
      practiceEnabled: true,
      meaningZh: '撰写',
    }
    expect(addMissingWordForms(old, write)).toEqual({ ...old, wordForms: write.wordForms })
    for (const data of [write, { ...old, partOfSpeech: 'noun' }, { ...old, text: 'read' }]) {
      expect(addMissingWordForms(data, write)).toBeUndefined()
    }
  })
})
