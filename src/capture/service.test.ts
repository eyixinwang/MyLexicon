import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  emptyEntry,
  deriveLibrary,
  newEntryOperation,
  isRevisitEntry,
  type EntryData,
  type EntryOperation,
} from '../domain/model'
import { isEntryData, parseOperations } from '../domain/validation'
import { createCaptureService } from './service'
import { parseCaptureRequest } from './protocol'
import { readingEntry } from '../ai/entry'
import { resolveQuery } from '../ai/lookup'
import { selectVoice } from '../audio/pronunciation'

const input = {
  text: 'take issue with',
  context: 'I take issue with that claim.',
  url: 'https://example.com/article#paragraph',
  title: 'An article',
}
const answer: EntryData = {
  ...emptyEntry(),
  text: input.text,
  kind: 'phrase' as const,
  meaningZh: '对某事提出异议',
  usage: 'take issue with + 名词',
}
function fixture() {
  let locked = false
  const ops: EntryOperation[] = []
  const translate = vi.fn<Parameters<typeof createCaptureService>[0]['translate']>(
    async (_text, _signal, show) => {
      show('请')
      return '请稍候。'
    },
  )
  const generate = vi.fn<Parameters<typeof createCaptureService>[0]['generate']>(async () => answer)
  const persist = vi.fn(async (op: EntryOperation) => {
    if (!ops.some((item) => item.id === op.id)) ops.push(op)
  })
  const changed = vi.fn(async () => {})
  const operations = vi.fn(async () => [...ops])
  const service = createCaptureService({
    state: () => ({ ready: true, locked, deviceId: 'test-device' }),
    operations,
    generate,
    translate,
    commit: async (plan) => {
      const op = plan([...ops])
      if (op) await persist(op)
    },
    changed,
  })
  async function explain(requestId: string = crypto.randomUUID(), fields = {}) {
    return (await service.handle({
      action: 'explain',
      requestId,
      input: { ...input, ...fields },
    })) as { token: string; data: EntryData; saved?: unknown }
  }
  return {
    service,
    operations,
    ops,
    generate,
    translate,
    persist,
    changed,
    explain,
    quick: async (requestId: string, fields = {}) =>
      (await service.handle({ action: 'quick', requestId, input: { ...input, ...fields } })) as {
        token?: string
        saved: { entryId: string }
      },
    lock: () => {
      locked = true
    },
  }
}
afterEach(() => vi.useRealTimers())

