import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EntryEditor } from './components/EntryEditor'
import { AIQuery } from './components/AIQuery'
import { AISettings } from './components/AISettings'
import { WidgetSettings } from './components/WidgetSettings'
import { TranslationAlternatives } from './components/TranslationAlternatives'
import { EntryPronunciation } from './components/EntryPronunciation'
import { PronunciationSettings } from './components/PronunciationSettings'
import { WordForms } from './components/WordForms'
import { EntryVersions } from './components/EntryVersions'
import { LibraryUsageFilter } from './components/LibraryUsageFilter'
import {
  LibraryCompactEntry,
  LibraryDisplayOptions,
  readLibraryView,
  rememberLibraryView,
  type LibraryViewMode,
} from './components/LibraryDisplay'
import {
  deriveLibrary,
  isRevisitEntry,
  needsExplanation,
  entryCategory,
  newEntryOperation,
  newReviewOperation,
  type EntryData,
  type EntryOperation,
  type EntryView,
  type RatingValue,
  type EntryCategory,
} from './domain/model'
import { filterLibraryEntries, type UsageFilter } from './domain/search'
import { addMissingWordForms } from './domain/wordForms'
import { entryVersions, normalizeSentenceVersions, versionTextKey } from './domain/sentenceVersions'
import { resolveQuery } from './ai/lookup'
import { isChineseSelection } from './ai/entry'
import { isDue } from './domain/review'
import { parseOperations } from './domain/validation'
import {
  addImportedOperations,
  addLocalOperation,
  commitCapture,
  getDeviceId,
  readAIProfile,
  getLastSyncedAt,
  getOperations,
  getPendingOperations,
  lookupLibrary,
  repairSentenceVersions,
  subscribeToChanges,
} from './data/storage'
import { localAI, localPreview, post, type Account } from './data/api'
import { syncLibrary } from './data/sync'
import { linkedEntryId, linkedSearchId } from './data/entryLink'
import { AccountGate } from './components/AccountGate'
import { canConnect, connectionHint, lookupAI, translateAI } from './ai/providerClient'
import { initialProfile, sourceLabel } from './ai/providerConfig'
import { checkSharedConnection, chatGPTStatus } from './ai/chatgpt/client'
import type { LookupPreview } from './ai/chatgpt/preview'
import { createCaptureService } from './capture/service'
import { listenForCapture } from './capture/bridge'
import { Revisit } from './components/Revisit'

type Page = 'lookup' | 'library' | 'revisit' | 'review' | 'settings'
type EditorState = { entry?: EntryView; initialText?: string } | null

async function readingProfile(signal: AbortSignal) {
  const profile = await readAIProfile()
  if (!navigator.onLine) throw new Error('You’re offline. Save the selection and explain it later.')
  if (
    !localPreview &&
    profile.provider === 'chatgpt' &&
    chatGPTStatus().enabled &&
    !canConnect(profile)
  )
    await checkSharedConnection(signal)
  if (!canConnect(profile)) throw new Error(connectionHint(profile))
  signal.throwIfAborted()
  return profile
}

async function explainReading(
  input: { text: string; context: string },
  signal: AbortSignal,
  onPreview?: (value: LookupPreview) => void,
) {
  const profile = await readingProfile(signal)
  return lookupAI(input.text, profile, signal, { context: input.context }, onPreview)
}

function errorText(value: unknown) {
  return value instanceof Error ? value.message : 'Something went wrong. Please try again.'
}
function dateLabel(value?: string | Date | null) {
  if (!value) return 'Not yet'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  )
}

