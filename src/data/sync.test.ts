import { afterEach, expect, it, vi } from 'vitest'
import {
  IDBFactory,
  IDBRequest,
  IDBDatabase,
  IDBTransaction,
  IDBObjectStore,
  IDBIndex,
  IDBCursor,
} from 'fake-indexeddb'
import { Library } from '../server/database'
import { emptyEntry, newEntryOperation, newReviewOperation, deriveLibrary } from '../domain/model'

const subject = 'my-account'
const entry = (id: string) => newEntryOperation(id, [], { ...emptyEntry(), text: id }, 'laptop')
async function device(previous?: ReturnType<typeof entry>) {
  vi.resetModules()
  for (const [name, api] of Object.entries({
    indexedDB: new IDBFactory(),
    IDBRequest,
    IDBDatabase,
    IDBTransaction,
    IDBObjectStore,
    IDBIndex,
    IDBCursor,
  }))
    vi.stubGlobal(name, api)
  if (previous) {
    const { openDB } = await import('idb')
    const old = await openDB('mylexicon-v1', 1, {
      upgrade(db) {
        db.createObjectStore('operations', { keyPath: 'id' })
        db.createObjectStore('seenFiles')
        db.createObjectStore('meta')
      },
    })
    await old.put('operations', { id: previous.id, op: previous, uploaded: true })
    await old.put('meta', 'yesterday', 'lastSyncedAt')
    old.close()
  }
  const data = await import('./storage')
  const { syncLibrary } = await import('./sync')
  await data.bindSubject(subject)
  return { ...data, sync: (who = subject) => syncLibrary(who, new AbortController().signal) }
}
const dbs: Library[] = []
function server() {
  const db = new Library(':memory:')
  dbs.push(db)
  const request = vi.fn(async (url: string, options: RequestInit) => {
    expect(url).toBe('/api/sync')
    const input = JSON.parse(options.body as string)
    expect(input.subject).toBe(subject)
    return Response.json(db.sync(input))
  })
  vi.stubGlobal('fetch', request)
  return { db, request }
}
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  vi.unstubAllGlobals()
})

it('remembers an extension model per provider and follows the app again after reset', async () => {
  const data = await device()
  await data.saveAIModel('chatgpt', 'main')
  expect((await data.readExtensionProfile()).model).toBe('main')
  await data.saveExtensionModel('chatgpt', 'small')
  await data.saveAIModel('chatgpt', 'new-main')
  expect((await data.readAIProfile()).model).toBe('new-main')
  expect((await data.readExtensionProfile()).model).toBe('small')

  await data.readAIProfile('deepseek')
  await data.saveAIKey('deepseek', 'tab-only')
  expect((await data.readExtensionProfile()).model).toBe('')
  await data.saveExtensionModel('deepseek', 'fast')
  expect(await data.readExtensionProfile()).toMatchObject({ model: 'fast', key: 'tab-only' })
  data.forgetKeys()
  expect(await data.readExtensionProfile()).toMatchObject({ model: 'fast', key: '' })

  await data.readAIProfile('chatgpt')
  vi.resetModules()
  const reloaded = await import('./storage')
  expect(await reloaded.readExtensionProfile()).toMatchObject({
    provider: 'chatgpt',
    model: 'small',
  })
  await reloaded.saveExtensionModel('chatgpt', '')
  expect((await reloaded.readExtensionProfile()).model).toBe('new-main')
  expect(await reloaded.getOperations()).toEqual([])
})

it('sends the chosen extension model for lookups and translations while the app uses its own model', async () => {
  const data = await device()
  await data.readAIProfile('deepseek')
  await data.saveAIKey('deepseek', 'test')
  await data.saveAIModel('deepseek', 'main')
  await data.saveExtensionModel('deepseek', 'light')
  const { lookupAI, translateAI } = await import('../ai/providerClient')
  const models: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    models.push(body.model)
    const content = body.response_format
      ? JSON.stringify({ ...emptyEntry(), text: 'hello', meaningZh: '你好' })
      : '你好'
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
  })
  const signal = new AbortController().signal
  const extension = await data.readExtensionProfile()
  const app = await data.readAIProfile()
  const answer = await lookupAI('hello', extension, signal, { context: 'Hello there.' })
  expect(answer.source?.model).toBe('light')
  await translateAI('hello', extension, signal, vi.fn())
  await lookupAI('hello', app, signal, { context: 'Hello there.' })
  await translateAI('hello', app, signal, vi.fn())
  expect(models).toEqual(['light', 'light', 'main', 'main'])
})

it('serializes concurrent Quick Saves and syncs a single capture with both encounters', async () => {
  server()
  const laptop = await device()
  const { createCaptureService } = await import('../capture/service')
  const service = createCaptureService({
    state: () => ({ deviceId: 'laptop', ready: true, locked: false }),
    operations: laptop.getOperations,
    commit: laptop.commitCapture,
    changed: async () => {},
    translate: async () => {
      throw new Error('unexpected translation')
    },
    generate: async () => {
      throw new Error('unexpected provider call')
    },
  })
  try {
    const input = {
      text: 'flux',
      context: 'Magnetic flux.',
      url: 'https://example.org/?q=private',
      title: 'Physics',
    }
    await Promise.all(
      ['a', 'b', 'a'].map((requestId) => service.handle({ action: 'quick', input, requestId })),
    )
    await laptop.sync()
    const phone = await device()
    await phone.sync()
    const view = deriveLibrary(await phone.getOperations())
    expect(view.conflicts).toHaveLength(0)
    expect(view.entries).toMatchObject([
      {
        data: {
          collection: 'revisit',
          encounters: 2,
          meaningZh: '',
          capture: { url: 'https://example.org/' },
        },
      },
    ])
  } finally {
    service.dispose()
  }
})

