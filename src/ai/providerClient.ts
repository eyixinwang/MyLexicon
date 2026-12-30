import {
  entrySpec,
  validateQuery,
  readingEntry,
  lookupInput,
  parseGeneratedEntry,
  type ReadingContext,
} from './entry'
import { providers, unsupportedKey, type AIProfile } from './providerConfig'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { completeTranslation, translationInstructions, translationReader } from './translate'
import {
  chatGPTTranslate,
  chatGPTLookup,
  chatGPTModels,
  chatGPTSession,
  connectMessage,
} from './chatgpt/client'
import type { LookupPreview } from './chatgpt/preview'

export const canConnect = (profile: AIProfile) =>
  profile.provider === 'chatgpt' ? !!chatGPTSession() : !!profile.key
export const connectionHint = (profile: AIProfile) =>
  profile.provider === 'chatgpt'
    ? connectMessage()
    : 'Add your provider API key in MyLexicon Settings first.'
interface ModelOption {
  name: string
  description: string
  selectable: boolean
}

async function deepSeekRequest(key: string, path: string, signal: AbortSignal, body?: object) {
  if (!key.trim()) throw new Error('Save an API key in Settings first.')
  if (unsupportedKey(key)) throw new Error('Use a DeepSeek API key.')
  const { label, host } = providers.deepseek
  let response: Response
  try {
    response = await fetch('https://' + host + path, {
      method: body ? 'POST' : 'GET',
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  } catch {
    throw new Error(
      signal.aborted
        ? 'Request cancelled or timed out.'
        : 'No readable response from ' +
            host +
            '. Check whether your network or browser blocks this host, then retry.',
    )
  }
  if (!response.ok) {
    const action =
      response.status === 401
        ? 'Enter an active key issued by ' + label + '.'
        : response.status === 403
          ? 'Check the permissions for this provider account.'
          : response.status === 402
            ? 'Check the available balance in your provider account.'
            : response.status === 429
              ? 'Rate or quota limit reached. Check your quota or try again later.'
              : body
                ? 'Check that the selected model supports structured chat responses.'
                : 'Try refreshing the list.'
    throw new Error(label + ' request failed (' + response.status + '). ' + action)
  }
  return response
}

export async function loadModels(profile: AIProfile, signal: AbortSignal): Promise<ModelOption[]> {
  if (profile.provider === 'chatgpt') return chatGPTModels(signal)
  if (profile.provider !== 'deepseek') throw new Error('Unsupported AI provider.')
  const payload = await (await deepSeekRequest(profile.key, '/models', signal)).json()
  if (!Array.isArray(payload?.data)) throw new Error('The provider returned an invalid model list.')
  return payload.data
    .flatMap((m: { id?: string; description?: string }) =>
      typeof m?.id === 'string' && m.id.trim() && m.id.length <= 256
        ? [
            {
              name: m.id,
              description: typeof m.description === 'string' ? m.description : '',
              selectable: true,
            },
          ]
        : [],
    )
    .sort((a: ModelOption, b: ModelOption) => a.name.localeCompare(b.name))
}

export async function lookupAI(
  query: string,
  profile: AIProfile,
  signal: AbortSignal,
  reading?: ReadingContext,
  onPreview?: (preview: LookupPreview) => void,
) {
  const { provider, key, model } = profile
  if (provider === 'chatgpt') return chatGPTLookup(query, model, signal, reading, onPreview)
  if (provider !== 'deepseek') throw new Error('Unsupported AI provider.')
  if (!model) throw new Error('Choose an AI model in Settings first.')
  const input = lookupInput(query, reading)
  const spec = entrySpec(query, !!reading)
  // JSON-object mode carries the same schema as data alongside the input.
  const content = JSON.stringify({
    responseSchema: spec.schema,
    input: reading ? JSON.parse(input) : input,
  })
  const response = await deepSeekRequest(key, '/chat/completions', signal, {
    model,
    messages: [
      { role: 'system', content: spec.instructions },
      { role: 'user', content },
    ],
    response_format: { type: 'json_object' },
  })
  const payload = await response.json()
  const answer = payload?.choices?.[0]
  if (
    answer?.finish_reason !== 'stop' ||
    answer.message?.refusal ||
    typeof answer.message?.content !== 'string'
  )
    throw new Error('The provider did not return a complete entry. Nothing was saved.')
  let fields: unknown
  try {
    fields = JSON.parse(answer.message.content)
  } catch {
    throw new Error('The provider returned invalid JSON. Nothing was saved.')
  }
  const entry = parseGeneratedEntry(fields, query, new Date().toISOString(), model, provider)
  return readingEntry(entry, query, reading)
}

// Translate sends just the passage and a short instruction, with no dictionary schema.
export async function translateAI(
  query: string,
  profile: AIProfile,
  signal: AbortSignal,
  show: (text: string) => void,
) {
  const text = validateQuery(query)
  const { provider, model, key } = profile
  signal.throwIfAborted()
  if (!model) throw new Error('Choose an AI model in Settings first.')
  if (provider === 'chatgpt') return chatGPTTranslate(text, model, signal, show)
  if (provider !== 'deepseek') throw new Error('Unsupported AI provider.')
  const stream = typeof TextDecoderStream !== 'undefined'
  const response = await deepSeekRequest(key, '/chat/completions', signal, {
    model,
    stream,
    thinking: { type: 'disabled' },
    messages: [
      { role: 'system', content: translationInstructions(text) },
      { role: 'user', content: text },
    ],
  })
  const incomplete = new Error('DeepSeek did not finish the translation. Please try again.')
  if (!stream || response.headers.get('content-type')?.includes('application/json')) {
    const answer = (await response.json())?.choices?.[0]
    if (answer?.finish_reason !== 'stop' || answer.message?.refusal) throw incomplete
    return completeTranslation(answer.message?.content)
  }
  if (!response.body) throw incomplete
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 2000000 }))
    .getReader()
  const output = translationReader(show)
  try {
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done || value.data === '[DONE]') throw incomplete
      const chunk = JSON.parse(value.data)
      const choice = chunk.choices?.[0]
      if (chunk.error || choice?.delta?.refusal) throw incomplete
      if (choice?.delta?.content != null) output.append(choice.delta.content)
      if (choice?.finish_reason === 'stop') return output.finish()
      if (choice?.finish_reason) throw incomplete
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
