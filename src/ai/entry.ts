import { providers, type Provider } from './providerConfig'
import { emptyEntry, type EntryData } from '../domain/model'
import { isEntryData } from '../domain/validation'
import { normalizeSentenceVersions } from '../domain/sentenceVersions'
import { fieldDescription } from './prompts'

export const QUERY_LIMIT = 5000

const stringField = (name: string) => ({ type: 'string', description: fieldDescription(name) })
const properties = {
  text: stringField('text'),
  kind: { type: 'string', enum: ['word', 'phrase', 'sentence'] },
  meaningZh: stringField('meaningZh'),
  definitionEn: stringField('definitionEn'),
  partOfSpeech: stringField('partOfSpeech'),
  pronunciation: stringField('pronunciation'),
  pronunciationUk: stringField('pronunciationUk'),
  pronunciationUs: stringField('pronunciationUs'),
  medium: { type: 'string', enum: ['spoken', 'written', 'both'] },
  domain: stringField('domain'),
  register: stringField('register'),
  toneNotes: stringField('toneNotes'),
  usage: stringField('usage'),
  context: stringField('context'),
  examples: {
    type: 'array',
    maxItems: 3,
    items: {
      type: 'object',
      properties: {
        en: stringField('examples.en'),
        zh: stringField('examples.zh'),
      },
      required: ['en', 'zh'],
      additionalProperties: false,
    },
  },
  spokenVersion: stringField('spokenVersion'),
  writtenVersion: stringField('writtenVersion'),
  sharedVersion: stringField('sharedVersion'),
  alternatives: {
    type: 'array',
    maxItems: 6,
    description: fieldDescription('alternatives'),
    items: {
      type: 'object',
      properties: {
        en: stringField('alternatives.en'),
        contextZh: stringField('alternatives.contextZh'),
        medium: { type: 'string', enum: ['spoken', 'written', 'both'] },
        meaningNotesZh: stringField('alternatives.meaningNotesZh'),
      },
      required: ['en', 'contextZh', 'medium', 'meaningNotesZh'],
      additionalProperties: false,
    },
  },
  tags: { type: 'array', maxItems: 8, items: { type: 'string' } },
  notes: stringField('notes'),
}

export const LEXICON_SCHEMA = {
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
}

export function validateQuery(query: string): string {
  const text = query.trim()
  if (!text) throw new Error('Enter a word, phrase, or sentence first.')
  if (text.length > QUERY_LIMIT)
    throw new Error(`Keep your query within ${QUERY_LIMIT} characters.`)
  return text
}

export interface ReadingContext {
  context: string
}

export function lookupInput(query: string, reading?: ReadingContext) {
  const context = reading?.context.trim() ?? ''
  if (context.length > QUERY_LIMIT) throw new Error('Keep reading context within 5000 characters.')
  const text = validateQuery(query)
  return reading ? JSON.stringify({ selectedText: text, surroundingText: context }) : text
}

export function parseGeneratedEntry(
  value: unknown,
  query: string,
  generatedAt: string,
  model: string,
  provider: Provider,
): EntryData {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${providers[provider].label} returned an invalid entry. Nothing was saved.`)
  const raw = value as Record<string, unknown>
  if (Object.keys(properties).some((key) => !(key in raw)))
    throw new Error(`${providers[provider].label} returned an incomplete entry. Nothing was saved.`)
  // Copy only schema fields; generated JSON cannot set review state or provenance.
  const fields = Object.fromEntries(Object.keys(properties).map((key) => [key, raw[key]]))
  const candidate: unknown = {
    ...emptyEntry(),
    ...fields,
    practiceEnabled: false,
    source: {
      provider,
      model,
      query: validateQuery(query),
      generatedAt,
    },
  }
  if (
    !isEntryData(candidate) ||
    !candidate.text.trim() ||
    !/[a-z]/i.test(candidate.text) ||
    !candidate.meaningZh.trim() ||
    (candidate.examples?.length ?? 0) > 3 ||
    (candidate.alternatives?.length ?? 0) > 6 ||
    candidate.alternatives?.some(
      (alternative) => !/[a-z]/i.test(alternative.en) || !alternative.contextZh.trim(),
    ) ||
    candidate.tags.length > 8
  )
    throw new Error(`${providers[provider].label} returned an invalid entry. Nothing was saved.`)
  return normalizeSentenceVersions({ ...candidate, text: candidate.text.trim() })
}