describe('browser capture lifecycle', () => {
  it('shares current voice choices with active previews without saving them to entries', async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
    })
    const f = fixture()
    try {
      selectVoice('en-GB', 'british-choice')
      selectVoice('en-US', 'american-choice')
      const preview = await f.explain()
      expect(preview).toMatchObject({
        voices: { 'en-GB': 'british-choice', 'en-US': 'american-choice' },
      })
      await f.service.handle({ action: 'save', token: preview.token })
      expect(JSON.stringify(f.ops)).not.toContain('-choice')
      selectVoice('en-US', '')
      const request = { action: 'voices', token: preview.token }
      await expect(f.service.handle(request)).resolves.toEqual({
        'en-GB': 'british-choice',
        'en-US': '',
      })
      const reused = await f.explain()
      expect(reused).toMatchObject({
        reused: true,
        voices: { 'en-GB': 'british-choice', 'en-US': '' },
      })
      expect(f.generate).toHaveBeenCalledOnce()
      await f.service.handle({ action: 'discard', token: preview.token })
      await expect(f.service.handle(request)).rejects.toThrow('expired')
      f.lock()
      await expect(f.service.handle({ action: 'voices', token: reused.token })).rejects.toThrow(
        'unlock',
      )
    } finally {
      f.service.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('saves without AI, deduplicates retries, counts encounters and undoes the latest change only', async () => {
    const f = fixture()
    const a = await f.quick('first')
    await f.quick('first')
    const b = await f.quick('second')
    expect(a.saved).toEqual(b.saved)
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.ops).toHaveLength(2)
    expect(deriveLibrary(f.ops).entries[0].data).toMatchObject({
      encounters: 2,
      meaningZh: '',
      practiceEnabled: false,
    })
    await expect(f.service.handle({ action: 'undo', token: a.token })).rejects.toThrow('changed')
    await f.service.handle({ action: 'undo', token: b.token })
    await f.service.handle({ action: 'undo', token: b.token })
    expect(deriveLibrary(f.ops).entries[0].data.encounters).toBe(1)
    const other = await f.quick('other', { url: 'https://other.test/path?secret=1' })
    expect(deriveLibrary(f.ops).entries).toHaveLength(2)
    await f.service.handle({ action: 'undo', token: other.token })
    expect(deriveLibrary(f.ops).entries).toHaveLength(1)
  })
  it('keeps a raw selection out of lookup results and refuses stale edits or late undo', async () => {
    const f = fixture()
    const a = await f.quick('raw')
    const lookup = await resolveQuery(input.text, f.ops, async () => answer)
    expect(lookup.source).toBe('generated')
    const draft = await f.explain()
    const current = deriveLibrary(f.ops).entries[0]
    f.ops.push(
      newEntryOperation(
        current.id,
        [current.revision],
        { ...current.data, notes: 'private', tags: ['own'] },
        'other',
      ),
    )
    await expect(f.service.handle({ action: 'save', token: draft.token })).rejects.toThrow(
      'changed',
    )
    await expect(f.service.handle({ action: 'undo', token: a.token })).rejects.toThrow('changed')
    const fresh = await f.explain()
    expect(fresh.data.notes).toBe('')
    expect(fresh.data.tags).toEqual([])
    await f.service.handle({ action: 'save', token: fresh.token })
    expect(deriveLibrary(f.ops).entries).toMatchObject([
      { id: current.id, data: { notes: 'private', tags: ['own'], meaningZh: answer.meaningZh } },
    ])
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31000)
    await expect(f.service.handle({ action: 'undo', token: a.token })).rejects.toThrow('expired')
  })
  it('keeps a translated selection and its English answer together, even with no source URL', async () => {
    const f = fixture()
    const text = '对……提出异议'
    const selection = { text, url: '' }
    const saved = await f.quick('pasted', selection)
    expect(readingEntry(answer, text, { context: '' }).text).toBe(answer.text)
    expect(readingEntry(answer, 'exact wording', { context: '' }).text).toBe('exact wording')
    const draft = await f.explain('translate', selection)
    await f.service.handle({ action: 'save', token: draft.token })
    const view = deriveLibrary(parseOperations({ schemaVersion: 1, operations: f.ops }))
    expect(view.entries).toMatchObject([
      {
        id: saved.saved.entryId,
        data: {
          text: answer.text,
          meaningZh: answer.meaningZh,
          capture: { text, url: '', title: '', context: '' },
        },
      },
    ])
    expect((await f.explain('again', selection)).saved).toEqual(saved.saved)
    expect(f.generate).toHaveBeenCalledOnce()
  })
  it('does not save a streamed preview when the final response fails', async () => {
    const f = fixture()
    const show = vi.fn()
    f.generate.mockImplementationOnce(async (_input, _signal, preview) => {
      preview?.({ text: input.text, meaningZh: '预览' })
      throw new Error('interrupted')
    })
    await expect(
      f.service.handle({ action: 'explain', input, requestId: 'test' }, show),
    ).rejects.toThrow('interrupted')
    expect(show).toHaveBeenCalledWith({ text: input.text, meaningZh: '预览' })
    expect(f.ops).toEqual([])
    f.lock()
    expect(await f.service.handle({ action: 'ping' })).toEqual({
      ready: true,
      locked: true,
      version: 2,
      canTranslate: true,
      aiReady: false,
    })
    await expect(f.quick('locked')).rejects.toThrow('unlock')
  })
  it('keeps explanations temporary, saves only by preview token, and preserves the actual selection and source', async () => {
    const f = fixture()
    const preview = await f.explain()
    expect(f.ops).toHaveLength(0)
    expect(f.generate).toHaveBeenCalledWith(
      expect.objectContaining({ context: input.context }),
      expect.any(AbortSignal),
      undefined,
    )
    expect(preview.data.capture?.url).toBe('https://example.com/article')
    expect(preview.data.text).toBe(input.text)
    expect(preview.data.context).toBe(input.context)
    await f.service.handle({ action: 'save', token: preview.token, data: { text: 'injected' } })
    expect(f.ops).toHaveLength(1)
    expect(f.ops[0].value).toMatchObject({
      text: input.text,
      collection: 'revisit',
      practiceEnabled: false,
    })
    expect(f.changed).toHaveBeenCalledOnce()
    const restored = parseOperations(
      JSON.parse(JSON.stringify({ schemaVersion: 1, operations: f.ops })),
    )
    expect(deriveLibrary(restored).entries[0].data.capture).toEqual(preview.data.capture)
  })
  it('deduplicates repeated saves, simultaneous identical previews, and a failed write retry', async () => {
    const f = fixture()
    const a = await f.explain()
    const b = await f.explain()
    f.persist.mockRejectedValueOnce(new Error('disk failure'))
    await expect(f.service.handle({ action: 'save', token: a.token })).rejects.toThrow(
      'disk failure',
    )
    await Promise.all(
      [a, a, b].map((preview) => f.service.handle({ action: 'save', token: preview.token })),
    )
    expect(f.ops).toHaveLength(1)
    expect(f.persist.mock.calls[0][0].id).toBe(f.persist.mock.calls[1][0].id)
  })
  it('reuses the same contextual entry offline, never demotes Library, and retains different senses', async () => {
    const f = fixture()
    f.ops.push(
      newEntryOperation('existing', [], { ...answer, context: input.context }, 'test-device'),
    )
    const existing = await f.explain()
    expect(existing.saved).toEqual({ entryId: 'existing', collection: 'library' })
    expect(f.generate).not.toHaveBeenCalled()
    await f.service.handle({ action: 'save', token: existing.token })
    expect(f.persist).not.toHaveBeenCalled()
    const different = await f.explain(crypto.randomUUID(), {
      context: 'They take issue with my interpretation.',
    })
    await f.service.handle({ action: 'save', token: different.token })
    expect(f.ops).toHaveLength(2)
    expect(f.ops[0].value?.collection).toBeUndefined()
  })
  it('discarded and expired previews cannot be saved', async () => {
    const f = fixture()
    const preview = await f.explain()
    await f.service.handle({ action: 'discard', token: preview.token })
    await expect(f.service.handle({ action: 'save', token: preview.token })).rejects.toThrow(
      'expired',
    )
    const later = await f.explain()
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31 * 60_000)
    await expect(f.service.handle({ action: 'save', token: later.token })).rejects.toThrow(
      'expired',
    )
    expect(f.ops).toHaveLength(0)
  })
  it('requires conflict resolution before using a saved contextual sense', async () => {
    const f = fixture()
    const first = newEntryOperation(
      'conflicted',
      [],
      { ...answer, context: input.context },
      'test-device',
    )
    const other = newEntryOperation(
      'conflicted',
      [],
      { ...answer, context: input.context, notes: 'Other version' },
      'other-device',
    )
    f.ops.push(first, other)
    await expect(f.explain()).rejects.toThrow('sync conflict')
    expect(f.generate).not.toHaveBeenCalled()
    expect(f.persist).not.toHaveBeenCalled()
  })
  it('blocks locked access and cancels an in-flight explanation without creating an entry', async () => {
    const f = fixture()
    let release!: (data: EntryData) => void
    f.generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const pending = f.explain('pending')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await f.service.handle({ action: 'cancel', requestId: 'pending' })
    release(answer)
    await expect(pending).rejects.toThrow('cancelled')
    expect(f.ops).toHaveLength(0)
    f.lock()
    await expect(f.explain()).rejects.toThrow('unlock')
  })
  it('rejects a late response after locking, invalid answers, and forged or unknown save tokens', async () => {
    const f = fixture()
    f.generate.mockImplementationOnce(async () => {
      f.lock()
      return answer
    })
    await expect(f.explain()).rejects.toThrow('unlock')
    const bad = fixture()
    bad.generate.mockResolvedValueOnce({ ...answer, meaningZh: 123 } as unknown as typeof answer)
    await expect(bad.explain()).rejects.toThrow('invalid')
    await expect(bad.service.handle({ action: 'save', token: 'unknown' })).rejects.toThrow(
      'expired',
    )
    expect(bad.ops).toHaveLength(0)
  })
  it('promotes a Revisit entry using the normal revision chain and preserves old backups', async () => {
    const f = fixture()
    const preview = await f.explain()
    await f.service.handle({ action: 'save', token: preview.token })
    const entry = deriveLibrary(f.ops).entries[0]
    expect(isRevisitEntry(entry.data)).toBe(true)
    const promoted = newEntryOperation(
      entry.id,
      [entry.revision],
      { ...entry.data, collection: 'library', practiceEnabled: true },
      'test-device',
    )
    const restored = parseOperations({ schemaVersion: 1, operations: [...f.ops, promoted] })
    expect(deriveLibrary(restored).entries).toHaveLength(1)
    expect(isRevisitEntry(deriveLibrary(restored).entries[0].data)).toBe(false)
    expect(deriveLibrary(restored).entries[0].data.practiceEnabled).toBe(true)
    expect(isEntryData(emptyEntry())).toBe(true)
    for (const url of ['javascript:alert(1)', 'https://', 'https://user:pass@example.com'])
      expect(isEntryData({ ...preview.data, capture: { ...preview.data.capture, url } })).toBe(
        false,
      )
    expect(isEntryData({ ...preview.data, collection: 'unknown' })).toBe(false)
  })
  it('validates every external boundary before contacting AI', () => {
    for (const fields of [
      { text: ' ' },
      { text: 'x'.repeat(5001) },
      { context: 'x'.repeat(5001) },
      { url: 'javascript:alert(1)' },
      { url: 'https://user:pass@example.com' },
      { title: 'x'.repeat(501) },
    ])
      expect(() =>
        parseCaptureRequest({
          action: 'explain',
          requestId: 'valid',
          input: { ...input, ...fields },
        }),
      ).toThrow()
    expect(() => parseCaptureRequest({ action: 'save', token: '<script>' })).toThrow()
  })
})

