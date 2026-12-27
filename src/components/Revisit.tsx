import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { filterLibraryEntries } from '../domain/search'
import { needsExplanation, type EntryView, type EntryData } from '../domain/model'
import { versionTextKey } from '../domain/sentenceVersions'
import { enrichCapture } from '../capture/entries'
import type { LookupPreview } from '../ai/chatgpt/preview'

interface Props {
  entries: EntryView[]
  allEntries: EntryView[]
  onEdit: (entry: EntryView) => void
  onDelete: (entry: EntryView) => void
  onFinish: (entry: EntryView, practice: boolean) => Promise<void>
  renderDetails: (entry: EntryView) => ReactNode
  renderDraft: (data: EntryData) => ReactNode
  explain: (
    input: EntryData,
    signal: AbortSignal,
    onPreview: (value: LookupPreview) => void,
  ) => Promise<EntryData>
  accept: (entry: EntryView, data: EntryData) => Promise<void>
  onSettings: () => void
}

function ExplainLater({
  entry,
  explain,
  accept,
  renderDraft,
  onSettings,
}: Pick<Props, 'explain' | 'accept' | 'renderDraft' | 'onSettings'> & { entry: EntryView }) {
  const [draft, setDraft] = useState<EntryData>()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function run() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    const timer = setTimeout(() => controller.abort(), 65000)
    try {
      if (draft) await accept(entry, draft)
      else {
        const answer = await explain(entry.data, controller.signal, (p) => setPreview(p.meaningZh))
        controller.signal.throwIfAborted()
        setDraft(enrichCapture(entry.data, answer))
      }
    } catch (reason) {
      setError(
        controller.signal.aborted
          ? 'Explanation stopped. Your capture is safe.'
          : reason instanceof Error
            ? reason.message
            : 'Please try again.',
      )
    } finally {
      clearTimeout(timer)
      setPreview('')
      setBusy(false)
      active.current = null
    }
  }
  return (
    <div className="revisit-enrich">
      {preview && (
        <p className="meaning" role="status" lang="zh">
          {preview}
        </p>
      )}
      {draft && renderDraft(draft)}
      {error && (
        <p role="alert" className="message error">
          {error}{' '}
          <button className="text-button" onClick={onSettings}>
            Settings
          </button>
        </p>
      )}
      <div className="button-row">
        <button className="button primary" disabled={busy} onClick={() => void run()}>
          {draft
            ? busy
              ? 'Saving…'
              : 'Keep explanation'
            : busy
              ? 'Explaining…'
              : 'Explain with AI'}
        </button>
        {busy && !draft && (
          <button className="text-button" onClick={() => active.current?.abort()}>
            Cancel
          </button>
        )}
        {draft && (
          <button
            className="text-button"
            disabled={busy}
            onClick={() => {
              setDraft(undefined)
              setError('')
            }}
          >
            Dismiss preview
          </button>
        )}
      </div>
    </div>
  )
}

