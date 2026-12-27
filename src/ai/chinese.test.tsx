import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { EntryCard } from '../App'
import { EntryEditor } from '../components/EntryEditor'
import { emptyEntry, type EntryData, type TranslationAlternative } from '../domain/model'
import { searchEntries } from '../domain/search'
import { isEntryData } from '../domain/validation'
import { generatePlanEntry } from './chatgpt/openai'
import { entrySpec, parseGeneratedEntry } from './entry'
import { lookupAI } from './providerClient'
import chinese from './prompts/chinese.md?raw'

const call: TranslationAlternative = {
  en: 'call',
  domainZh: '软件开发',
  exampleEn: 'call a function',
  contextZh: '讨论代码时最常用的说法。',
  meaningNotesZh: '',
  medium: 'both',
}
const invoke: TranslationAlternative = {
  en: 'invoke',
  domainZh: '技术文档',
  exampleEn: 'invoke a method',
  contextZh: '强调触发方法的执行，语气较正式。',
  meaningNotesZh: '',
  medium: 'both',
}
const word = { ...emptyEntry(), text: 'call', meaningZh: '调用', alternatives: [call, invoke] }
const parse = (data: EntryData) =>
  parseGeneratedEntry(data, '调用', '2026-12-27T00:00:00Z', 'test', 'deepseek')

afterEach(() => vi.unstubAllGlobals())

it('requests ranked choices for Chinese or mixed input in both lookup modes', () => {
  for (const reading of [false, true]) {
    for (const query of ['调用', '调用 API', '我们需要确认一下']) {
      const spec = entrySpec(query, reading)
      expect(spec.instructions).toContain(chinese.trim())
      const item = spec.schema.properties.alternatives.items
      expect(item.required).toEqual(Object.keys(item.properties))
      expect(item.required).toContain('domainZh')
      expect(item.required).toContain('exampleEn')
    }
    expect(entrySpec('call', reading).instructions).not.toContain(chinese.trim())
  }
})

it('keeps distinct DeepSeek choices with the primary first and searchable after saving', async () => {
  const fields = { ...word, alternatives: [invoke, call, { ...invoke, en: ' invoke ' }] }
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(fields) } }],
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const data = await lookupAI(
    '调用',
    { provider: 'deepseek', key: 'test', model: 'test' },
    new AbortController().signal,
  )
  expect(JSON.parse(fetch.mock.calls[0][1].body).messages[0].content).toContain(chinese.trim())
  expect(data.alternatives).toEqual([call, invoke])
  const entries = [{ data, id: 'entry', revision: 'op', updatedAt: data.source!.generatedAt }]
  for (const query of ['调用', 'call', 'invoke'])
    expect(searchEntries(entries, query).exact).toEqual(entries)
  for (const query of ['技术文档', 'invoke a method'])
    expect(searchEntries(entries, query).related).toEqual(entries)
  const html = renderToStaticMarkup(<EntryCard entry={entries[0]} draft />)
  for (const part of ['首选', '技术文档', 'invoke a method', invoke.contextZh, 'Copy'])
    expect(html).toContain(part)
  const editor = renderToStaticMarkup(
    <EntryEditor initialData={data} onSave={async () => {}} onCancel={() => {}} />,
  )
  expect(editor).toContain('invoke a method')
  expect(editor).toContain('技术文档')
})

it('shows ChatGPT sentence choices once each and retains reading context and meaning shifts', async () => {
  const query = '我们需要确认一下。'
  const context = '我们需要确认一下。稍后再答复。'
  const spoken = 'We need to double-check.'
  const written = 'We need to verify the results.'
  const fields = {
    ...emptyEntry(),
    text: spoken,
    meaningZh: query,
    kind: 'sentence',
    spokenVersion: spoken,
    writtenVersion: written,
    alternatives: [
      {
        ...call,
        en: spoken,
        exampleEn: '',
        domainZh: '团队沟通',
        contextZh: '同事间口头交流。',
        medium: 'spoken',
      },
      {
        ...invoke,
        en: written,
        exampleEn: '',
        domainZh: '研究报告',
        contextZh: '正式核查。',
        medium: 'written',
        meaningNotesZh: '明确了核查对象是结果。',
      },
    ],
  }
  const event = {
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(fields) }] },
      ],
    },
  }
  const fetch = vi.fn().mockResolvedValue(new Response('data: ' + JSON.stringify(event) + '\n\n'))
  vi.stubGlobal('fetch', fetch)
  const data = await generatePlanEntry('test', query, 'test', new AbortController().signal, {
    context,
  })
  const body = JSON.parse(fetch.mock.calls[0][1].body)
  expect(body.instructions).toContain(chinese.trim())
  expect(body.instructions).not.toContain(context)
  expect(data).toMatchObject({ text: spoken, context, alternatives: fields.alternatives })
  const html = renderToStaticMarkup(<EntryCard entry={{ data }} />)
  for (const part of [spoken, written, '研究报告', '明确了核查对象是结果。'])
    expect(html.split(part)).toHaveLength(2)
})

it('recovers an omitted lead choice, bounds new fields and reads legacy alternatives', () => {
  const data = parse({ ...word, alternatives: [invoke] })
  expect(data.alternatives?.map((option) => option.en)).toEqual(['call', 'invoke'])
  const legacy = { en: 'call', contextZh: '技术用语', meaningNotesZh: '', medium: 'both' }
  expect(isEntryData({ ...word, alternatives: [legacy] })).toBe(true)
  for (const invalid of [
    { domainZh: 42 },
    { domainZh: 'x'.repeat(101) },
    { exampleEn: [] },
    { exampleEn: 'x'.repeat(501) },
  ]) {
    expect(() =>
      parse({ ...word, alternatives: [{ ...invoke, ...invalid } as TranslationAlternative] }),
    ).toThrow('invalid')
  }
})