it('moves previously uploaded browser entries, pages a large import and round-trips reviews on another device', async () => {
  const old = entry('prior')
  const { request } = server()
  const laptop = await device(old)
  expect(await laptop.getLastSyncedAt()).toBeUndefined()
  expect(await laptop.getPendingOperations()).toEqual([old])
  await laptop.saveAIKey('deepseek', 'private-secret')
  const records = Array.from({ length: 210 }, (_, i) => entry('word-' + i))
  await laptop.addImportedOperations(records)
  await laptop.sync()
  expect(await laptop.getPendingOperations()).toEqual([])
  expect(request.mock.calls).toHaveLength(3)
  expect(JSON.stringify(request.mock.calls)).not.toContain('private-secret')
  const phone = await device()
  await phone.sync()
  expect(await phone.getOperations()).toHaveLength(211)
  await phone.addLocalOperation(newReviewOperation('prior', 3, 'phone'))
  await phone.sync()
  await laptop.sync()
  expect(deriveLibrary(await laptop.getOperations()).reviews).toHaveLength(1)
  expect(await laptop.addImportedOperations(records)).toBe(0)
})
it('does not send another account’s changes and retries an interrupted upload without duplication', async () => {
  const { db, request } = server()
  const local = await device()
  await local.addLocalOperation(entry('one'))
  await expect(local.sync('other')).rejects.toThrow('another account')
  expect(request).not.toHaveBeenCalled()
  request.mockImplementationOnce(async (_, init) => {
    db.sync(JSON.parse(init.body as string))
    throw new TypeError('offline')
  })
  await expect(local.sync()).rejects.toThrow('Cannot reach')
  expect(await local.getPendingOperations()).toHaveLength(1)
  await local.sync()
  expect(db.sync({ cursor: '', operations: [] }).operations).toHaveLength(1)
  expect(await local.getPendingOperations()).toHaveLength(0)
})
it('reconciles after a server restore even when the restored sequence numbers overlap', async () => {
  server()
  const local = await device()
  await local.addLocalOperation(entry('one'))
  await local.sync()
  const { db } = server()
  db.sync({ cursor: '', operations: [entry('two')] })
  await local.sync()
  expect(await local.getOperations()).toHaveLength(2)
  expect(db.sync({ cursor: '', operations: [] }).operations).toHaveLength(2)
})
it('rolls back conflicting batches in both SQLite and IndexedDB without advancing the cursor', async () => {
  const { db } = server()
  const local = await device()
  const a = entry('one'),
    b = entry('two'),
    invalid = { ...a, entryId: 'conflict' }
  await local.addLocalOperation(a)
  await local.sync()
  const cursor = await local.syncCursor()
  expect(() => db.sync({ cursor, operations: [b, invalid] })).toThrow('different content')
  expect(db.sync({ cursor, operations: [] }).operations).toEqual([])
  await expect(
    local.commitPage(cursor, [], { operations: [b, invalid], cursor: 'bad' }),
  ).rejects.toThrow('different content')
  expect(await local.getOperations()).toEqual([a])
  expect(await local.syncCursor()).toBe(cursor)
  expect(await local.commitPage('stale', [], { operations: [b], cursor: 'bad' })).toBe(false)
  expect(() => db.sync({ cursor, operations: [{ type: 'invalid' }] })).toThrow('Invalid')
})
it('preserves concurrent offline edits as two versions rather than overwriting one', async () => {
  server()
  const a = await device()
  const op = entry('shared')
  await a.addLocalOperation(op)
  await a.sync()
  const b = await device()
  await b.sync()
  for (const [client, text] of [
    [a, 'first'],
    [b, 'second'],
  ] as const) {
    await client.addLocalOperation(
      newEntryOperation('shared', [op.id], { ...emptyEntry(), text }, text),
    )
  }
  await a.sync()
  await b.sync()
  await a.sync()
  expect(deriveLibrary(await a.getOperations()).conflicts[0].versions).toHaveLength(2)
})

it('syncs historical API sources without changing the recorded provider', async () => {
  server()
  const laptop = await device()
  for (const provider of ['gemini', 'openai', 'openrouter'] as const) {
    const source = { provider, model: 'old', query: 'hello', generatedAt: '2026-01-01T00:00:00Z' }
    const value = { ...emptyEntry(), text: 'hello', source }
    await laptop.addLocalOperation(newEntryOperation(provider, [], value, 'laptop'))
  }
  await laptop.sync()
  const phone = await device()
  await phone.sync()
  const library = deriveLibrary(await phone.getOperations())
  expect(library.entries.map((e) => e.data.source?.provider).sort()).toEqual([
    'gemini',
    'openai',
    'openrouter',
  ])
})

it('reuses an unchanged lookup snapshot and sees edits and deletions before the UI refreshes', async () => {
  const data = await device()
  const original = entry('original')
  await data.addLocalOperation(original)
  const before = deriveLibrary(await data.getOperations())
  expect(await data.lookupLibrary(before, 1)).toBe(before)
  const edit = newEntryOperation(
    original.entryId,
    [original.id],
    { ...emptyEntry(), text: 'changed' },
    'other-tab',
  )
  await data.addLocalOperation(edit)
  const updated = await data.lookupLibrary(before, 1)
  expect(updated.entries[0].data.text).toBe('changed')
  const deletion = newEntryOperation(original.entryId, [edit.id], null, 'phone')
  await data.commitPage('', [], { operations: [deletion], cursor: 'new' })
  expect((await data.lookupLibrary(updated, 2)).entries).toEqual([])
})