export function EntryCard({
  entry,
  onEdit,
  onDelete,
  draft = false,
}: {
  entry: { data: EntryData; updatedAt?: string }
  onEdit?: () => void
  onDelete?: () => void
  draft?: boolean
}) {
  const data = normalizeSentenceVersions(entry.data)
  const canonicalInVersions = entryVersions(data).some(
    (version) => versionTextKey(version.text) === versionTextKey(data.text),
  )
  const canonicalInAlternatives = (data.alternatives ?? []).some(
    (option) => versionTextKey(option.en) === versionTextKey(data.text),
  )
  return (
    <article className="entry-card">
      <div className="entry-top">
        <span className="type-label">
          {entry.data.kind}
          {isRevisitEntry(entry.data) ? ' · Revisit' : ''}
        </span>
        <span className="muted small">{draft ? 'Not saved' : dateLabel(entry.updatedAt)}</span>
      </div>
      {entry.data.kind === 'sentence' && entry.data.meaningZh ? (
        <>
          <h3 lang="zh">{entry.data.meaningZh}</h3>
          {!canonicalInVersions && !canonicalInAlternatives && (
            <p className="sentence-english" lang="en">
              {entry.data.text}
            </p>
          )}
        </>
      ) : (
        <h3 lang="en">{entry.data.text}</h3>
      )}
      {entry.data.partOfSpeech && <p className="lexical-meta">{entry.data.partOfSpeech}</p>}
      <EntryPronunciation data={entry.data} />
      {entry.data.kind !== 'sentence' && entry.data.meaningZh && (
        <p className="meaning" lang="zh">
          {entry.data.meaningZh}
        </p>
      )}
      {entry.data.definitionEn && <p className="definition">{entry.data.definitionEn}</p>}
      <WordForms data={data} />
      <TranslationAlternatives alternatives={data.alternatives} canonical={data.text} />
      <EntryVersions
        data={data}
        canonicalAlreadyVisible={data.kind !== 'sentence' || !data.meaningZh}
      />
      {entry.data.context && <p className="context">“{entry.data.context}”</p>}
      {entry.data.capture?.url && (
        <p className="capture-source">
          From{' '}
          <a href={entry.data.capture.url} target="_blank" rel="noopener noreferrer">
            {entry.data.capture.title || new URL(entry.data.capture.url).hostname}
          </a>
        </p>
      )}
      {(entry.data.usage ||
        entry.data.register ||
        entry.data.toneNotes ||
        entry.data.notes ||
        entry.data.medium ||
        entry.data.domain) && (
        <div className="entry-detail">
          {entry.data.medium && (
            <p>
              <b>Used in</b>{' '}
              {entry.data.medium === 'both'
                ? 'Speaking & writing'
                : entry.data.medium === 'spoken'
                  ? 'Speaking'
                  : 'Writing'}
            </p>
          )}
          {entry.data.domain && (
            <p>
              <b>Domain</b> {entry.data.domain}
            </p>
          )}
          {entry.data.usage && (
            <p>
              <b>Usage</b> {entry.data.usage}
            </p>
          )}
          {entry.data.register && (
            <p>
              <b>Setting</b> {entry.data.register}
            </p>
          )}
          {entry.data.toneNotes && (
            <p>
              <b>Tone</b> {entry.data.toneNotes}
            </p>
          )}
          {entry.data.notes && (
            <p>
              <b>Note</b> {entry.data.notes}
            </p>
          )}
        </div>
      )}
      {!!entry.data.examples?.length && (
        <div className="entry-examples">
          <b>Examples</b>
          {entry.data.examples.map((example, index) => (
            <div key={index}>
              {entry.data.kind === 'sentence' && example.zh && <p lang="zh">{example.zh}</p>}
              <p lang="en">{example.en}</p>
              {entry.data.kind !== 'sentence' && example.zh && <p lang="zh">{example.zh}</p>}
            </div>
          ))}
        </div>
      )}
      {entry.data.source && (
        <details className="entry-source">
          <summary>
            AI generated · {sourceLabel(entry.data.source.plan ?? entry.data.source.provider)}
          </summary>
          <p>Original query: {entry.data.source.query}</p>
          <p>
            {entry.data.source.model} · {dateLabel(entry.data.source.generatedAt)}
          </p>
        </details>
      )}
      {entry.data.tags.length > 0 && (
        <div className="tags">
          {entry.data.tags.map((tag, index) => (
            <span key={`${tag}-${index}`} className="tag">
              {tag}
            </span>
          ))}
        </div>
      )}
      {!draft && (
        <div className="card-actions">
          {onEdit && (
            <button className="text-button" onClick={onEdit}>
              Edit
            </button>
          )}
          {onDelete && (
            <button className="text-button danger" onClick={onDelete}>
              Delete
            </button>
          )}
          {entry.data.practiceEnabled && <span className="practice-mark">● In review</span>}
        </div>
      )}
    </article>
  )
}

export default function App() {
  return (
    <AccountGate>
      {(account, logout) => <Workspace key={account.subject} account={account} logout={logout} />}
    </AccountGate>
  )
}

