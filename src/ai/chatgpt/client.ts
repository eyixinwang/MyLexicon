import { ApiError, post, type PlanStatus } from '../../data/api'
import { isEntryData } from '../../domain/validation'
import type { ReadingContext } from '../gemini'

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
export const connectMessage = 'Connect ChatGPT in MyLexicon Settings to use your plan.'
export async function disconnectChatGPT() {
  const response = await post<{ revoked: boolean }>('ai/disconnect')
  updateChatGPT({ ...status, email: undefined })
  return response.revoked
}
export async function connectChatGPT(clientId: string, signal: AbortSignal) {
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
      const result = await post<PlanStatus & { pending?: boolean; first?: boolean }>(
        'ai/finish',
        {},
        timeout,
      )
      if (result.pending) continue
      timeout.throwIfAborted()
      updateChatGPT({ enabled: true, email: result.email, registrations: result.registrations })
      return result.first
    }
  } catch (error) {
    if (timeout.aborted) {
      void post('ai/cancel').catch(() => undefined)
      throw new Error('Sign-in cancelled or expired. Check the SSH connection and retry.')
    }
    throw error
  } finally {
    popup.close()
  }
}
async function request<T>(action: string, body: object, signal: AbortSignal) {
  if (!status.email) throw new Error(connectMessage)
  try {
    return await post<T>('ai/' + action, body, signal)
  } catch (error) {
    if (error instanceof ApiError && error.disconnected)
      updateChatGPT({ ...status, email: undefined })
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
export async function chatGPTLookup(
  query: string,
  model: string,
  signal: AbortSignal,
  reading?: ReadingContext,
) {
  if (!model) throw new Error('Choose a ChatGPT model in Settings first.')
  const entry = await request('lookup', { query, model, reading }, signal)
  if (!isEntryData(entry)) throw new Error('ChatGPT returned an invalid entry. Nothing was saved.')
  return entry
}
