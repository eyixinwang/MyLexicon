import { useEffect, useState } from 'react'
import script from '../../widget/MyLexicon.js?raw'
import { localPreview, post } from '../data/api'

type Access = { active: boolean; token?: string }

export function WidgetSettings() {
  const [access, setAccess] = useState<Access>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manual, setManual] = useState(false)
  const source = script.replace('https://mylexicon.ethanyxw.dev', window.location.origin)

  async function request(action: 'status' | 'create' | 'revoke') {
    if (action === 'revoke' && !window.confirm('Stop widget access on all phones?')) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setAccess(await post<Access>('widget/' + action))
      if (action === 'revoke') setNotice('Access revoked. Cached entries may still appear offline.')
    } catch (reason) {
      setAccess(undefined)
      setError(reason instanceof Error ? reason.message : 'Could not check widget access.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!localPreview) void request('status')
  }, [])

  async function copy(kind: 'script' | 'token', value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setManual(false)
      setNotice(
        kind === 'script'
          ? 'Script copied. Paste it into a new Scriptable script.'
          : 'Token copied. Paste it into the secure prompt in Scriptable.',
      )
    } catch {
      setManual(kind === 'script')
      setNotice('Select and copy the ' + kind + ' manually.')
    }
  }

  return (
    <section className="settings-card glance-settings">
      <span className="eyebrow">GLANCE</span>
      <h2>iPhone widget</h2>
      <p>
        Rotate English and Chinese together from Library and Revisit about every 30 minutes. Your
        review schedule stays unchanged.
      </p>
      <div className="glance-example" aria-label="Sample widget">
        <div>
          MyLexicon <span>Revisit</span>
        </div>
        <strong lang="en">in hindsight</strong>
        <span lang="zh-Hans">事后看来</span>
        <small>PHRASE</small>
      </div>
      {localPreview ? (
        <p>Open Settings on your deployed site to connect Scriptable to the synced library.</p>
      ) : (
        <>
          <ol>
            <li>
              Install{' '}
              <a href="https://apps.apple.com/app/id1405459188" target="_blank" rel="noreferrer">
                Scriptable
              </a>
              . Paste the script into a new script named MyLexicon and save it.
              <div>
                <button className="button secondary" onClick={() => void copy('script', source)}>
                  Copy script
                </button>
              </div>
              {manual && (
                <textarea
                  readOnly
                  rows={5}
                  aria-label="Scriptable source"
                  value={source}
                  onFocus={(e) => e.target.select()}
                />
              )}
            </li>
            <li>
              Create a read-only token here. Run MyLexicon in Scriptable and paste the token when
              prompted.
              <div className="button-row">
                {access?.token && (
                  <button
                    className="button primary"
                    onClick={() => void copy('token', access.token!)}
                  >
                    Copy token
                  </button>
                )}
                {access?.active ? (
                  <button
                    className="text-button danger"
                    disabled={busy}
                    onClick={() => void request('revoke')}
                  >
                    Revoke token
                  </button>
                ) : (
                  <button
                    className="button primary"
                    disabled={busy || (!access && !error)}
                    onClick={() => void request(access ? 'create' : 'status')}
                  >
                    {busy || (!access && !error) ? 'Checking…' : access ? 'Create token' : 'Retry'}
                  </button>
                )}
              </div>
              {access?.token ? (
                <>
                  <code className="service-address">{access.token}</code>
                  Keep this token private. It is only shown here until you leave Settings or{' '}
                  <button
                    className="text-button"
                    onClick={() => {
                      setAccess({ active: true })
                      setNotice('')
                    }}
                  >
                    hide it
                  </button>
                  .
                </>
              ) : (
                access?.active && <div>Token active. Revoke it first if you need a new one.</div>
              )}
            </li>
            <li>
              Add a medium Scriptable widget to your Home Screen. Edit the widget and choose
              MyLexicon.
            </li>
          </ol>
          {error && (
            <p className="message error" role="alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <p className="helper">
            Anyone with the token can read saved expressions and meanings. Signing out leaves it
            active. The widget checks for updates every four hours and can show cached entries for
            up to a day offline.
          </p>
        </>
      )}
    </section>
  )
}
