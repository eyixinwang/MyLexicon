import { useEffect, useState } from 'react'
import glanceScript from '../../widget/MyLexicon.js?raw'
import searchScript from '../../widget/MyLexiconSearch.js?raw'
import { localPreview, post } from '../data/api'
import { SpeakWord } from './EntryPronunciation'
import { compactWordForms } from '../domain/wordForms'

type Access = { active: boolean; token?: string }

const examples = [
  {
    kind: 'WORD  ·  verb',
    english: 'write',
    ipa: 'UK & US  /raɪt/',
    chinese: '写，撰写',
    forms: compactWordForms([
      { kind: 'pastTense', value: 'wrote' },
      { kind: 'pastParticiple', value: 'written' },
      { kind: 'thirdPersonSingular', value: 'writes' },
      { kind: 'presentParticiple', value: 'writing' },
    ]),
    classification: 'Speaking & writing  ·  Business',
    guidance: '中性 · 撰写报告或邮件',
    example: { en: 'She wrote the report yesterday.' },
    collection: 'Library',
  },
  {
    kind: 'PHRASE  ·  adverbial',
    english: 'in hindsight',
    chinese: '事后看来',
    classification: 'Speaking & writing  ·  Everyday',
    guidance: '回顾过去的决定，表达事后才有的认识',
    example: { en: 'In hindsight, we left too early.', zh: '事后看来，我们走得太早了。' },
    collection: 'Revisit',
  },
  {
    kind: 'SENTENCE',
    english: 'Let’s pick up where we left off.',
    chinese: '我们接着上次的地方继续吧。',
    classification: 'Speaking  ·  Meetings',
    guidance: '中性 · 休会后重新开始讨论',
    collection: 'Library',
  },
]

function GlancePreview() {
  const [index, setIndex] = useState(0)
  const { kind, english, ipa, chinese, forms, classification, guidance, example, collection } =
    examples[index]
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
        {ipa && (
          <span className="glance-ipa">
            {ipa}
            <SpeakWord word={english} accent="en" />
          </span>
        )}
        <div lang="zh-Hans" className="glance-meaning">
          {chinese}
        </div>
        {forms && <div className="glance-forms">{forms}</div>}
        <small>{classification}</small>
        <span lang="zh-Hans">{guidance}</span>
        {example && (
          <div className="glance-usage">
            <div lang="en">{example.en}</div>
            {example.zh && <span lang="zh-Hans">{example.zh}</span>}
          </div>
        )}
      </div>
      <div>
        <span>{collection}</span>
        {ipa && <span>Play in app ↗</span>}
        Open entry ↗
      </div>
    </div>
  )
}

