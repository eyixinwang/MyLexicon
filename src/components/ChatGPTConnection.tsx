import { useEffect, useState, useSyncExternalStore, useRef } from 'react'
import {
  chatGPTStatus,
  subscribeChatGPT,
  connectChatGPT,
  disconnectChatGPT,
  needsDesktopSignIn,
  checkSharedConnection,
} from '../ai/chatgpt/client'
import { localAI } from '../data/api'
import { providers } from '../ai/providerConfig'

export function ChatGPTConnection() {
  const status = useSyncExternalStore(subscribeChatGPT, chatGPTStatus)
  const [error, setError] = useState('')
  const [action, setAction] = useState<'connect' | 'disconnect' | 'check'>()
  const busy = !!action
  const [switching, setSwitching] = useState(false)
  const [selected, setSelected] = useState<string>()
  const pending = useRef<AbortController | null>(null)
  const welcome = useRef<HTMLDialogElement>(null)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (status.email && needsDesktopSignIn()) setError('')
  }, [status.email])
  if (!status.enabled)
    return (
      <p className="helper">
        ChatGPT plan access is disabled. See the server setup guide to enable it for an eligible
        account.
      </p>
    )

  if (status.storageError)
    return (
      <p role="alert" className="message error">
        Saved ChatGPT access could not be opened. Check the server key and owner configuration.
      </p>
    )
  const phone = needsDesktopSignIn()
  const choosing = !status.email || switching
  const active = status.registrations.indexOf(status.active ?? '')
  const choice = selected ?? (status.email ? '' : (status.registrations[0] ?? ''))
  async function check() {
    setError('')
    setAction('check')
    try {
      if (!(await checkSharedConnection()))
        setError('No connection yet. Finish signing in on your Mac and try again.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check the connection.')
    } finally {
      setAction(undefined)
    }
  }
  async function run(disconnect: boolean) {
    setAction(disconnect ? 'disconnect' : 'connect')
    setError('')
    try {
      if (disconnect) {
        if (!(await disconnectChatGPT()))
          setError('Disconnected. Remote revocation was not confirmed. Check ChatGPT settings.')
      } else {
        pending.current = new AbortController()
        const { first, revoked } = await connectChatGPT(choice, pending.current.signal)
        if (first) welcome.current?.showModal()
        if (revoked === false)
          setError('Switched accounts. Check ChatGPT settings to revoke the previous connection.')
      }
      setSelected(undefined)
      setSwitching(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed.')
    } finally {
      setAction(undefined)
      pending.current = null
    }
  }
  return (
    <>
      <div className="setting-line">
        <span>ChatGPT plan</span>
        <strong role="status">
          {action === 'connect'
            ? 'Waiting for ChatGPT…'
            : status.email
              ? 'Connected'
              : 'Not connected'}
        </strong>
      </div>
      {status.email && (
        <div className="setting-line">
          <span>Account</span>
          <strong style={{ overflowWrap: 'anywhere' }}>
            {status.labels?.[active] ?? status.email}
          </strong>
        </div>
      )}
      <p className="helper">
        {localAI
          ? 'Local session only. Stopping the development server ends the connection.'
          : status.persistent
            ? 'Persistent · Renews automatically on use, including after server restarts.'
            : 'Session only · Reconnect after a server restart.'}
      </p>
      {phone && (
        <p className="helper">
          {status.email ? (
            'This connection is shared across your devices. Switch accounts on your Mac.'
          ) : (
            <>
              On your Mac, open <b>Connect MyLexicon.command</b> and finish ChatGPT sign-in there.
              Return to this page and choose an AI model once the connection appears.
            </>
          )}
        </p>
      )}
      {!phone && choosing && (
        <>
          {!!status.registrations.length && (
            <label className="field">
              {status.email ? 'Switch to' : 'ChatGPT account'}
              <select disabled={busy} value={choice} onChange={(e) => setSelected(e.target.value)}>
                {status.registrations.map((id, i) => (
                  <option key={id} value={id} disabled={id === status.active}>
                    {status.labels?.[i] ?? 'Account ' + (i + 1)}
                    {id === status.active ? ' (current)' : ''}
                  </option>
                ))}
                <option value="">Add another account or workspace</option>
              </select>
            </label>
          )}
          {localAI ? (
            <p className="helper">Sign in on this Mac with port 1455 free of SSH tunnels.</p>
          ) : (
            <p className="helper">
              On your Mac, open <b>Connect MyLexicon.command</b> in the project folder or run{' '}
              <code>npm run chatgpt:connect</code>. When the tunnel is ready, continue here on the
              same Mac.
            </p>
          )}
          {status.email && (
            <p className="helper">
              Switching affects all your devices. Your current account stays connected until sign-in
              succeeds.
            </p>
          )}
        </>
      )}
      <div className="button-row">
        {busy ? (
          action === 'connect' ? (
            <button type="button" className="button ghost" onClick={() => pending.current?.abort()}>
              Cancel sign-in
            </button>
          ) : (
            <span>{action === 'check' ? 'Checking…' : 'Disconnecting…'}</span>
          )
        ) : choosing && phone ? (
          <button type="button" className="button secondary" onClick={check}>
            Check connection
          </button>
        ) : choosing ? (
          <>
            <button
              type="button"
              className="button primary"
              data-oai-siwc-button=""
              onClick={() => run(false)}
            >
              Continue with ChatGPT
            </button>
            {status.email && (
              <button
                type="button"
                className="button ghost"
                onClick={() => {
                  setSwitching(false)
                  setSelected(undefined)
                  setError('')
                }}
              >
                Cancel
              </button>
            )}
          </>
        ) : (
          <>
            {!phone && (
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setSwitching(true)
                  setSelected('')
                  setError('')
                }}
              >
                Switch account
              </button>
            )}
            <button type="button" className="button ghost" onClick={() => run(true)}>
              {localAI ? 'Disconnect locally' : 'Disconnect on all devices'}
            </button>
          </>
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
