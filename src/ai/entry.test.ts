import { describe, expect, it } from 'vitest'
import { emptyEntry } from '../domain/model'
import { parseOperations } from '../domain/validation'
import { lookupInput, parseGeneratedEntry } from './entry'

const parse = (value: unknown, query: string) =>
  parseGeneratedEntry(value, query, new Date().toISOString(), 'test-model', 'deepseek')

const answer = () => ({
  text: 'get around to',
  kind: 'phrase',
  meaningZh: '抽出时间做某事',
  definitionEn: 'Finally find time to do something.',
  partOfSpeech: 'phrasal verb',
  wordForms: [],
  pronunciation: '',
  pronunciationUk: '',
  pronunciationUs: '',
  medium: 'both',
  domain: 'everyday conversation',
  register: 'neutral',
  toneNotes: 'Often suggests a delay.',
  usage: 'get around to + noun or -ing',
  context: '',
  examples: [{ en: 'I finally got around to replying.', zh: '我终于抽出时间回复了。' }],
  spokenVersion: '',
  writtenVersion: '',
  sharedVersion: '',
  alternatives: [],
  tags: ['conversation'],
  notes: '',
})

describe('Shared lookup format', () => {
  it('keeps reading context separate and rejects oversized input', () => {
    const context = 'I finally got around to replying.'
    expect(JSON.parse(lookupInput('got around to', { context }))).toEqual({
      selectedText: 'got around to',
      surroundingText: context,
    })
    expect(() => lookupInput('x'.repeat(5001))).toThrow('5000')
    expect(() => lookupInput('hello', { context: 'x'.repeat(5001) })).toThrow('context')
  })
  it('rejects incomplete, malformed, and oversized answers before they can be saved', () => {
    const { examples: _examples, ...incomplete } = answer()
    expect(() => parse(incomplete, 'query')).toThrow('incomplete')
    expect(() => parse({ ...answer(), medium: 'sometimes' }, 'query')).toThrow('invalid')
    expect(() => parse({ ...answer(), examples: [{ en: 'Example', zh: 123 }] }, 'query')).toThrow(
      'invalid',
    )
    expect(() => parse({ ...answer(), text: 'x'.repeat(5001) }, 'query')).toThrow('invalid')
    expect(() => parse({ ...answer(), text: '只有中文' }, 'query')).toThrow('invalid')
  })

  it('consolidates identical generated sentence versions without rewriting the sentence', () => {
    const shared = parse(
      {
        ...answer(),
        kind: 'sentence',
        text: "I'm ready.",
        spokenVersion: "I'm ready.",
        writtenVersion: 'I’m ready.',
      },
      '我准备好了',
    )
    expect(shared).toMatchObject({
      text: "I'm ready.",
      sharedVersion: "I'm ready.",
      spokenVersion: '',
      writtenVersion: '',
      medium: 'both',
    })
    const distinct = parse(
      {
        ...answer(),
        kind: 'sentence',
        text: "I'm ready.",
        spokenVersion: "I'm ready.",
        writtenVersion: 'I am prepared.',
      },
      'query',
    )
    expect(distinct.writtenVersion).toBe('I am prepared.')
    expect(distinct.sharedVersion).toBe('')
    expect(() => parse({ ...answer(), sharedVersion: 42 }, 'query')).toThrow('invalid')
  })

  it('preserves separate British and American IPA through generation and backup validation', () => {
    const value = parse(
      {
        ...answer(),
        text: 'word',
        kind: 'word',
        partOfSpeech: 'noun',
        pronunciationUk: '/wɜːd/',
        pronunciationUs: '/wɝːd/',
      },
      'word',
    )
    const legacy = { ...emptyEntry(), text: 'legacy', pronunciation: '/existing IPA/' }
    delete legacy.pronunciationUk
    delete legacy.pronunciationUs
    const operations = [value, legacy].map((data, index) => ({
      schemaVersion: 1,
      type: 'entry',
      id: `ipa-op${index}`,
      entryId: `ipa-entry${index}`,
      deviceId: 'test',
      at: '2026-10-04T00:00:00Z',
      parents: [],
      value: data,
    }))
    const restored = parseOperations(JSON.parse(JSON.stringify({ schemaVersion: 1, operations })))
    expect(restored[0]).toMatchObject({
      value: {
        pronunciationUk: '/wɜːd/',
        pronunciationUs: '/wɝːd/',
      },
    })
    expect(restored[1]).toMatchObject({ value: { pronunciation: '/existing IPA/' } })
    expect('value' in restored[1] && restored[1].value?.pronunciationUk).toBeUndefined()
    expect('value' in restored[1] && restored[1].value?.pronunciationUs).toBeUndefined()
    const same = parse(
      { ...answer(), pronunciationUk: '/same/', pronunciationUs: '/same/' },
      'query',
    )
    expect(same.pronunciationUk).toBe(same.pronunciationUs)
  })

  it('rejects incomplete or invalid dialect pronunciation fields without saving', () => {
    for (const key of ['pronunciationUk', 'pronunciationUs'] as const) {
      const incomplete = { ...answer() } as Record<string, unknown>
      delete incomplete[key]
      expect(() => parse(incomplete, 'query')).toThrow('incomplete')
      expect(() => parse({ ...answer(), [key]: 42 }, 'query')).toThrow('invalid')
      expect(() => parse({ ...answer(), [key]: 'x'.repeat(501) }, 'query')).toThrow('invalid')
    }
  })

  it('rejects malformed contextual options and enforces the six-option response limit', () => {
    const alternative = {
      en: "I've encountered a new issue.",
      contextZh: '稍正式，适合工作或技术场合。',
      medium: 'both',
      meaningNotesZh: '',
    }
    for (const invalid of [
      { ...alternative, en: ' ' },
      { ...alternative, en: '只有中文' },
      { ...alternative, contextZh: '' },
      { ...alternative, contextZh: 'x'.repeat(1001) },
      { ...alternative, medium: 'formal' },
      { ...alternative, meaningNotesZh: 42 },
    ]) {
      expect(() => parse({ ...answer(), alternatives: [invalid] }, 'query')).toThrow('invalid')
    }
    expect(() => parse({ ...answer(), alternatives: Array(7).fill(alternative) }, 'query')).toThrow(
      'invalid',
    )
    const { alternatives: _alternatives, ...incomplete } = answer()
    expect(() => parse(incomplete, 'query')).toThrow('incomplete')
  })

  it('preserves translation alternatives and provenance through backup validation, and accepts old entries', () => {
    const value = parse(
      {
        ...answer(),
        kind: 'sentence',
        text: 'Could I have a little more time?',
        spokenVersion: 'Could I have a little more time?',
        writtenVersion: 'Would it be possible to extend the deadline?',
        alternatives: [
          {
            en: 'Could I have a little more time?',
            contextZh: '礼貌、自然，适合当面请求。',
            medium: 'both',
            meaningNotesZh: '',
          },
          {
            en: 'Would it be possible to extend the deadline?',
            contextZh: '较正式，适合工作邮件。',
            medium: 'written',
            meaningNotesZh: '明确提出延长截止日期，原句只说需要更多时间。',
          },
        ],
      },
      '我想礼貌地说我需要更多时间',
    )
    const legacy = { ...emptyEntry(), text: 'legacy' }
    for (const key of [
      'partOfSpeech',
      'pronunciation',
      'pronunciationUk',
      'pronunciationUs',
      'medium',
      'domain',
      'examples',
      'spokenVersion',
      'writtenVersion',
      'sharedVersion',
      'alternatives',
    ] as const)
      delete legacy[key]
    const operations = [value, legacy].map((data, index) => ({
      schemaVersion: 1,
      type: 'entry',
      id: `op${index}`,
      entryId: `entry${index}`,
      deviceId: 'test',
      at: '2026-10-03T00:00:00Z',
      parents: [],
      value: data,
    }))
    const restored = parseOperations(JSON.parse(JSON.stringify({ schemaVersion: 1, operations })))
    expect(restored).toHaveLength(2)
    expect(restored[0]).toMatchObject({
      value: {
        spokenVersion: value.spokenVersion,
        writtenVersion: value.writtenVersion,
        alternatives: value.alternatives,
        source: { query: '我想礼貌地说我需要更多时间' },
      },
    })
    expect(restored[1]).toMatchObject({ value: { text: 'legacy' } })
    expect('value' in restored[1] && restored[1].value?.alternatives).toBeUndefined()
    expect(() =>
      parseOperations({
        schemaVersion: 1,
        operations: [
          {
            ...operations[0],
            value: { ...value, source: { ...value.source, generatedAt: 'bad date' } },
          },
        ],
      }),
    ).toThrow()
  })
})
