import { ApiError, localAI, post, type PlanStatus } from '../../data/api'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { isPreview, type LookupPreview } from './preview'
import { isEntryData } from '../../domain/validation'
import { completeTranslation, translationReader } from '../translate'
import type { ReadingContext } from '../entry'

let status: PlanStatus = { enabled: false, registrations: [] }
const listeners = new Set<() => void>()
export function subscribeChatGPT(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const chatGPTStatus = () => status
export const chatGPTSession = () => (status.email ? status : null)
export function updateChatGPT(next: PlanStatus) {
  if (JSON.stringify(next) === JSON.stringify(status)) return
  status = next
  for (const listener of listeners) listener()
}
// The OAuth redirect goes to the browser's own loopback interface. A phone
// cannot reach the desktop SSH tunnel, even when both use the same Wi-Fi.
export function needsDesktopSignIn() {
  if (localAI || typeof navigator === 'undefined') return false
  return (
    /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}
export function connectMessage() {
  return needsDesktopSignIn()
    ? 'Connect ChatGPT on your Mac using Connect MyLexicon.command, then return here and tap Look up.'
    : 'Connect ChatGPT in MyLexicon Settings to use your plan.'
}
export async function checkSharedConnection(signal?: AbortSignal) {
  const { plan } = await post<{ plan: PlanStatus }>('session', {}, signal)
  updateChatGPT(plan)
  return !!plan.email
}
export async function disconnectChatGPT() {
  const response = await post<{ revoked: boolean }>('ai/disconnect')
  updateChatGPT({ ...status, active: undefined, email: undefined })
  return response.revoked
}
export async function connectChatGPT(clientId: string, signal: AbortSignal) {
  if (needsDesktopSignIn()) throw new Error(connectMessage())
  const popup = window.open('about:blank', '_blank', 'popup,width=620,height=760')
  if (!popup) throw new Error('Allow pop-ups for MyLexicon and try again.')
  popup.opener = null
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(600000)])
  try {
    const { url } = await post<{ url: string }>('ai/start', { clientId }, timeout)
    if (new URL(url).origin !== 'https://auth.openai.com')
      throw new Error('Invalid sign-in address.')
    popup.location.replace(url)
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 1300))
      timeout.throwIfAborted()
      const result = await post<
        PlanStatus & { pending?: boolean; first?: boolean; revoked?: boolean }
      >('ai/finish', {}, timeout)
      if (result.pending) continue
      timeout.throwIfAborted()
      const { first, revoked, ...plan } = result
      updateChatGPT(plan)
      return { first, revoked }
    }
  } catch (error) {
    if (timeout.aborted) {
      void post('ai/cancel').catch(() => undefined)
      throw new Error(
        localAI
          ? 'Local sign-in cancelled or expired. Try again.'
          : 'Sign-in cancelled or expired. Check the SSH connection and retry.',
      )
    }
    throw error
  } finally {
    popup.close()
  }
}
async function request<T>(
  action: string,
  body: object,
  signal: AbortSignal,
  readStream?: (body: NonNullable<Response['body']>) => Promise<T>,
) {
  if (!status.email) throw new Error(connectMessage())
  try {
    return await post<T>('ai/' + action, body, signal, readStream)
  } catch (error) {
    if (error instanceof ApiError && error.disconnected) {
      updateChatGPT({ ...status, active: undefined, email: undefined })
      if (needsDesktopSignIn()) throw new Error(connectMessage())
    }
    throw error
  }
}
export async function chatGPTModels(signal: AbortSignal) {
  const models = await request<{ name: string; description: string; selectable: boolean }[]>(
    'models',
    {},
    signal,
  )
  if (!Array.isArray(models)) throw new Error('Invalid model list.')
  return models
}
async function readAIStream(
  stream: NonNullable<Response['body']>,
  show: (preview: unknown) => void,
  signal: AbortSignal,
): Promise<unknown> {
  const reader = stream
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 2_000_000 }))
    .getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) throw new Error('Response interrupted. Please try again.')
      const data = JSON.parse(value.data)
      if (value.event === 'preview') show(data)
      if (value.event === 'failure') throw new ApiError(data.error, data.status, data.disconnected)
      if (value.event === 'complete') return data
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function chatGPTLookup(
  query: string,
  model: string,
  signal: AbortSignal,
  reading?: ReadingContext,
  onPreview?: (preview: LookupPreview) => void,
) {
  if (!model) throw new Error('Choose a ChatGPT model in Settings first.')
  const entry = await request(
    'lookup',
    { query, model, reading },
    signal,
    onPreview && typeof TextDecoderStream !== 'undefined'
      ? (stream) =>
          readAIStream(
            stream,
            (value) => {
              if (isPreview(value)) onPreview(value)
            },
            signal,
          )
      : undefined,
  )
  if (!isEntryData(entry)) throw new Error('ChatGPT returned an invalid entry. Nothing was saved.')
  return entry
}

export async function chatGPTTranslate(
  query: string,
  model: string,
  signal: AbortSignal,
  show: (text: string) => void,
) {
  const reader = translationReader(show)
  const result = await request(
    'translate',
    { query, model },
    signal,
    typeof TextDecoderStream === 'undefined'
      ? undefined
      : (stream) => readAIStream(stream, reader.append, signal),
  )
  return completeTranslation(result)
}
