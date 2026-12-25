export const localPreview =
  import.meta.env.DEV &&
  import.meta.env.MODE !== 'test' &&
  typeof location !== 'undefined' &&
  location.hostname === '127.0.0.1'
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly disconnected = false,
  ) {
    super(message)
  }
}
export interface PlanStatus {
  enabled: boolean
  email?: string
  registrations: string[]
}
export interface Account {
  email: string
  subject: string
  until: number
  plan: PlanStatus
}

export async function post<T>(path: string, body: object = {}, signal?: AbortSignal): Promise<T> {
  let res: Response
  try {
    res = await fetch('/api/' + path, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(25000),
    })
  } catch {
    throw new Error('Cannot reach MyLexicon. Check your connection and retry.')
  }
  if (res.status === 401) window.dispatchEvent(new Event('mylexicon-lock'))
  const value = await res.json().catch(() => null)
  if (!res.ok || !value)
    throw new ApiError(
      value?.error ?? 'The server could not complete this request.',
      res.status,
      !!value?.disconnected,
    )
  return value as T
}
