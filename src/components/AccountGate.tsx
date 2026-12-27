import { useEffect, useState, type ReactNode } from 'react'
import { ApiError, localAI, localPreview, post, type Account, type PlanStatus } from '../data/api'
import { bindSubject, forgetKeys } from '../data/storage'
import { rememberWidgetLink, takeWidgetLink } from '../data/entryLink'
import { listenForCapture } from '../capture/bridge'
import { updateChatGPT } from '../ai/chatgpt/client'

const preview: Account = {
  subject: 'preview',
  email: 'On this device',
  until: Infinity,
  plan: { enabled: false, registrations: [] },
}
export function AccountGate({
  children,
}: {
  children: (account: Account, logout: () => Promise<void>) => ReactNode
}) {
  const [account, setAccount] = useState<Account>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (account) return
    return listenForCapture(async (request) => {
      if ((request as { action?: string })?.action === 'ping')
        return { ready: false, locked: !loading, version: 2 }
      throw new Error('Open MyLexicon and sign in first.')
    })
  }, [account, loading])
  useEffect(() => {
    if (localAI) {
      let active = true
      void post<PlanStatus>('ai/status')
        .then((plan) => {
          if (!active) return
          updateChatGPT(plan)
          setAccount({ ...preview, plan })
        })
        .catch((reason) => {
          if (active) setError(reason instanceof Error ? reason.message : 'Local AI unavailable.')
        })
        .finally(() => {
          if (active) setLoading(false)
        })
      return () => {
        active = false
      }
    }
    if (localPreview) {
      setAccount(preview)
      setLoading(false)
      return
    }
    let locked = false,
      checking = false,
      expires: ReturnType<typeof setTimeout> | undefined
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('mylexicon-auth') : undefined
    const lock = () => {
      locked = true
      clearTimeout(expires)
      forgetKeys()
      updateChatGPT(preview.plan)
      setAccount(undefined)
      setLoading(false)
    }
    if (channel) channel.onmessage = lock
    window.addEventListener('mylexicon-lock', lock)
    const failed = new URLSearchParams(location.search).get('signin') === 'failed'
    const pending = takeWidgetLink()
    if (failed) {
      history.replaceState(null, '', '/' + (location.hash || pending))
      setError('Google sign-in failed. Use the owner account or check the server configuration.')
    } else if (pending && !location.hash && !location.search) {
      history.replaceState(null, '', '/' + pending)
    }
    async function check(initial = false) {
      if (locked || checking) return
      checking = true
      try {
        const result = await post<Account>('session')
        if (locked) return
        await bindSubject(result.subject)
        if (locked) return
        clearTimeout(expires)
        expires = setTimeout(lock, Math.max(0, result.until - Date.now()))
        updateChatGPT(result.plan)
        setAccount(result)
        setError('')
      } catch (reason) {
        if (!locked && !(reason instanceof ApiError && reason.status === 401) && initial)
          setError(reason instanceof Error ? reason.message : 'Could not open this library.')
      } finally {
        checking = false
        setLoading(false)
      }
    }
    void check(true)
    const visible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void check()
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('pageshow', visible)
    const timer = setInterval(visible, 60000)
    return () => {
      locked = true
      clearTimeout(expires)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('pageshow', visible)
      window.removeEventListener('mylexicon-lock', lock)
      channel?.close()
    }
  }, [attempt])
  async function login() {
    setBusy(true)
    try {
      const { url } = await post<{ url: string }>('auth/start')
      if (new URL(url).origin !== 'https://accounts.google.com')
        throw new Error('Invalid sign-in address.')
      rememberWidgetLink(location.hash)
      location.assign(url)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign-in failed.')
      setBusy(false)
    }
  }
  async function logout() {
    await post('logout')
    window.dispatchEvent(new Event('mylexicon-lock'))
    if (typeof BroadcastChannel === 'function') {
      const channel = new BroadcastChannel('mylexicon-auth')
      channel.postMessage('lock')
      channel.close()
    }
  }
  if (loading) return <div className="loading">Opening your lexicon…</div>
  if (account) return children(account, logout)
  if (localAI)
    return (
      <main className="lock-screen">
        <div className="lock-card">
          <h1>Local AI testing</h1>
          <p role="alert">{error}</p>
          <p>Open the original tab or restart npm run dev:ai and reload this page.</p>
        </div>
      </main>
    )
  return (
    <main className="lock-screen">
      <div className="lock-card">
        <div className="brand-mark">
          Aa<span>.</span>
        </div>
        <span className="eyebrow">MYLEXICON</span>
        <h1>Your private library</h1>
        <p>Sign in with your Google account to open your words, reading list and review history.</p>
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        <button className="button primary wide" disabled={busy} onClick={login}>
          {busy ? 'Opening Google…' : 'Continue with Google'}
        </button>
        {error && (
          <button
            className="button ghost wide"
            onClick={() => {
              setLoading(true)
              retry((n) => n + 1)
            }}
          >
            Retry connection
          </button>
        )}
        <p className="small muted">
          Only the owner can sign in. This browser keeps a local copy, so use a trusted device.
        </p>
      </div>
    </main>
  )
}