it('translates only the requested passage without reading the library or creating a save token', async () => {
  const f = fixture()
  const show = vi.fn()
  const request = { action: 'translate', requestId: 'plain', text: ' Please wait. ', input }
  expect(parseCaptureRequest(request)).toEqual({
    action: 'translate',
    requestId: 'plain',
    text: 'Please wait.',
  })
  expect(await f.service.handle(request, show)).toEqual({ translation: '请稍候。' })
  expect(show).toHaveBeenCalledWith({ translation: '请' })
  expect(f.operations).not.toHaveBeenCalled()
  expect(f.generate).not.toHaveBeenCalled()
  expect(f.persist).not.toHaveBeenCalled()
  expect(f.changed).not.toHaveBeenCalled()
  for (const text of ['  ', 'a'.repeat(5001), null])
    expect(() => parseCaptureRequest({ ...request, text })).toThrow()
  f.lock()
  await expect(f.service.handle(request)).rejects.toThrow('unlock')
  expect(f.translate).toHaveBeenCalledTimes(1)
})

it('cancels extension translation and ignores late stream updates', async () => {
  const f = fixture()
  const show = vi.fn()
  f.translate.mockImplementationOnce(async (_text, signal, preview) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    preview('迟到的结果')
    return '迟到的结果'
  })
  const task = f.service.handle(
    { action: 'translate', requestId: 'cancel-me', text: 'cancel' },
    show,
  )
  await f.service.handle({ action: 'cancel', requestId: 'cancel-me' })
  await expect(task).rejects.toThrow()
  expect(show).not.toHaveBeenCalled()
})
