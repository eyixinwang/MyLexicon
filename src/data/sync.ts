import { parseOperations } from '../domain/validation'
import type { Operation } from '../domain/model'
import { post } from './api'
import {
  commitPage,
  getBoundSubject,
  getPendingOperations,
  setLastSyncedAt,
  syncCursor,
} from './storage'

export async function syncLibrary(subject: string, signal: AbortSignal) {
  if ((await getBoundSubject()) !== subject)
    throw new Error('This browser is linked to another account.')
  let reset = false
  let pending = await getPendingOperations()
  let offset = 0
  const encoder = new TextEncoder()
  while (true) {
    signal.throwIfAborted()
    const cursor = await syncCursor()
    const batch: Operation[] = []
    let bytes = 0
    for (let i = offset; i < pending.length && batch.length < 100; i++) {
      bytes += encoder.encode(JSON.stringify(pending[i])).length
      if (bytes > 1_500_000 && batch.length) break
      batch.push(pending[i])
    }
    const page = await post<{ reset?: boolean; cursor: string; more: boolean }>(
      'sync',
      { subject, cursor, operations: batch },
      AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    )
    signal.throwIfAborted()
    if (page.reset) {
      if (!cursor || reset) throw new Error('Server history changed again. Please retry sync.')
      if (await commitPage(cursor, [], null)) {
        reset = true
        pending = await getPendingOperations()
        offset = 0
      }
      continue
    }
    const operations = parseOperations(page)
    if (
      typeof page.cursor !== 'string' ||
      typeof page.more !== 'boolean' ||
      (page.more && (!operations.length || page.cursor === cursor))
    )
      throw new Error('Invalid sync response.')
    if (!(await commitPage(cursor, batch, { operations, cursor: page.cursor }))) continue
    offset += batch.length
    if (!page.more && offset === pending.length) break
  }
  await setLastSyncedAt(new Date().toISOString())
}