function Workspace({ account, logout }: { account: Account; logout: () => Promise<void> }) {
  const [section, setSection] = useState<Page>(() => {
    if (linkedSearchId(location.hash)) return 'lookup'
    const view = new URLSearchParams(window.location.search).get('view')
    return view === 'revisit' || view === 'settings' ? view : 'lookup'
  })
  const [linkedId, setLinkedId] = useState(() => linkedEntryId(location.hash))
  const [searchId, setSearchId] = useState(() => linkedSearchId(location.hash))
  const [widgetQuery, setWidgetQuery] = useState('')
  const [lookupText, setLookupText] = useState('')
  const page = linkedId === undefined ? section : 'entry'
  const [syncState, setSyncState] = useState<'pending' | 'done' | 'failed'>(
    localPreview ? 'done' : 'pending',
  )
  const [operations, setOperations] = useState<Awaited<ReturnType<typeof getOperations>>>([])
  const [ready, setReady] = useState(false)
  const [deviceId, setDeviceId] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [lastSynced, setLastSynced] = useState<string>()
  const [pendingCount, setPendingCount] = useState(0)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<EntryCategory>('expressions')
  const [usageFilter, setUsageFilter] = useState<UsageFilter>('all')
  const [libraryView, setLibraryView] = useState<LibraryViewMode>(readLibraryView)
  const [profile, setProfile] = useState(initialProfile)
  const [editor, setEditor] = useState<EditorState>(null)
  useEffect(() => {
    function followLink() {
      const id = linkedSearchId(location.hash)
      if (id) setSection('lookup')
      setSearchId(id)
      setWidgetQuery('')
      setLinkedId(linkedEntryId(location.hash))
      setEditor(null)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [])

  function setPage(next: Page) {
    if (linkedId !== undefined || (searchId && next !== 'lookup')) {
      setSearchId(undefined)
      setWidgetQuery('')
      history.replaceState(null, '', location.pathname + location.search)
      setLinkedId(undefined)
    }
    setSection(next)
  }
  const [revealed, setRevealed] = useState(false)
  const [reviewIndex, setReviewIndex] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const syncBusy = useRef(false)
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const syncAgain = useRef(false)
  const lifetime = useRef(new AbortController())
  const captureState = useRef({ ready, until: account.until, deviceId })
  captureState.current = { ready, until: account.until, deviceId }
  const captureChanged = useRef<() => Promise<void>>(async () => {})
  const afterSentenceRepair = useRef<() => void>(() => {})

  const refresh = useCallback(async () => {
    const repaired = await repairSentenceVersions()
    const [all, pending, synced] = await Promise.all([
      getOperations(),
      getPendingOperations(),
      getLastSyncedAt(),
    ])
    // The log only grows. Preserve the search index across syncs with no new changes.
    setOperations((previous) => (previous.length === all.length ? previous : all))
    setPendingCount(pending.length)
    setLastSynced(synced)
    if (repaired) {
      setMessage(
        `Combined identical spoken and written versions in ${repaired} saved sentence${repaired === 1 ? '' : 's'}.`,
      )
      afterSentenceRepair.current()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    Promise.all([getDeviceId(), readAIProfile(), refresh()])
      .then(([device, settings]) => {
        if (controller.signal.aborted) return
        setDeviceId(device)
        setProfile(settings)
        setReady(true)
      })
      .catch((reason) => {
        setError(errorText(reason))
        setReady(true)
      })
    return () => {
      controller.abort()
      if (syncTimer.current) clearTimeout(syncTimer.current)
    }
  }, [refresh])

  const library = useMemo(() => deriveLibrary(operations), [operations])
  const getLookupLibrary = () => lookupLibrary(library, operations.length)
  const linkedEntry = linkedId ? library.entries.find((entry) => entry.id === linkedId) : undefined
  const linkedConflict = linkedId && library.conflicts.some((item) => item.entryId === linkedId)
  const libraryEntries = useMemo(
    () => library.entries.filter((entry) => !isRevisitEntry(entry.data)),
    [library],
  )
  const revisitEntries = library.entries.filter((entry) => isRevisitEntry(entry.data))
  const due = useMemo(
    () =>
      libraryEntries.filter(
        (entry) => entry.data.practiceEnabled && isDue(entry.id, library.reviews),
      ),
    [library, libraryEntries],
  )
  const filtered = useMemo(
    () => filterLibraryEntries(libraryEntries, query, usageFilter),
    [libraryEntries, query, usageFilter],
  )
  const categoryEntries = filtered.filter((entry) => entryCategory(entry.data.kind) === category)
  const currentReview = due[reviewIndex % Math.max(1, due.length)]

  const runSync = useCallback(
    async (manual = false) => {
      const { signal } = lifetime.current
      if (localPreview || signal.aborted) return
      if (!navigator.onLine) {
        setSyncState('failed')
        if (manual) setError('You are offline. Changes will sync when you reconnect.')
        return
      }
      if (syncBusy.current) {
        syncAgain.current = true
        return
      }
      syncBusy.current = true
      setSyncing(true)
      try {
        do {
          syncAgain.current = false
          await syncLibrary(account.subject, signal)
          if (signal.aborted) return
          await refresh()
        } while (syncAgain.current)
        setSyncState('done')
        if (manual) {
          setMessage('Your library is up to date.')
          setError('')
        }
      } catch (reason) {
        if (!signal.aborted) {
          setSyncState('failed')
          setError(errorText(reason))
        }
      } finally {
        setSyncing(false)
        syncBusy.current = false
      }
    },
    [refresh, account.subject],
  )

  function queueSync() {
    if (localPreview) return
    if (syncTimer.current) clearTimeout(syncTimer.current)
    syncTimer.current = setTimeout(() => void runSync(), 800)
  }
  afterSentenceRepair.current = queueSync

  captureChanged.current = async () => {
    await refresh()
    queueSync()
  }
  useEffect(() => {
    const service = createCaptureService({
      state: () => ({ ...captureState.current, locked: Date.now() >= captureState.current.until }),
      aiReady: async () => {
        const profile = await readAIProfile()
        return !!profile.model && canConnect(profile)
      },
      operations: getOperations,
      generate: explainReading,
      translate: async (text, signal, show) =>
        translateAI(text, await readingProfile(signal), signal, show),
      commit: commitCapture,
      changed: () => captureChanged.current(),
    })
    const stop = listenForCapture(service.handle)
    return () => {
      stop()
      service.dispose()
    }
  }, [])

  useEffect(
    () =>
      subscribeToChanges(() => {
        void refresh().catch((reason) => setError(errorText(reason)))
      }),
    [refresh],
  )

  useEffect(() => {
    if (!ready || localPreview) return
    const sync = () => {
      if (document.visibilityState === 'visible') void runSync()
    }
    void runSync()
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    const timer = setInterval(sync, 60000)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ready, runSync])

  // Wait for the first sync attempt so a fresh phone can reuse saved entries.
  const waitingForSync = syncState === 'pending'
  useEffect(() => {
    if (!searchId || !deviceId || waitingForSync || widgetQuery) return
    let active = true
    async function openSearch() {
      try {
        const { query } = await post<{ query: string }>('search/take', { id: searchId })
        if (active) {
          setWidgetQuery(query)
          setLookupText(query)
        }
      } catch (reason) {
        if (!active) return
        setSearchId(undefined)
        setError(errorText(reason))
      } finally {
        if (active && linkedSearchId(location.hash) === searchId)
          history.replaceState(null, '', location.pathname + location.search)
      }
    }
    void openSearch()
    return () => {
      active = false
    }
  }, [searchId, deviceId, waitingForSync, widgetQuery])

  async function saveEntry(value: EntryData, original?: EntryView) {
    if (!deviceId) throw new Error('Device storage is not ready. Reload before saving.')
    const id = original?.id ?? crypto.randomUUID()
    const normalized = normalizeSentenceVersions(value)
    const op = newEntryOperation(id, original ? [original.revision] : [], normalized, deviceId)
    await addLocalOperation(op)
    await refresh()
    setEditor(null)
    setMessage('Saved on this device.')
    queueSync()
    return { id, revision: op.id, updatedAt: op.at, data: normalized }
  }

  async function saveGeneratedEntry(
    value: EntryData,
    asNew: boolean,
    formsTarget?: EntryView,
  ): Promise<EntryView> {
    // Check for new operations after the network request before saving.
    const current = await getLookupLibrary()
    if (formsTarget) {
      const original = current.entries.find((item) => item.id === formsTarget.id)
      const updated = original && addMissingWordForms(original.data, value)
      if (!original || original.revision !== formsTarget.revision || !updated)
        throw new Error('This word changed. Look it up again before adding forms.')
      return saveEntry(updated, original)
    }
    const byQuery = await resolveQuery(
      value.source?.query ?? value.text,
      current,
      async () => value,
      asNew ? 'compare' : 'exact',
    )
    if (byQuery.source === 'saved') return byQuery.exact[0]
    const byText = await resolveQuery(
      value.text,
      current,
      async () => value,
      asNew ? 'compare' : 'exact',
    )
    // Different Chinese senses can share an English headword, e.g. 打电话 and 调用.
    if (byText.source === 'saved' && !isChineseSelection(value.source?.query ?? ''))
      return byText.exact[0]
    return saveEntry(value)
  }

  async function removeEntry(entry: EntryView) {
    if (
      !window.confirm(
        `Delete “${entry.data.text}” from ${isRevisitEntry(entry.data) ? 'Revisit' : 'your library'}?`,
      )
    )
      return
    try {
      await addLocalOperation(newEntryOperation(entry.id, [entry.revision], null, deviceId))
      await refresh()
      setMessage('Entry deleted on this device.')
      queueSync()
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  async function acceptExplanation(entry: EntryView, data: EntryData) {
    await commitCapture((ops) => {
      if (Date.now() >= captureState.current.until || lifetime.current.signal.aborted)
        throw new Error('Sign in again.')
      const current = deriveLibrary(ops).entries.find((e) => e.id === entry.id)
      if (current?.revision !== entry.revision)
        throw new Error('This capture changed. Open its latest version.')
      return newEntryOperation(
        entry.id,
        [entry.revision],
        normalizeSentenceVersions(data),
        deviceId,
      )
    })
    await refresh()
    queueSync()
    setMessage('Explanation saved. Find it in Revisit → Ready.')
  }

  async function finishRevisit(entry: EntryView, practice: boolean) {
    try {
      if (needsExplanation(entry.data)) throw new Error('Add a meaning in Revisit first.')
      await saveEntry({ ...entry.data, collection: 'library', practiceEnabled: practice }, entry)
      setMessage(practice ? 'Moved to Library and added to practice.' : 'Moved to Library.')
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  async function resolveConflict(
    entryId: string,
    versions: EntryOperation[],
    chosen: EntryOperation,
  ) {
    try {
      await addLocalOperation(
        newEntryOperation(
          entryId,
          versions.map((item) => item.id),
          chosen.value,
          deviceId,
        ),
      )
      await refresh()
      setMessage('Conflict resolved on this device.')
      queueSync()
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  async function rateReview(rating: RatingValue) {
    if (!currentReview) return
    try {
      await addLocalOperation(newReviewOperation(currentReview.id, rating, deviceId))
      await refresh()
      setRevealed(false)
      setReviewIndex(0)
      queueSync()
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  async function disconnect() {
    if (
      pendingCount &&
      !window.confirm('Unsynced changes will remain on this device. Sign out anyway?')
    )
      return
    try {
      await logout()
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  function exportData() {
    const data = { schemaVersion: 1, exportedAt: new Date().toISOString(), operations }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    )
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `mylexicon-${new Date().toISOString().slice(0, 10)}.json`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setMessage('JSON backup downloaded.')
  }

  async function importData(file?: File) {
    if (!file) return
    setError('')
    try {
      if (file.size > 20_000_000)
        throw new Error('This file is too large for a personal library import.')
      const parsed = parseOperations(JSON.parse(await file.text()) as unknown)
      const added = await addImportedOperations(parsed)
      await refresh()
      setMessage(`Imported ${added} new changes. Existing records were preserved.`)
      if (added) queueSync()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  if (!ready) return <div className="loading">Opening your lexicon…</div>
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            Aa<span>.</span>
          </div>
          <div>
            <strong>MyLexicon</strong>
            <small>Your personal language space</small>
          </div>
        </div>
        <nav className="nav" aria-label="Main navigation">
          {(
            [
              ['lookup', '✦', 'Home'],
              ['library', '▤', 'Library'],
              ['revisit', '↺', 'Revisit'],
              ['review', '◷', 'Review'],
              ['settings', '⚙', 'Settings'],
            ] as const
          ).map(([name, icon, label]) => (
            <button
              key={name}
              className={`nav-item ${page === name ? 'active' : ''}`}
              onClick={() => {
                setPage(name)
                setEditor(null)
              }}
              aria-current={page === name ? 'page' : undefined}
            >
              <span aria-hidden="true">{icon}</span>
              <span>{label}</span>
              {name === 'review' && due.length > 0 && <em>{due.length}</em>}
              {name === 'revisit' && revisitEntries.length > 0 && <em>{revisitEntries.length}</em>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className={'status-dot ' + (localPreview ? '' : 'connected')} />
          <div>
            <b>
              {localAI ? 'Local AI testing' : localPreview ? 'Local preview' : 'Private library'}
            </b>
            <small>{account.email}</small>
          </div>
        </div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <div className="topbar-title">
            MYLEXICON <span>/</span> {page.toUpperCase()}
          </div>
          <div className="topbar-actions">
            <span className="small muted">
              {localPreview
                ? 'Local preview'
                : syncing
                  ? 'Syncing…'
                  : pendingCount
                    ? `${pendingCount} changes to sync`
                    : lastSynced
                      ? 'Changes synced'
                      : 'Waiting to sync'}
            </span>
            <div className="avatar">M</div>
          </div>
        </header>
        {(message || error) && (
          <div
            className={`banner ${error ? 'banner-error' : ''}`}
            role={error ? 'alert' : 'status'}
          >
            <span>{error || message}</span>
            <button
              onClick={() => {
                setMessage('')
                setError('')
              }}
              aria-label="Dismiss message"
            >
              ×
            </button>
          </div>
        )}
        <div className="content">
          {page === 'entry' && (
            <section className="linked-entry" aria-label="Saved entry">
              {linkedId && syncState === 'pending' ? (
                <p role="status">Loading the latest entry…</p>
              ) : linkedEntry ? (
                <>
                  <EntryCard
                    key={linkedEntry.id}
                    entry={linkedEntry}
                    onEdit={() => setEditor({ entry: linkedEntry })}
                    onDelete={() => void removeEntry(linkedEntry)}
                  />
                  <div className="button-row">
                    {needsExplanation(linkedEntry.data) ? (
                      <button className="button primary" onClick={() => setPage('revisit')}>
                        Explain in Revisit
                      </button>
                    ) : isRevisitEntry(linkedEntry.data) ? (
                      <>
                        <button
                          className="button primary"
                          onClick={() => void finishRevisit(linkedEntry, true)}
                        >
                          Start practice
                        </button>
                        <button
                          className="button secondary"
                          onClick={() => void finishRevisit(linkedEntry, false)}
                        >
                          Move to Library
                        </button>
                        <button className="button ghost" onClick={() => setPage('revisit')}>
                          Browse Revisit
                        </button>
                      </>
                    ) : (
                      <button
                        className="button secondary"
                        onClick={() => {
                          setCategory(entryCategory(linkedEntry.data.kind))
                          setPage('library')
                        }}
                      >
                        Browse Library
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <div className="empty-state">
                  <h2>Entry unavailable</h2>
                  <p>
                    {!linkedId
                      ? 'This entry link is invalid.'
                      : syncing
                        ? 'Checking your library…'
                        : syncState === 'failed'
                          ? 'Reconnect and sync to look for this entry.'
                          : linkedConflict
                            ? 'Resolve the conflicting versions in Settings.'
                            : 'This entry is no longer in your library or Revisit.'}
                  </p>
                  {linkedConflict ? (
                    <button className="button primary" onClick={() => setPage('settings')}>
                      Open Settings
                    </button>
                  ) : linkedId && syncState === 'failed' ? (
                    <button
                      className="button primary"
                      disabled={syncing}
                      onClick={() => void runSync(true)}
                    >
                      Retry sync
                    </button>
                  ) : (
                    <button className="button secondary" onClick={() => setPage('library')}>
                      Browse Library
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          {page === 'lookup' && (
            <>
              {!searchId && (
                <section className="hero">
                  <span className="eyebrow">A QUIETER WAY TO LEARN</span>
                  <h1>
                    English worth
                    <br />
                    <i>keeping growing.</i>
                  </h1>
                  <p>
                    Find the right expression. Explore its meaning, or turn a Chinese thought into
                    natural English. Keep it here for next time.
                  </p>
                </section>
              )}
              {searchId && !widgetQuery ? (
                <p role="status">
                  {deviceId
                    ? 'Opening your search…'
                    : 'Device storage is unavailable. Reload to try again.'}
                </p>
              ) : (
                <AIQuery
                  key={searchId}
                  getLibrary={getLookupLibrary}
                  query={lookupText}
                  onQueryChange={setLookupText}
                  widgetQuery={widgetQuery}
                  profile={profile}
                  enabled={!!deviceId}
                  onSave={saveGeneratedEntry}
                  onManual={(text) => setEditor({ initialText: text })}
                  onSettings={() => setPage('settings')}
                  renderDraft={(data) => <EntryCard entry={{ data }} draft />}
                  renderEntry={(result, compact) => {
                    const entry = library.entries.find((item) => item.id === result.id)
                    if (!entry)
                      return <p className="helper">This entry is no longer in the library.</p>
                    const renderCard = () => (
                      <EntryCard
                        entry={entry}
                        onEdit={() => setEditor({ entry })}
                        onDelete={() => void removeEntry(entry)}
                      />
                    )
                    return compact ? (
                      <LibraryCompactEntry entry={entry} mode="list" renderFullEntry={renderCard} />
                    ) : (
                      renderCard()
                    )
                  }}
                />
              )}
              <section className="overview">
                <div className="overview-card">
                  <span>YOUR COLLECTION</span>
                  <strong>{library.entries.length}</strong>
                  <p>saved expressions</p>
                </div>
                <div className="overview-card accent">
                  <span>READY TO PRACTISE</span>
                  <strong>{due.length}</strong>
                  <p>due for review</p>
                </div>
                <div className="overview-card">
                  <span>LAST SYNC</span>
                  <strong className="date-stat">
                    {lastSynced ? new Date(lastSynced).toLocaleDateString() : '—'}
                  </strong>
                  <p>{localPreview ? 'saved on this device' : 'with your server'}</p>
                </div>
              </section>
              {libraryEntries.length > 0 && (
                <section className="recent">
                  <div className="section-heading">
                    <div>
                      <span className="eyebrow">PICK UP WHERE YOU LEFT OFF</span>
                      <h2>Recently saved</h2>
                    </div>
                    <button className="text-button" onClick={() => setPage('library')}>
                      View library →
                    </button>
                  </div>
                  <div className="entry-grid">
                    {libraryEntries.slice(0, 3).map((entry) => (
                      <EntryCard
                        key={entry.id}
                        entry={entry}
                        onEdit={() => setEditor({ entry })}
                        onDelete={() => void removeEntry(entry)}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
          {page === 'library' && (
            <>
              <div className="page-heading">
                <span className="eyebrow">YOUR OWN WORDS</span>
                <h1>Library</h1>
                <p>Everything you have chosen to keep, in one place.</p>
              </div>
              <div className="toolbar">
                <input
                  className="search"
                  aria-label="Search library"
                  placeholder="Search English, Chinese, notes, or tags…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <button className="button primary" onClick={() => setEditor({})}>
                  + New entry
                </button>
              </div>
              <div className="library-filters">
                <div className="category-tabs" role="group" aria-label="Library category">
                  {(
                    [
                      ['expressions', 'Words & phrases'],
                      ['sentences', 'Sentences'],
                    ] as const
                  ).map(([name, label]) => (
                    <button
                      key={name}
                      className={category === name ? 'active' : ''}
                      aria-pressed={category === name}
                      onClick={() => setCategory(name)}
                    >
                      {label}
                      <span>
                        {filtered.filter((entry) => entryCategory(entry.data.kind) === name).length}
                      </span>
                    </button>
                  ))}
                </div>
                <LibraryUsageFilter value={usageFilter} onChange={setUsageFilter} />
              </div>
              <LibraryDisplayOptions
                value={libraryView}
                onChange={(value) => {
                  setLibraryView(value)
                  rememberLibraryView(value)
                }}
              />
              {library.conflicts.length > 0 && (
                <div className="notice">
                  {library.conflicts.length} entry conflict
                  {library.conflicts.length === 1 ? '' : 's'} need your choice in Settings.
                </div>
              )}
              {categoryEntries.length ? (
                <div
                  className={
                    libraryView === 'list'
                      ? 'library-entry-list'
                      : libraryView === 'preview'
                        ? 'entry-grid library-preview-grid'
                        : 'entry-grid'
                  }
                >
                  {categoryEntries.map((entry) =>
                    libraryView === 'cards' ? (
                      <EntryCard
                        key={`${libraryView}-${entry.id}`}
                        entry={entry}
                        onEdit={() => setEditor({ entry })}
                        onDelete={() => void removeEntry(entry)}
                      />
                    ) : (
                      <LibraryCompactEntry
                        key={`${libraryView}-${entry.id}`}
                        entry={entry}
                        mode={libraryView}
                        renderFullEntry={(item) => (
                          <EntryCard
                            entry={item}
                            onEdit={() => setEditor({ entry: item })}
                            onDelete={() => void removeEntry(item)}
                          />
                        )}
                      />
                    ),
                  )}
                </div>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">Aa</div>
                  <h2>
                    {query.trim() || usageFilter !== 'all'
                      ? 'No entries match these filters'
                      : category === 'sentences'
                        ? 'Your sentences start here'
                        : 'Your words & phrases start here'}
                  </h2>
                  <p>
                    {query.trim() || usageFilter !== 'all'
                      ? 'Try another search, usage filter, or category.'
                      : 'Look up something new on the homepage, or add an entry manually.'}
                  </p>
                  <button
                    className="button secondary"
                    onClick={() => {
                      setQuery('')
                      setUsageFilter('all')
                      if (!query.trim() && usageFilter === 'all') setPage('lookup')
                    }}
                  >
                    {query.trim() || usageFilter !== 'all' ? 'Clear filters' : 'Look up something'}
                  </button>
                </div>
              )}
            </>
          )}
          {page === 'revisit' && (
            <Revisit
              entries={revisitEntries}
              onEdit={(entry) => setEditor({ entry })}
              onDelete={(entry) => void removeEntry(entry)}
              explain={explainReading}
              accept={acceptExplanation}
              renderDraft={(data) => <EntryCard entry={{ data }} draft />}
              allEntries={library.entries}
              onFinish={finishRevisit}
              renderDetails={(entry) => <EntryCard entry={entry} />}
              onSettings={() => setPage('settings')}
            />
          )}
          {page === 'review' && (
            <>
              <div className="page-heading">
                <span className="eyebrow">A LITTLE AT A TIME</span>
                <h1>Review</h1>
                <p>Try to remember before revealing the answer.</p>
              </div>
              <div className="review-summary">
                <span>Due now</span>
                <strong>{due.length}</strong>
                <span>
                  of {libraryEntries.filter((entry) => entry.data.practiceEnabled).length} in review
                </span>
              </div>
              {currentReview ? (
                <section className="review-card">
                  <span className="eyebrow">RECALL THE ENGLISH</span>
                  <h2>
                    {currentReview.data.meaningZh ||
                      currentReview.data.context ||
                      'Recall this expression'}
                  </h2>
                  {!revealed ? (
                    <button className="button primary" onClick={() => setRevealed(true)}>
                      Reveal answer
                    </button>
                  ) : (
                    <>
                      <div className="answer">
                        <span>THE EXPRESSION</span>
                        <h3>{currentReview.data.text}</h3>
                        {currentReview.data.kind === 'word' && (
                          <EntryPronunciation data={currentReview.data} />
                        )}
                        <WordForms data={currentReview.data} />
                        {currentReview.data.context && <p>“{currentReview.data.context}”</p>}
                        {currentReview.data.notes && <p>{currentReview.data.notes}</p>}
                      </div>
                      <p className="muted">How well did you recall it?</p>
                      <div className="rating-buttons">
                        {(
                          [
                            [1, 'Again'],
                            [2, 'Hard'],
                            [3, 'Good'],
                            [4, 'Easy'],
                          ] as const
                        ).map(([rating, label]) => (
                          <button key={rating} onClick={() => void rateReview(rating)}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </section>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">✓</div>
                  <h2>All caught up</h2>
                  <p>Add an entry to review, or come back when another one is due.</p>
                  <button className="button secondary" onClick={() => setPage('library')}>
                    Browse library
                  </button>
                </div>
              )}
            </>
          )}
          {page === 'settings' && (
            <>
              <div className="page-heading">
                <span className="eyebrow">MAKE IT YOURS</span>
                <h1>Settings</h1>
                <p>
                  {localPreview
                    ? 'Preview the app with a library stored only in this browser.'
                    : 'Your browser saves edits first and syncs them with your private server when online.'}
                </p>
              </div>
              <div className="settings-grid">
                <AISettings profile={profile} onChange={setProfile} />
                <section className="settings-card">
                  <span className="eyebrow">KEEP YOUR READING FLOW</span>
                  <h2>Browser capture</h2>
                  <p>
                    Click the extension icon in Chrome or Edge, type English or Chinese and press
                    Enter to look it up. Choose Translate for a single translation. For selected
                    text, press Alt + L to explain it or Alt + Shift + L to save to Revisit without
                    AI. On Mac, use Option for Alt.
                  </p>
                  <a
                    className="button secondary"
                    href={`${import.meta.env.BASE_URL}mylexicon-capture.zip`}
                    download
                  >
                    Download extension
                  </a>
                  <p className="helper">
                    Unzip the download. In your browser’s Extensions page, enable Developer mode and
                    choose Load unpacked, selecting the unzipped folder. Open the extension’s
                    Options to check the service address.
                  </p>
                  <code className="service-address">
                    {window.location.origin}
                    {import.meta.env.BASE_URL}
                  </code>
                  <p className="helper">
                    Use your selected AI provider. The service must be open and unlocked in the same
                    browser profile. Capture can open a background service tab. Typed queries go to
                    your provider without page context. Selected text may include a short
                    surrounding passage.
                  </p>
                </section>
                <section className="settings-card">
                  <span className="eyebrow">CROSS-DEVICE</span>
                  <h2>Private library</h2>
                  <p>
                    {localPreview
                      ? 'Local preview. Your changes stay in this browser.'
                      : account.email}
                  </p>
                  {!localPreview && (
                    <>
                      <div className="setting-line">
                        <span>Pending changes</span>
                        <strong>{pendingCount}</strong>
                      </div>
                      <div className="setting-line">
                        <span>Last sync</span>
                        <strong>{dateLabel(lastSynced)}</strong>
                      </div>
                      <div className="button-row">
                        <button
                          className="button primary"
                          onClick={() => void runSync(true)}
                          disabled={syncing}
                        >
                          {syncing ? 'Syncing…' : 'Sync now'}
                        </button>
                        <button className="button ghost" onClick={disconnect}>
                          Sign out
                        </button>
                      </div>
                      <p className="helper">
                        Signing out locks this browser. It keeps downloaded entries and pending
                        changes on this device.
                      </p>
                    </>
                  )}
                </section>
                <section className="settings-card">
                  <span className="eyebrow">OWN YOUR DATA</span>
                  <h2>Backup & restore</h2>
                  <p>
                    Download a JSON copy of entries, reviews, and change history. Import merges by
                    change ID.
                  </p>
                  <div className="button-row">
                    <button className="button secondary" onClick={exportData}>
                      Export JSON
                    </button>
                    <button className="button ghost" onClick={() => fileInput.current?.click()}>
                      Import JSON
                    </button>
                    <input
                      ref={fileInput}
                      type="file"
                      accept=".json,application/json"
                      hidden
                      onChange={(event) => void importData(event.target.files?.[0])}
                    />
                  </div>
                  <p className="helper">
                    Keep an independent backup. Browser storage can be cleared by the device.
                  </p>
                </section>
                <PronunciationSettings />
                <WidgetSettings />
                <WidgetSettings search />
              </div>
              <section className="conflicts-section">
                <div className="section-heading">
                  <div>
                    <span className="eyebrow">NEEDS YOUR CHOICE</span>
                    <h2>Conflicts</h2>
                  </div>
                  <span className="muted small">{library.conflicts.length} unresolved</span>
                </div>
                {library.conflicts.length ? (
                  library.conflicts.map((conflict) => (
                    <div className="conflict" key={conflict.entryId}>
                      <p>
                        Two devices changed the same entry. Choose which version to keep; all
                        versions stay in the backup history.
                      </p>
                      <div className="conflict-versions">
                        {conflict.versions.map((version) => (
                          <div className="conflict-version" key={version.id}>
                            <span className="type-label">
                              {version.value ? 'Edited entry' : 'Deleted entry'}
                            </span>
                            <h3>{version.value?.text || 'Deleted'}</h3>
                            <p>{version.value?.meaningZh || 'No Chinese meaning'}</p>
                            <small>{dateLabel(version.at)}</small>
                            <button
                              className="button secondary"
                              onClick={() =>
                                void resolveConflict(conflict.entryId, conflict.versions, version)
                              }
                            >
                              Keep this version
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="muted">No conflicting edits.</p>
                )}
              </section>
              <section className="privacy-note">
                <strong>About privacy</strong>
                <p>
                  {!localPreview &&
                    'Your private server stores your entries, review history and saved reading context. '}
                  This browser keeps an unencrypted local copy for offline edits. Use a trusted
                  device and a screen lock. AI lookups, explanations and translations use your
                  selected provider.
                </p>
              </section>
            </>
          )}
        </div>
      </main>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        {(
          [
            ['lookup', '✦', 'Home'],
            ['library', '▤', 'Library'],
            ['revisit', '↺', 'Revisit'],
            ['review', '◷', 'Review'],
            ['settings', '⚙', 'Settings'],
          ] as const
        ).map(([name, icon, label]) => (
          <button
            key={name}
            className={page === name ? 'active' : ''}
            onClick={() => {
              setPage(name)
              setEditor(null)
            }}
          >
            <span>{icon}</span>
            <small>{label}</small>
          </button>
        ))}
      </nav>
      {editor && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEditor(null)
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={editor.entry ? 'Edit entry' : 'New entry'}
          >
            <EntryEditor
              entry={editor.entry}
              initialText={editor.initialText}
              onSave={saveEntry}
              onCancel={() => setEditor(null)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
