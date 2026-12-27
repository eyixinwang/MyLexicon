import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from 'react'
import { canConnect, connectionHint, lookupAI } from '../ai/providerClient'
import {
  chatGPTStatus,
  checkSharedConnection,
  needsDesktopSignIn,
  subscribeChatGPT,
} from '../ai/chatgpt/client'
import type { LookupPreview } from '../ai/chatgpt/preview'
import { providers, sourceLabel, type AIProfile } from '../ai/providerConfig'
import { isChineseSelection, QUERY_LIMIT } from '../ai/entry'
import { resolveQuery, type LookupMode } from '../ai/lookup'
import { startWidgetLookup } from '../data/widgetLookup'
import { type EntryData, type EntryView, type LibraryView } from '../domain/model'
import { EntryEditor } from './EntryEditor'

interface Props {
  getLibrary: () => Promise<LibraryView>
  query: string
  onQueryChange: (value: string) => void
  widgetQuery: string
  profile: AIProfile
  enabled: boolean
  onSave: (data: EntryData, asNew: boolean) => Promise<EntryView>
  onManual: (text: string) => void
  onSettings: () => void
  renderEntry: (entry: EntryView) => ReactNode
  renderDraft: (data: EntryData) => ReactNode
}

export function AIQuery({
  getLibrary,
  query,
  onQueryChange,
  widgetQuery,
  profile,
  enabled,
  onSave,
  onManual,
  onSettings,
  renderEntry,
  renderDraft,
}: Props) {
  // Only a fresh widget search should submit automatically when Home mounts.
  const [showForm, setShowForm] = useState(!widgetQuery)
  const plan = useSyncExternalStore(subscribeChatGPT, chatGPTStatus)
  const [busy, setBusy] = useState(!!widgetQuery)
  const [stage, setStage] = useState(widgetQuery ? 'Opening your search…' : '')
  const [error, setError] = useState('')
  const [result, setResult] = useState<{
    query: string
    source: 'saved' | 'related' | 'generated'
    entries: EntryView[]
  }>()
  const [draft, setDraft] = useState<EntryData>()
  const [comparison, setComparison] = useState(false)
  const [preview, setPreview] = useState<LookupPreview>()
  const [editing, setEditing] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const busyRef = useRef(false)
  const started = useRef(false)
  useEffect(() => {
    if (!widgetQuery || !enabled || started.current) return
    return startWidgetLookup(() => {
      started.current = true
      void run(widgetQuery)
    })
  }, [widgetQuery, enabled])
  useEffect(() => () => controller.current?.abort(), [])

  async function run(text: string, mode: LookupMode = 'saved-first') {
    if (busyRef.current || !enabled) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setComparison(mode === 'compare')
    if (mode !== 'compare') setResult(undefined)
    setDraft(undefined)
    setEditing(false)
    const abort = new AbortController()
    controller.current = abort
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      setStage('Searching your lexicon…')
      const resolved = await resolveQuery(
        text,
        await getLibrary(),
        async () => {
          if (abort.signal.aborted) throw new Error('Query cancelled. Nothing was saved.')
          if (
            profile.provider === 'chatgpt' &&
            plan.enabled &&
            !canConnect(profile) &&
            needsDesktopSignIn() &&
            navigator.onLine
          )
            await checkSharedConnection(abort.signal)
          if (!canConnect(profile)) throw new Error(connectionHint(profile))
          if (!navigator.onLine)
            throw new Error(
              'You’re offline. Saved entries are available; reconnect to ask AI for something new.',
            )
          setStage('Asking ' + providers[profile.provider].label + '…')
          timeout = setTimeout(() => abort.abort(), 65000)
          const data = await lookupAI(text, profile, abort.signal, undefined, (value) => {
            if (!abort.signal.aborted) setPreview(value)
          })
          clearTimeout(timeout)
          return data
        },
        mode,
      )
      if (abort.signal.aborted) throw new Error('Query cancelled. Nothing was saved.')
      if (resolved.source !== 'generated') {
        setResult({ query: text, source: resolved.source, entries: resolved.entries })
        return
      }
      // A generated answer stays transient until the user chooses to save it.
      setDraft(resolved.data)
    } catch (reason) {
      setShowForm(true)
      setError(
        abort.signal.aborted
          ? 'Lookup stopped. Nothing was saved.'
          : reason instanceof Error
            ? reason.message
            : 'Could not complete your query. Please try again.',
      )
    } finally {
      clearTimeout(timeout)
      setPreview(undefined)
      controller.current = null
      busyRef.current = false
      setBusy(false)
      setStage('')
    }
  }

  async function saveDraft(data: EntryData) {
    if (busyRef.current || !enabled) return
    busyRef.current = true
    setBusy(true)
    setStage('Saving to your lexicon…')
    setError('')
    setDraft(data)
    try {
      const entry = await onSave(data, comparison)
      setDraft(undefined)
      setEditing(false)
      setResult({
        query: data.source?.query ?? query.trim(),
        source: 'generated',
        entries: [entry],
      })
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Could not save this response. Please try again.',
      )
      throw reason
    } finally {
      busyRef.current = false
      setBusy(false)
      setStage('')
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (query.trim()) void run(query.trim())
  }

  const compact = !showForm && (busy || !!draft || !!result)
  return (
    <section className="capture-panel">
      {compact ? (
        <div className="widget-search-heading">
          <div>
            <span className="eyebrow">MYLEXICON SEARCH</span>
            <h2>{query}</h2>
          </div>
          {!busy && !editing && (
            <button className="text-button" onClick={() => setShowForm(true)}>
              Edit search
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="section-kicker">
            <span className="kicker-symbol">✦</span> YOUR AI LANGUAGE COMPANION
          </div>
          <h2>How would you say it?</h2>
          <form onSubmit={submit}>
            <div className="capture-input ai-input">
              <textarea
                aria-label="Word, phrase, sentence, or Chinese translation query"
                rows={2}
                maxLength={QUERY_LIMIT}
                value={query}
                disabled={busy}
                onChange={(event) => {
                  onQueryChange(event.target.value)
                  setResult(undefined)
                  setError('')
                }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault()
                    if (query.trim()) void run(query.trim())
                  }
                }}
                placeholder="A word, a phrase, a sentence… or “我想礼貌地说我需要更多时间”"
              />
              <button className="button primary" disabled={busy || !query.trim() || !enabled}>
                {busy ? 'Looking up…' : 'Look up'} <span aria-hidden="true">↗</span>
              </button>
            </div>
          </form>
          <div className="query-tools">
            <p className="helper">
              Saved entries first. Review new answers, then save or edit them.
            </p>
            <button
              className="text-button"
              disabled={busy || !enabled}
              onClick={() => onManual(query.trim())}
            >
              Add manually
            </button>
          </div>
          {profile.provider === 'chatgpt' && plan.email && (
            <p className="helper">
              Using ChatGPT plan · {profile.model || 'Choose a model in Settings'} ·{' '}
              <a href={providers.chatgpt.pricing} target="_blank" rel="noreferrer">
                Manage usage
              </a>
            </p>
          )}
          {!canConnect(profile) && (
            <p className="helper">
              <button className="text-button" onClick={onSettings}>
                {profile.provider === 'chatgpt' && plan.enabled
                  ? needsDesktopSignIn()
                    ? 'Mac sign-in instructions'
                    : 'Connect ChatGPT in Settings'
                  : 'Set up AI in Settings'}{' '}
                →
              </button>{' '}
              You can search saved entries now.
            </p>
          )}
        </>
      )}
      {busy && (
        <div className="query-status" role="status">
          <span>{preview ? 'Preview · Finishing your entry…' : stage}</span>
          {stage !== 'Saving to your lexicon…' && stage !== 'Opening your search…' && (
            <button className="text-button" onClick={() => controller.current?.abort()}>
              Cancel
            </button>
          )}
        </div>
      )}
      {preview && (
        <div className="lookup-preview" role="status">
          <strong lang="en">{preview.text}</strong>
          <span lang="zh-Hans">{preview.meaningZh}</span>
        </div>
      )}
      {error && !editing && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {draft && (
        <div className="query-results">
          <div className="query-result-heading" role="status">
            <strong>Review your response</strong>
            <span className="muted small">
              {sourceLabel(draft.source?.plan ?? draft.source?.provider ?? profile.provider)} · Not
              saved
            </span>
          </div>
          {!compact && (
            <p className="helper query-submitted">For “{draft.source?.query ?? query.trim()}”</p>
          )}
          <p className="draft-prompt">
            {comparison
              ? 'Saving creates a separate entry. Your original stays unchanged.'
              : 'Would you like to save this response or make changes first?'}
          </p>
          {editing ? (
            <div className="draft-editor">
              <EntryEditor
                initialData={draft}
                onSave={saveDraft}
                onCancel={() => {
                  if (!busy) {
                    setEditing(false)
                    setError('')
                  }
                }}
              />
            </div>
          ) : (
            <>
              {renderDraft(draft)}
              <div className="button-row draft-actions">
                <button
                  className="button primary"
                  disabled={busy || !enabled}
                  onClick={() => void saveDraft(draft).catch(() => undefined)}
                >
                  {busy ? 'Saving…' : comparison ? 'Save as new entry' : 'Save response'}
                </button>
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditing(true)
                    setError('')
                  }}
                >
                  Edit before saving
                </button>
                <button
                  className="button ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(undefined)
                    setShowForm(true)
                    setError('')
                  }}
                >
                  Discard response
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {result && (
        <div className="query-results">
          <div className="query-result-heading" role="status">
            <strong>
              {result.source === 'saved' && draft
                ? 'Your saved translation'
                : result.source === 'saved'
                  ? 'Already in your lexicon'
                  : result.source === 'related'
                    ? 'Related entries in your lexicon'
                    : 'Saved to your lexicon'}
            </strong>
            <span className="muted small">
              {result.source === 'generated' ? 'AI generated' : !comparison && 'No AI request used'}
            </span>
          </div>
          {!compact && <p className="helper query-submitted">For “{result.query}”</p>}
          {result.source === 'saved' && isChineseSelection(result.query) && !draft && (
            <button
              className="text-button"
              disabled={busy || !enabled}
              onClick={() => void run(result.query, 'compare')}
            >
              Compare with AI →
            </button>
          )}
          {result.source === 'related' && (
            <p className="helper">
              If these don’t answer your query,{' '}
              <button className="text-button" onClick={() => void run(result.query, 'exact')}>
                ask AI for this expression →
              </button>
            </p>
          )}
          <div className="entry-grid">
            {result.entries.map((entry) => (
              <div key={entry.id}>{renderEntry(entry)}</div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