const groupKey = (e: EntryView) => versionTextKey(e.data.capture?.text ?? e.data.text)
const stages = ['All', 'Captured', 'Ready'] as const
export function Revisit(props: Props) {
  const { entries, allEntries, onEdit, onDelete, onFinish, renderDetails, onSettings } = props
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string>()
  const [stage, setStage] = useState<(typeof stages)[number]>('All')
  const groups = useMemo(() => {
    const map = new Map<string, EntryView[]>()
    for (const entry of allEntries)
      if (entry.data.capture) {
        const key = groupKey(entry)
        if (!map.has(key)) map.set(key, [])
        map.get(key)!.push(entry)
      }
    return map
  }, [allEntries])
  const matches = filterLibraryEntries(entries, query, 'all')
  const filtered = matches.filter(
    (e) => stage === 'All' || needsExplanation(e.data) === (stage === 'Captured'),
  )
  const pending = matches.filter((e) => needsExplanation(e.data)).length
  async function finish(entry: EntryView, practice: boolean) {
    setBusy(entry.id)
    try {
      await onFinish(entry, practice)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <>
      <div className="page-heading">
        <span className="eyebrow">WHEN YOU HAVE A MOMENT</span>
        <h1>Revisit</h1>
        <p>Explain a capture, keep it for reference, or start practising.</p>
      </div>
      <div className="toolbar">
        <input
          className="search"
          aria-label="Search Revisit"
          placeholder="Search expressions, meanings or sources…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="category-tabs revisit-tabs" role="group" aria-label="Capture status">
        {stages.map((name, i) => (
          <button
            key={name}
            className={stage === name ? 'active' : ''}
            aria-pressed={stage === name}
            onClick={() => setStage(name)}
          >
            {name}
            <span>{[matches.length, pending, matches.length - pending][i]}</span>
          </button>
        ))}
      </div>
      {filtered.length ? (
        <div className="revisit-list">
          {filtered.map((entry) => {
            const data = entry.data
            const raw = needsExplanation(data)
            const contexts = groups.get(groupKey(entry)) ?? []
            const count = contexts.reduce((n, e) => n + (e.data.encounters ?? 1), 0)
            return (
              <article className="revisit-card" key={entry.revision}>
                <div className="entry-top">
                  <span className="type-label">{raw ? 'Captured' : data.kind + ' · Ready'}</span>
                  <span className="muted small">
                    {count > 1 ? count + ' encounters · ' : ''}
                    {new Date(data.capture?.capturedAt ?? entry.updatedAt).toLocaleDateString()}
                  </span>
                </div>
                <h2>{!raw && data.kind === 'sentence' ? data.meaningZh : data.text}</h2>
                {!raw && (
                  <p className={data.kind === 'sentence' ? 'sentence-english' : 'meaning'}>
                    {data.kind === 'sentence' ? data.text : data.meaningZh}
                  </p>
                )}
                {data.capture?.text &&
                  data.capture.text !== data.text &&
                  data.capture.text !== data.meaningZh &&
                  data.capture.text !== data.context && (
                    <blockquote>{data.capture.text}</blockquote>
                  )}
                {data.context && data.context !== data.text && data.context !== data.meaningZh && (
                  <blockquote>{data.context}</blockquote>
                )}
                {data.capture?.url && (
                  <p className="capture-source">
                    <a href={data.capture.url} target="_blank" rel="noopener noreferrer">
                      {data.capture.title || new URL(data.capture.url).hostname} ↗
                    </a>
                  </p>
                )}
                {contexts.length > 1 && (
                  <details className="revisit-details">
                    <summary>Compare {contexts.length} contexts</summary>
                    {contexts.map(({ id, data: d }) => (
                      <blockquote key={id}>
                        {d.context || d.text}
                        <br />
                        {d.meaningZh || 'Awaiting explanation'} · {d.encounters ?? 1}×{' '}
                        {d.capture?.url && (
                          <a href={d.capture.url} target="_blank" rel="noreferrer">
                            {d.capture.title || new URL(d.capture.url).hostname}
                          </a>
                        )}
                      </blockquote>
                    ))}
                  </details>
                )}
                {raw ? (
                  <ExplainLater {...props} entry={entry} />
                ) : (
                  <details className="revisit-details">
                    <summary>Learn this expression</summary>
                    {renderDetails(entry)}
                  </details>
                )}
                <div className="button-row">
                  {!raw && (
                    <>
                      <button
                        className="button primary"
                        disabled={!!busy}
                        onClick={() => void finish(entry, true)}
                      >
                        {busy === entry.id ? 'Saving…' : 'Start practice'}
                      </button>
                      <button
                        className="button secondary"
                        disabled={!!busy}
                        onClick={() => void finish(entry, false)}
                      >
                        Move to Library
                      </button>
                    </>
                  )}
                  <button className="text-button" disabled={!!busy} onClick={() => onEdit(entry)}>
                    {raw ? 'Edit manually' : 'Edit'}
                  </button>
                  <button
                    className="text-button danger"
                    disabled={!!busy}
                    onClick={() => onDelete(entry)}
                  >
                    Discard
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-icon">↺</div>
          <h2>{entries.length ? 'No matching captures' : 'Keep reading. Learn later.'}</h2>
          <p>
            {entries.length
              ? 'Try a different search or switch to All.'
              : 'Select text and use Quick Save to collect it without a lookup.'}
          </p>
          <button
            className="button secondary"
            onClick={
              entries.length
                ? () => {
                    setQuery('')
                    setStage('All')
                  }
                : onSettings
            }
          >
            {entries.length ? 'Show all captures' : 'Set up browser capture'}
          </button>
        </div>
      )}
    </>
  )
}
