import { isProvider, type Provider, type AIProfile } from '../ai/providerConfig'
import { unwrap, openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { deriveLibrary, type LibraryView, type Operation } from '../domain/model'
import { isOperation } from '../domain/validation'
import { planSentenceVersionRepairs } from '../domain/sentenceVersions'

interface StoredOperation {
  id: string
  op: Operation
  synced?: boolean
}

interface LexiconDB extends DBSchema {
  operations: { key: string; value: StoredOperation }
  meta: { key: string; value: string }
}

let database: Promise<IDBPDatabase<LexiconDB>> | undefined
function notifyChanged() {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return
  const channel = new BroadcastChannel('mylexicon-changes')
  channel.postMessage('changed')
  channel.close()
}
export function subscribeToChanges(callback: () => void): () => void {
  if (!('BroadcastChannel' in window)) return () => {}
  const channel = new BroadcastChannel('mylexicon-changes')
  channel.onmessage = callback
  return () => channel.close()
}
function db() {
  database ??= openDB<LexiconDB>('mylexicon-v1', 2, {
    upgrade(store, version, _, transaction) {
      if (!version) {
        store.createObjectStore('operations', { keyPath: 'id' })
        store.createObjectStore('meta')
      } else {
        const old = unwrap(store)
        if (old.objectStoreNames.contains('seenFiles')) old.deleteObjectStore('seenFiles')
        const meta = transaction.objectStore('meta')
        for (const name of ['lastSyncedAt', 'chatgptHost', 'chatgptClients']) void meta.delete(name)
      }
    },
  })
  return database
}

export async function getDeviceId(): Promise<string> {
  const tx = (await db()).transaction('meta', 'readwrite')
  let id = await tx.store.get('deviceId')
  if (!id) {
    id = crypto.randomUUID()
    await tx.store.put(id, 'deviceId')
  }
  await tx.done
  return id
}

export async function getBoundSubject(): Promise<string | undefined> {
  return (await db()).get('meta', 'googleSubject')
}

export async function bindSubject(subject: string): Promise<void> {
  const store = await db()
  const tx = store.transaction('meta', 'readwrite')
  const existing = await tx.store.get('googleSubject')
  if (existing && existing !== subject) {
    throw new Error(
      'This device is linked to another Google account. Export its data before changing accounts.',
    )
  }
  await tx.store.put(subject, 'googleSubject')
  await tx.done
}

export async function getOperations(): Promise<Operation[]> {
  return (await (await db()).getAll('operations')).map((item) => item.op)
}

// The log is append-only, including edits and deletions. Sync can change
// the synced flag in place, but never the contents of an existing operation.
export async function lookupLibrary(library: LibraryView, operationCount: number) {
  if ((await (await db()).count('operations')) === operationCount) return library
  return deriveLibrary(await getOperations())
}

export async function getPendingOperations(): Promise<Operation[]> {
  return (await (await db()).getAll('operations'))
    .filter((item) => !item.synced)
    .map((item) => item.op)
}

export async function repairSentenceVersions(): Promise<number> {
  const store = await db()
  // Read and append in one transaction: simultaneous tabs cannot create sibling repairs.
  const tx = store.transaction(['operations', 'meta'], 'readwrite')
  const operationStore = tx.objectStore('operations')
  const records = await operationStore.getAll()
  const deviceId = (await tx.objectStore('meta').get('deviceId')) ?? crypto.randomUUID()
  const repairs = planSentenceVersionRepairs(
    records.map((record) => record.op),
    deviceId,
  )
  if (repairs.length) {
    await tx.objectStore('meta').put(deviceId, 'deviceId')
    for (const op of repairs) await operationStore.add({ id: op.id, op, synced: false })
  }
  await tx.done
  if (repairs.length) notifyChanged()
  return repairs.length
}

export async function addLocalOperation(op: Operation): Promise<void> {
  await (await db()).add('operations', { id: op.id, op, synced: false })
  notifyChanged()
}

// Serialize capture, enrichment and undo against edits from other tabs.
export async function commitCapture(plan: import('../capture/service').CaptureMutation) {
  const tx = (await db()).transaction('operations', 'readwrite')
  const op = plan((await tx.store.getAll()).map((item) => item.op))
  if (op && !isOperation(op)) throw new Error('Invalid capture. Nothing was saved.')
  if (op) await tx.store.add({ id: op.id, op, synced: false })
  await tx.done
  if (op) notifyChanged()
}

export async function addImportedOperations(ops: Operation[]): Promise<number> {
  const store = await db()
  // Check the entire import before opening a write transaction so a duplicate
  // ID with different content cannot leave a partially imported library.
  const existing = await Promise.all(ops.map((op) => store.get('operations', op.id)))
  for (let index = 0; index < ops.length; index++) {
    const previous = existing[index]
    if (previous && JSON.stringify(previous.op) !== JSON.stringify(ops[index])) {
      throw new Error('The data file reuses an ID for different content.')
    }
  }
  const tx = store.transaction('operations', 'readwrite')
  let added = 0
  for (let index = 0; index < ops.length; index++) {
    if (!existing[index]) {
      const op = ops[index]
      await tx.store.add({ id: op.id, op, synced: false })
      added++
    }
  }
  await tx.done
  if (added) notifyChanged()
  return added
}

export async function syncCursor() {
  return (await (await db()).get('meta', 'cursor')) ?? ''
}

// Never advance past a partial write. Another tab may have synced since the request began.
export async function commitPage(
  cursor: string,
  sent: Operation[],
  page: { operations: Operation[]; cursor: string } | null,
) {
  const tx = (await db()).transaction(['operations', 'meta'], 'readwrite')
  const changes = tx.objectStore('operations'),
    meta = tx.objectStore('meta')
  if (((await meta.get('cursor')) ?? '') !== cursor) {
    await tx.done
    return false
  }
  let added = false
  if (!page) {
    // The remote database was restored. Reconcile the full log using immutable IDs.
    for (const record of await changes.getAll()) await changes.put({ ...record, synced: false })
    await meta.delete('cursor')
    await meta.delete('lastSyncedAt')
  } else {
    for (const op of [...sent, ...page.operations]) {
      const previous = await changes.get(op.id)
      if (previous && JSON.stringify(previous.op) !== JSON.stringify(op)) {
        tx.abort()
        await tx.done.catch(() => undefined)
        throw new Error('A remote change ID contains different content. Sync stopped.')
      }
      if (!previous) added = true
      if (!previous?.synced) await changes.put({ id: op.id, op, synced: true })
    }
    await meta.put(page.cursor, 'cursor')
  }
  await tx.done
  if (added) notifyChanged()
  return true
}

export async function getLastSyncedAt(): Promise<string | undefined> {
  return (await db()).get('meta', 'lastSyncedAt')
}

export async function setLastSyncedAt(at: string): Promise<void> {
  await (await db()).put('meta', at, 'lastSyncedAt')
}

const keys = new Map<Provider, string>()
export function forgetKeys() {
  keys.clear()
}
const modelSlot = (provider: Provider) => provider + 'Model'
const extensionSlot = (provider: Provider) => provider + 'ExtensionModel'

// Model preferences persist locally. Optional API keys exist only in this tab.
export async function readAIProfile(select?: Provider): Promise<AIProfile> {
  const tx = (await db()).transaction('meta', 'readwrite')
  if (select) await tx.store.put(select, 'aiProvider')
  const stored = select ?? (await tx.store.get('aiProvider'))
  const provider = isProvider(stored) ? stored : 'chatgpt'
  const key = keys.get(provider)
  const [model, extensionModel] = await Promise.all([
    tx.store.get(modelSlot(provider)),
    tx.store.get(extensionSlot(provider)),
  ])
  await tx.done
  return {
    provider,
    key: key ?? '',
    model: model ?? '',
    extensionModel: extensionModel ?? '',
  }
}

export async function saveAIKey(provider: Provider, key: string) {
  if (provider === 'chatgpt') throw new Error('ChatGPT uses an interactive sign-in.')
  if (key.trim()) keys.set(provider, key.trim())
  else keys.delete(provider)
}
export async function saveAIModel(provider: Provider, model: string) {
  await (await db()).put('meta', model, modelSlot(provider))
}

export async function saveExtensionModel(provider: Provider, name: string) {
  const store = await db()
  if (name) await store.put('meta', name, extensionSlot(provider))
  else await store.delete('meta', extensionSlot(provider))
}

// A background service tab may have been opened before the user changed Settings.
export async function readExtensionProfile(): Promise<AIProfile> {
  const profile = await readAIProfile()
  return { ...profile, model: profile.extensionModel || profile.model }
}
