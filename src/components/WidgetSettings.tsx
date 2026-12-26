import { useEffect, useState } from 'react'
import script from '../../widget/MyLexicon.js?raw'
import { localPreview, post } from '../data/api'

type Access = { active: boolean; token?: string }

const examples = [
  ['PHRASE', 'in hindsight', '事后看来', 'Revisit'],
  ['SENTENCE', 'Let’s pick up where we left off.', '我们接着上次的地方继续吧。', 'Library'],
  ['WORD', 'nuance', '细微差别', 'Library'],
]

function GlancePreview() {
  const [index, setIndex] = useState(0)
  const [kind, english, chinese, collection] = examples[index]
  return (
    <div
      className="glance-example"
      role="group"
      aria-label="Large widget preview with sample entries"
    >
      <div>
        MyLexicon
        <button
          className="button secondary"
          onClick={() => setIndex((index + 1) % examples.length)}
        >
          ↻ Next
        </button>
      </div>
      <div aria-live="polite">
        <small>{kind}</small>
        <strong lang="en">{english}</strong>
        <span lang="zh-Hans">{chinese}</span>
      </div>
      <div>
        <span>{collection}</span> Open entry ↗
      </div>
    </div>
  )
}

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
      <GlancePreview />
      <p>
        Try Next above with sample entries. On your phone, tap Next to advance in place or tap the
        card to open the full saved entry.
      </p>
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
              Run MyLexicon in Scriptable. For a new connection, create a read-only token here and
              paste it when prompted. If already connected, choose Refresh and preview.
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
              Add a large Scriptable widget to your Home Screen. Edit the widget and choose
              MyLexicon. Next requires iOS 17 or later and an up-to-date Scriptable app.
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
