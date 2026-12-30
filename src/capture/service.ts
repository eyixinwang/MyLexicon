import {
  newEntryOperation,
  deriveLibrary,
  needsExplanation,
  type EntryData,
  type EntryOperation,
  type Operation,
  type EntryView,
} from '../domain/model'
import { isEntryData } from '../domain/validation'
import { parseCaptureRequest, type CaptureInput, type CapturePreview } from './protocol'
import { enrichCapture, findCapture, rawCapture } from './entries'
import type { LookupPreview } from '../ai/chatgpt/preview'
import { savedVoice } from '../audio/pronunciation'

// Voice identifiers are browser preferences, never part of a saved entry.
const voicePreferences = () => ({
  'en-GB': savedVoice('en-GB'),
  'en-US': savedVoice('en-US'),
})

export type CaptureMutation = (operations: Operation[]) => EntryOperation | undefined
interface Dependencies {
  state: () => { ready: boolean; locked: boolean; deviceId: string }
  aiReady?: () => Promise<boolean>
  operations: () => Promise<Operation[]>
  translate: (text: string, signal: AbortSignal, show: (text: string) => void) => Promise<string>
  generate: (
    input: CaptureInput,
    signal: AbortSignal,
    preview?: (value: LookupPreview) => void,
  ) => Promise<EntryData>
  commit: (plan: CaptureMutation) => Promise<void>
  changed: () => Promise<void>
}
const savedInfo = (entry: EntryView) => ({
  entryId: entry.id,
  collection: entry.data.collection ?? 'library',
})
interface Preview {
  data: EntryData
  expiresAt: number
  undo?: EntryOperation
  operation?: EntryOperation
  saving?: Promise<unknown>
  saved?: ReturnType<typeof savedInfo>
  original?: EntryView
}

