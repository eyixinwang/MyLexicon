import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from 'react'
import { CopyText } from './CopyText'
import { translationTarget } from '../ai/translate'
import { canConnect, connectionHint, lookupAI, translateAI } from '../ai/providerClient'
import {
  chatGPTStatus,
  checkSharedConnection,
  needsDesktopSignIn,
  subscribeChatGPT,
} from '../ai/chatgpt/client'
import type { LookupPreview } from '../ai/chatgpt/preview'
import { providers, sourceLabel, type AIProfile } from '../ai/providerConfig'
import { QUERY_LIMIT } from '../ai/entry'
import { resolveQuery, type LookupMode } from '../ai/lookup'
import { startWidgetLookup } from '../data/widgetLookup'
import { type EntryData, type EntryView, type LibraryView } from '../domain/model'
import { addMissingWordForms } from '../domain/wordForms'
import { EntryEditor } from './EntryEditor'

interface Props {
  getLibrary: () => Promise<LibraryView>
  query: string
  onQueryChange: (value: string) => void
  widgetQuery: string
  profile: AIProfile
  enabled: boolean
  onSave: (data: EntryData, asNew: boolean, formsTarget?: EntryView) => Promise<EntryView>
  onManual: (text: string) => void
  onSettings: () => void
  renderEntry: (entry: EntryView, compact: boolean) => ReactNode
  renderDraft: (data: EntryData) => ReactNode
}

const pageSize = 5

function MatchGroup({
  label,
  entries,
  renderEntry,
}: {
  label: string
  entries: EntryView[]
  renderEntry: Props['renderEntry']
}) {
  const [limit, setLimit] = useState(pageSize)
  if (!entries.length) return null
  const multiple = entries.length > 1
  return (
    <section className="lookup-matches">
      <h3>
        {label} <span>({entries.length})</span>
      </h3>
      <div className={multiple ? 'library-entry-list' : undefined}>
        {entries.slice(0, limit).map((entry) => (
          <Fragment key={entry.id}>{renderEntry(entry, multiple)}</Fragment>
        ))}
      </div>
      {entries.length > limit && (
        <button className="text-button" onClick={() => setLimit(limit + pageSize)}>
          Show {Math.min(pageSize, entries.length - limit)} more
        </button>
      )}
    </section>
  )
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
    exact: EntryView[]
    related: EntryView[]
    saved?: EntryView
  }>()
  const [draft, setDraft] = useState<EntryData>()
  const [comparison, setComparison] = useState(false)
  const [translation, setTranslation] = useState<string>()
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

  async function run(text: string, mode: LookupMode | 'translate' = 'saved-first') {
    if (busyRef.current || !enabled) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setTranslation(mode === 'translate' ? '' : undefined)
    setComparison(mode === 'compare')
    if (mode !== 'compare') setResult(undefined)
    setDraft(undefined)
    setEditing(false)
    const abort = new AbortController()
    controller.current = abort
    let timeout: ReturnType<typeof setTimeout> | undefined
    async function prepareAI() {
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
        throw new Error('You’re offline. Reconnect to use AI. Saved entries are still available.')
      timeout = setTimeout(() => abort.abort(), 65000)
    }
    try {
      if (mode === 'translate') {
        setStage('Translating…')
        await prepareAI()
        const output = await translateAI(text, profile, abort.signal, (value) => {
          if (!abort.signal.aborted) setTranslation(value)
        })
        abort.signal.throwIfAborted()
        setTranslation(output)
        return
      }
      setStage('Searching your lexicon…')
      const resolved = await resolveQuery(
        text,
        await getLibrary(),
        async () => {
          await prepareAI()
          setStage('Asking ' + providers[profile.provider].label + '…')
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
        setResult({ query: text, exact: resolved.exact, related: resolved.related })
        return
      }
      // A generated answer stays transient until the user chooses to save it.
      setDraft(resolved.data)
    } catch (reason) {
      setShowForm(true)
      setTranslation(undefined)
      setError(
        abort.signal.aborted
          ? mode === 'translate'
            ? 'Translation stopped.'
            : 'Lookup stopped. Nothing was saved.'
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

  async function saveDraft(data: EntryData, formsTarget?: EntryView) {
    if (busyRef.current || !enabled) return
    busyRef.current = true
    setBusy(true)
    setStage('Saving to your lexicon…')
    setError('')
    setDraft(data)
    try {
      const entry = await onSave(data, comparison, formsTarget)
      setDraft(undefined)
      setEditing(false)
      setResult((previous) => {
        // A previous AI answer also matches the original query when asking again.
        const exact = previous?.saved
          ? [previous.saved, ...previous.exact]
          : (previous?.exact ?? [])
        return {
          query: data.source?.query ?? query.trim(),
          saved: entry,
          exact: exact.filter((item) => item.id !== entry.id),
          related: (previous?.related ?? []).filter((item) => item.id !== entry.id),
        }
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

  const translating = busy && translation !== undefined
  const compact = !showForm && (busy || !!draft || !!result)
  const formTargets =
    draft?.wordForms?.length && result
      ? result.exact.filter((entry) => addMissingWordForms(entry.data, draft))
      : []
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
                  setTranslation(undefined)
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
              <div className="query-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy || !query.trim() || !enabled}
                >
                  {busy && !translating ? 'Looking up…' : 'Look up'}{' '}
                  <span aria-hidden="true">↗</span>
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !query.trim() || !enabled}
                  onClick={() => void run(query.trim(), 'translate')}
                >
                  Translate
                </button>
              </div>
            </div>
          </form>
          <div className="query-tools">
            <p className="helper">
              Look up checks saved entries first. Translate sends your text directly to AI.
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
      {translation && (
        <div className="lookup-preview translation-output" aria-busy={translating}>
          <div lang={translationTarget(query) === 'English' ? 'en' : 'zh-Hans'}>{translation}</div>
          {!translating && <CopyText text={translation} label="Copy translation" />}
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
            {formTargets.length
              ? 'Save the whole response separately, or add just the forms to a matching saved word.'
              : comparison
                ? 'Saving creates a separate entry. Your saved matches stay unchanged.'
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
              {formTargets.map((entry) => (
                <button
                  key={entry.id}
                  className="text-button add-word-forms"
                  disabled={busy || !enabled}
                  onClick={() => void saveDraft(draft, entry).catch(() => undefined)}
                >
                  Add forms to saved word “{entry.data.text}” · {entry.data.meaningZh}
                </button>
              ))}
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
          <div className="query-result-heading">
            <div role="status">
              <strong>{result.saved ? 'Saved to your lexicon' : 'In your lexicon'}</strong>
              {!compact && <p className="helper query-submitted">For “{result.query}”</p>}
            </div>
            {!draft && (
              <button
                className="button secondary"
                disabled={busy || !enabled}
                onClick={() => void run(result.query, 'compare')}
              >
                <span aria-hidden="true">✦</span> Ask AI
              </button>
            )}
          </div>
          {result.saved && renderEntry(result.saved, false)}
          <MatchGroup label="Exact matches" entries={result.exact} renderEntry={renderEntry} />
          <MatchGroup label="Related matches" entries={result.related} renderEntry={renderEntry} />
        </div>
      )}
    </section>
  )
}