export function WidgetSettings({ search = false }: { search?: boolean }) {
  const name = search ? 'MyLexicon Search' : 'MyLexicon'
  const script = search ? searchScript : glanceScript
  const endpoint = search ? 'search/' : 'widget/'
  const [access, setAccess] = useState<Access>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manual, setManual] = useState(false)
  const source = script.replace('https://mylexicon.ethanyxw.dev', window.location.origin)

  async function request(action: 'status' | 'create' | 'revoke') {
    if (
      action === 'revoke' &&
      !window.confirm(`Stop ${search ? 'Search' : 'Glance'} access on all phones?`)
    )
      return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setAccess(await post<Access>(endpoint + action))
      if (action === 'revoke')
        setNotice(
          search
            ? 'Search access revoked.'
            : 'Access revoked. Cached entries may still appear offline.',
        )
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
          ? `Script copied. Paste it into ${name} in Scriptable and save it.`
          : 'Token copied. Paste it into the secure prompt in Scriptable.',
      )
    } catch {
      setManual(kind === 'script')
      setNotice('Select and copy the ' + kind + ' manually.')
    }
  }

  return (
    <section className="settings-card glance-settings">
      {search ? (
        <>
          <span className="eyebrow">SEARCH</span>
          <h2>iPhone search widget</h2>
          <p>
            Tap the widget to type in Scriptable. Tap <strong>Search</strong> to open MyLexicon and
            run the lookup automatically.
          </p>
          <div
            className="search-widget-example"
            aria-label="Medium Scriptable search widget preview"
            role="img"
          >
            <strong>MyLexicon</strong>
            <span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="7" />
                <path d="m15 15 6 6" />
              </svg>
              Search English or Chinese
            </span>
            <small>Word, phrase or sentence</small>
          </div>
          <p>
            MyLexicon checks saved entries first and asks your selected AI provider if needed. Tap{' '}
            <strong>Cancel</strong> in Scriptable to close the prompt without sending your text.
            Swipe up to return to the Home Screen.
          </p>
        </>
      ) : (
        <>
          <span className="eyebrow">GLANCE</span>
          <h2>iPhone widget</h2>
          <p>
            Rotate English and Chinese together from Library and Revisit about every 30 minutes.
            Your review schedule stays unchanged.
          </p>
          <GlancePreview />
          <p>
            Try Next to preview a word, phrase or sentence. Medium and large widgets show saved word
            forms when available. The large widget also shows pronunciation, usage and an example
            when available. On supported iPhones, tap the speaker to try listening from the Home
            Screen. If you hear nothing, tap <strong>Play in app ↗</strong> to hear the word in
            Scriptable. On older widgets the speaker opens Scriptable directly. Tap the card for
            separate UK and US voices.
          </p>
        </>
      )}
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
              .{' '}
              {search ? (
                <>
                  Copy the search script below. Paste it into a new or existing script named{' '}
                  <strong>{name}</strong> and save it. Keep Glance separate.
                </>
              ) : (
                <>
                  Paste the script into <strong>{name}</strong> and save it. Create a new script if
                  needed.
                </>
              )}
              <div>
                <button className="button secondary" onClick={() => void copy('script', source)}>
                  {search ? 'Copy search script' : 'Copy script'}
                </button>
              </div>
              {manual && (
                <textarea
                  readOnly
                  rows={5}
                  aria-label={name + ' Scriptable source'}
                  value={source}
                  onFocus={(e) => e.target.select()}
                />
              )}
            </li>
            <li>
              {search
                ? 'For first setup, create and copy a Search token here. Run MyLexicon Search in Scriptable and paste the token when prompted. If you’re updating the script, keep your existing token.'
                : 'Run MyLexicon in Scriptable. For a new connection, create a read-only token here and paste it when prompted. If already connected, choose Refresh and preview.'}
              <div className="button-row">
                {access?.token && (
                  <button
                    className="button primary"
                    onClick={() => void copy('token', access.token!)}
                  >
                    {search ? 'Copy search token' : 'Copy token'}
                  </button>
                )}
                {access?.active ? (
                  <button
                    className="text-button danger"
                    disabled={busy}
                    onClick={() => void request('revoke')}
                  >
                    {search ? 'Revoke search token' : 'Revoke token'}
                  </button>
                ) : (
                  <button
                    className="button primary"
                    disabled={busy || (!access && !error)}
                    onClick={() => void request(access ? 'create' : 'status')}
                  >
                    {busy || (!access && !error)
                      ? 'Checking…'
                      : access
                        ? search
                          ? 'Create search token'
                          : 'Create token'
                        : 'Retry'}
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
            {search ? (
              <li>
                Add a small or medium <strong>Scriptable</strong> widget to your Home Screen. Touch
                and hold it, tap <strong>Edit Widget</strong>, then select{' '}
                <strong>MyLexicon Search</strong>.
              </li>
            ) : (
              <li>
                Add a large Scriptable widget to your Home Screen. Edit the widget and choose
                MyLexicon. Next requires iOS 17 or later and an up-to-date Scriptable app.
              </li>
            )}
          </ol>
          {error && (
            <p className="message error" role="alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <p className="helper">
            {search
              ? 'Search requires an internet connection. Each link expires after five minutes. The Search token can only submit queries.'
              : 'Anyone with the token can read expressions, meanings, word forms, pronunciation, usage details and example excerpts. Signing out leaves it active. The widget checks for updates every four hours and can show cached entries for up to a day offline.'}
          </p>
        </>
      )}
    </section>
  )
}