export function createCaptureService(deps: Dependencies) {
  const previews = new Map<string, Preview>()
  const requests = new Map<string, AbortController>()
  let disposed = false
  function available() {
    const state = deps.state()
    if (disposed || !state.ready || !state.deviceId)
      throw new Error('MyLexicon is still opening. Try again shortly.')
    if (state.locked) throw new Error('Open MyLexicon and unlock the local library first.')
    return state
  }
  async function quick(input: CaptureInput, id: string) {
    const data = rawCapture(input)
    const opId = 'q.' + id
    let undo: EntryOperation | undefined
    let saved: ReturnType<typeof savedInfo> | undefined
    await deps.commit((ops) => {
      const { deviceId } = available()
      const library = deriveLibrary(ops)
      const replay = ops.find((op) => op.id === opId)
      if (replay) {
        const entry = library.entries.find((e) => e.id === replay.entryId)
        if (
          !entry ||
          entry.data.capture?.text !== input.text ||
          entry.data.capture.context !== input.context ||
          entry.data.capture.url !== input.url
        )
          throw new Error('This save has already changed. Check Revisit.')
        saved = savedInfo(entry)
        return
      }
      const existing = findCapture(library, input)
      if (existing && (!existing.data.capture || existing.data.collection !== 'revisit')) {
        saved = savedInfo(existing)
        return
      }
      const value = existing
        ? { ...existing.data, encounters: (existing.data.encounters ?? 1) + 1 }
        : data
      const entryId = existing?.id ?? crypto.randomUUID()
      const op = {
        ...newEntryOperation(entryId, existing ? [existing.revision] : [], value, deviceId),
        id: opId,
      }
      saved = { entryId, collection: 'revisit' }
      undo = newEntryOperation(entryId, [opId], existing?.data ?? null, deviceId)
      return op
    })
    if (!undo) return { saved, existing: true }
    const token = crypto.randomUUID()
    previews.set(token, { data, undo, expiresAt: Date.now() + 30_000, saved })
    void deps.changed().catch(() => undefined)
    return { token, saved, repeated: !!undo.value }
  }
  async function handle(
    raw: unknown,
    onPreview?: (value: CapturePreview) => void,
  ): Promise<unknown> {
    const request = parseCaptureRequest(raw)
    if (request.action === 'ping') {
      const { ready, locked, deviceId } = deps.state()
      return {
        ready: ready && !!deviceId,
        locked,
        version: 2,
        canTranslate: true,
        aiReady: !locked && ready && !!(await deps.aiReady?.()),
      }
    }
    if (request.action === 'cancel') {
      requests.get(request.requestId)?.abort()
      return { cancelled: true }
    }
    if (request.action === 'discard') {
      const preview = previews.get(request.token)
      if (!preview?.saving) previews.delete(request.token)
      return { discarded: true }
    }
    available()
    for (const [token, preview] of previews)
      if (preview.expiresAt <= Date.now() && !preview.saving) previews.delete(token)
    if (request.action === 'quick') return quick(request.input, request.requestId)
    if (request.action === 'explain' || request.action === 'translate') {
      if (requests.size >= 3 || requests.has(request.requestId))
        throw new Error('Another request is running. Wait or close it first.')
      const controller = new AbortController()
      requests.set(request.requestId, controller)
      const timeout = setTimeout(() => controller.abort(), 65000)
      try {
        if (request.action === 'translate') {
          // Send the first words immediately, then limit cross-tab messages for long passages.
          let nextUpdate = 0
          const translation = await deps.translate(request.text, controller.signal, (text) => {
            const now = performance.now()
            if (now < nextUpdate || controller.signal.aborted || disposed || deps.state().locked)
              return
            nextUpdate = now + 60
            onPreview?.({ translation: text })
          })
          controller.signal.throwIfAborted()
          available()
          return { translation }
        }
        const existing = findCapture(deriveLibrary(await deps.operations()), request.input)
        available()
        controller.signal.throwIfAborted()
        const reused = !!existing?.data.meaningZh.trim()
        const generated = reused
          ? existing!.data
          : await deps.generate(
              request.input,
              controller.signal,
              onPreview &&
                ((value) => {
                  if (!controller.signal.aborted && !disposed && !deps.state().locked)
                    onPreview(value)
                }),
            )
        if (controller.signal.aborted)
          throw new Error('Explanation cancelled or timed out. Nothing was saved.')
        available()
        if (!isEntryData(generated) || !generated.meaningZh.trim())
          throw new Error('The explanation is invalid. Nothing was saved.')
        const original = existing && needsExplanation(existing.data) ? existing : undefined
        const data = reused
          ? generated
          : enrichCapture(original?.data ?? rawCapture(request.input), generated)
        if (!isEntryData(data)) throw new Error('Invalid capture.')
        const saved = existing && !original ? savedInfo(existing) : undefined
        const token = crypto.randomUUID()
        if (previews.size >= 60)
          throw new Error('Close some previews before looking up more expressions.')
        previews.set(token, { data, expiresAt: Date.now() + 30 * 60_000, saved, original })
        // Keep personal annotations and provider metadata inside the service tab.
        const visible = { ...data, source: undefined, tags: [], notes: existing ? '' : data.notes }
        return {
          token,
          data: visible,
          saved,
          reused,
          updating: !!original,
          voices: voicePreferences(),
        }
      } finally {
        clearTimeout(timeout)
        requests.delete(request.requestId)
      }
    }
    if (!('token' in request)) throw new Error('Invalid capture request.')
    const preview = previews.get(request.token)
    if (!preview)
      throw new Error('This preview expired. Check Revisit or look up the selection again.')
    if (request.action === 'voices') return voicePreferences()
    if (request.action === 'undo') {
      const undo = preview.undo
      if (!undo || !preview.saved) throw new Error('Undo is unavailable.')
      await deps.commit((ops) => {
        available()
        if (ops.some((op) => op.id === undo.id)) return
        if (
          !deriveLibrary(ops).entries.some(
            (e) => e.id === undo.entryId && e.revision === undo.parents[0],
          )
        )
          throw new Error('The capture has changed. Check Revisit before removing it.')
        return undo
      })
      void deps.changed().catch(() => undefined)
      return { undone: true }
    }
    if (preview.saved) return preview.saved
    if (preview.saving) return preview.saving
    preview.saving = (async () => {
      let result: ReturnType<typeof savedInfo> | undefined
      await deps.commit((ops) => {
        const { deviceId } = available()
        const existing = findCapture(deriveLibrary(ops), preview.data.capture!)
        if (preview.operation && ops.some((op) => op.id === preview.operation!.id)) {
          if (!existing || existing.id !== preview.operation.entryId)
            throw new Error('This capture has changed. Check Revisit.')
          result = savedInfo(existing)
          return
        }
        if (preview.original && existing?.revision !== preview.original.revision)
          throw new Error('The capture changed. Look it up again.')
        if (existing && !needsExplanation(existing.data)) {
          result = savedInfo(existing)
          return
        }
        const value = existing ? enrichCapture(existing.data, preview.data) : preview.data
        if (preview.operation && preview.operation.parents[0] !== existing?.revision)
          throw new Error('The capture changed. Look it up again.')
        const op = (preview.operation ??= newEntryOperation(
          existing?.id ?? crypto.randomUUID(),
          existing ? [existing.revision] : [],
          value,
          deviceId,
        ))
        result = { entryId: op.entryId, collection: 'revisit' }
        return op
      })
      preview.saved = result
      await deps.changed().catch(() => undefined)
      return result
    })().finally(() => {
      preview.saving = undefined
    })
    return preview.saving
  }
  const cleanup = setInterval(() => {
    for (const [id, p] of previews) if (!p.saving && p.expiresAt <= Date.now()) previews.delete(id)
  }, 60_000)
  return {
    handle,
    dispose() {
      disposed = true
      clearInterval(cleanup)
      for (const c of requests.values()) c.abort()
      previews.clear()
    },
  }
}
