import tutor from './prompts/tutor.md?raw'
import reading from './prompts/reading.md?raw'
import { LEXICON_SCHEMA } from './entry'
import { promptText } from './prompts'
import { afterEach, expect, it, vi } from 'vitest'
import { lookupAI, loadModels } from './providerClient'
import {
  unsupportedKey,
  isProvider,
  sourceLabel,
  providers,
  type AIProfile,
} from './providerConfig'
import { emptyEntry } from '../domain/model'
import { isEntryData } from '../domain/validation'
afterEach(() => vi.unstubAllGlobals())
it('rejects known incompatible keys before use', () => {
  expect(unsupportedKey('sk-or-v1-example')).toBe(true)
  expect(unsupportedKey(' sk-proj-example')).toBe(true)
  expect(unsupportedKey('AIzaexample')).toBe(true)
  expect(unsupportedKey('sk-example')).toBe(false)
})
it.each(['gemini', 'openai', 'openrouter'] as const)(
  'reads old %s sources but never sends them requests',
  async (provider) => {
    expect(isProvider(provider)).toBe(false)
    expect(Object.keys(providers).sort()).toEqual(['chatgpt', 'deepseek'])
    const source = { provider, model: 'old', query: 'hello', generatedAt: '2026-01-01T00:00:00Z' }
    expect(isEntryData({ ...emptyEntry(), source })).toBe(true)
    expect(sourceLabel(provider)).toBe(
      { gemini: 'Google Gemini', openai: 'OpenAI API', openrouter: 'OpenRouter' }[provider],
    )
    const stale = { provider, key: 'test', model: 'old' } as unknown as AIProfile
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    await expect(loadModels(stale, signal)).rejects.toThrow('Unsupported')
    await expect(lookupAI('hello', stale, signal)).rejects.toThrow('Unsupported')
    expect(fetch).not.toHaveBeenCalled()
  },
)
it('routes discovery and reading queries to DeepSeek', async () => {
  const provider = 'deepseek' as const
  const key = 'test-key'
  const model = 'example-model'
  const profile = { provider, key, model }
  const signal = new AbortController().signal
  const entry = {
    ...emptyEntry(),
    text: 'hello',
    meaningZh: '你好',
    source: { provider: 'gemini' },
  }
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: model }] }))
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(entry) } }],
      }),
    )
  vi.stubGlobal('fetch', fetch)
  expect(await loadModels(profile, signal)).toMatchObject([{ name: model }])
  const saved = await lookupAI('hi', profile, signal, { context: 'hi there' })
  expect(saved).toMatchObject({
    text: 'hi',
    context: 'hi there',
    source: { provider, model, query: 'hi' },
  })
  expect(isEntryData(JSON.parse(JSON.stringify(saved)))).toBe(true)
  const base = 'https://api.deepseek.com'
  const [[list, first], [chat, second]] = fetch.mock.calls
  expect(list).toBe(base + '/models')
  expect(chat).toBe(base + '/chat/completions')
  for (const init of [first, second]) expect(init.headers.Authorization).toBe('Bearer ' + key)
  const { messages } = JSON.parse(second.body)
  expect(messages[0].content).toBe(promptText(tutor, reading))
  expect(JSON.parse(messages[1].content)).toEqual({
    responseSchema: LEXICON_SCHEMA,
    input: { selectedText: 'hi', surroundingText: 'hi there' },
  })
  expect(JSON.parse(second.body)).toMatchObject({ model, response_format: { type: 'json_object' } })
})
it('rejects provider failures without retrying credentials elsewhere', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('secret echoed by vendor', { status: 401 }))
  vi.stubGlobal('fetch', fetch)
  await expect(
    loadModels({ provider: 'deepseek', key: 'test', model: '' }, new AbortController().signal),
  ).rejects.toThrow('DeepSeek request failed (401)')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('distinguishes an empty DeepSeek catalog, a rejected key, and an unreadable response', async () => {
  const profile = { provider: 'deepseek' as const, key: 'test', model: '' }
  const signal = new AbortController().signal
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new TypeError('fetch failed')),
  )
  await expect(loadModels(profile, signal)).resolves.toEqual([])
  await expect(loadModels(profile, signal)).rejects.toThrow('DeepSeek request failed (401)')
  await expect(loadModels(profile, signal)).rejects.toThrow(
    'No readable response from api.deepseek.com',
  )
})
