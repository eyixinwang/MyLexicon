import { useEffect, useState, useSyncExternalStore, useRef } from 'react'
import {
  chatGPTStatus,
  subscribeChatGPT,
  connectChatGPT,
  disconnectChatGPT,
} from '../ai/chatgpt/client'
import { localAI } from '../data/api'
import { providers } from '../ai/providerConfig'

export function ChatGPTConnection() {
  const status = useSyncExternalStore(subscribeChatGPT, chatGPTStatus)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string>()
  const pending = useRef<AbortController | null>(null)
  const welcome = useRef<HTMLDialogElement>(null)
  useEffect(() => () => pending.current?.abort(), [])
  if (!status.enabled)
    return (
      <p className="helper">
        ChatGPT plan access is disabled. See the server setup guide to enable it for an eligible
        account.
      </p>
    )

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      if (status.email) {
        if (!(await disconnectChatGPT()))
          setError('Disconnected. Remote revocation was not confirmed. Check ChatGPT settings.')
      } else {
        pending.current = new AbortController()
        if (await connectChatGPT(selected ?? status.registrations[0] ?? '', pending.current.signal))
          welcome.current?.showModal()
        setSelected(undefined)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed.')
    } finally {
      setBusy(false)
      pending.current = null
    }
  }
  return (
    <>
      <div className="setting-line">
        <span>ChatGPT plan</span>
        <strong role="status">
          {status.email ?? (busy ? 'Waiting for ChatGPT…' : 'Not connected')}
        </strong>
      </div>
      {status.email ? (
        <p className="helper">
          {localAI
            ? 'Connected to this local process. Stopping it ends the session.'
            : 'Connected for your devices until disconnected, revoked or the server restarts.'}{' '}
          New lookups and captures use your plan or enabled credits.
        </p>
      ) : (
        <>
          {!!status.registrations.length && (
            <label className="field">
              ChatGPT registration
              <select
                disabled={busy}
                value={selected ?? status.registrations[0]}
                onChange={(e) => setSelected(e.target.value)}
              >
                {status.registrations.map((id, i) => (
                  <option key={id} value={id}>
                    {i === 0 ? 'Last used' : 'Saved'} · {id.slice(-8)}
                  </option>
                ))}
                <option value="">Add another account or workspace</option>
              </select>
            </label>
          )}
          {localAI ? (
            <p className="helper">
              Sign in on this Mac. Keep port 1455 free of SSH tunnels. Lookups use your ChatGPT plan
              or enabled credits.
            </p>
          ) : (
            <>
              <p className="helper">
                Connect once from a computer. Start the SSH tunnel for port 1455 first. You can
                close it after sign-in and use your plan on your phone.
              </p>
              <details className="helper">
                <summary>How to connect</summary>In a terminal on this computer, replace the SSH
                destination with your server login and run
                <code className="service-address">
                  ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:1455:127.0.0.1:1455
                  ubuntu@YOUR_VM_IP
                </code>
                Keep the terminal open during sign-in. Tokens stay in server memory. MyLexicon
                stores registration identifiers for subsequent sign-ins.
              </details>
            </>
          )}
        </>
      )}
      <div className="button-row">
        {busy && !status.email ? (
          <button type="button" className="button ghost" onClick={() => pending.current?.abort()}>
            Cancel sign-in
          </button>
        ) : (
          <button
            type="button"
            className={'button ' + (status.email ? 'ghost' : 'primary')}
            data-oai-siwc-button={status.email ? undefined : ''}
            disabled={busy}
            onClick={toggle}
          >
            {status.email
              ? localAI
                ? 'Disconnect locally'
                : 'Disconnect on all devices'
              : 'Continue with ChatGPT'}
          </button>
        )}
        <a href={providers.chatgpt.pricing} target="_blank" rel="noreferrer">
          Manage usage
        </a>
      </div>
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      <dialog ref={welcome} className="plan-welcome" aria-labelledby="plan-title">
        <h2 id="plan-title">You’re using your ChatGPT plan</h2>
        <p>
          New AI lookups and captures can use your plan allowance or enabled credits. Manage usage
          in ChatGPT settings.
        </p>
        <form method="dialog">
          <button className="button primary">Got it</button>
        </form>
      </dialog>
    </>
  )
}
