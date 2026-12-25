import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { parseOperations } from '../domain/validation'
import type { Operation } from '../domain/model'

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export class Library {
  private readonly db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS changes (
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, checkpoint TEXT UNIQUE NOT NULL,
        body TEXT NOT NULL
      ) STRICT;
    `)
  }
  close() {
    this.db.close()
  }
  get(name: string) {
    return this.db.prepare('SELECT value FROM metadata WHERE name=?').get(name)?.value as
      string | undefined
  }
  set(name: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run(name, value)
  }
  pinOwner(subject: string) {
    const previous = this.get('owner')
    if (previous && previous !== subject)
      throw new RequestError(403, 'This library belongs to another account.')
    if (!previous) this.set('owner', subject)
  }
  // Each cursor identifies one committed row, even after restoring an older backup.
  sync(body: Record<string, unknown>) {
    const { cursor, operations } = body
    if (
      typeof cursor !== 'string' ||
      cursor.length > 50 ||
      !Array.isArray(operations) ||
      operations.length > 100
    )
      throw new RequestError(400, 'Invalid sync batch.')
    let changes: Operation[]
    try {
      changes = parseOperations({ schemaVersion: 1, operations })
    } catch {
      throw new RequestError(400, 'Invalid library change.')
    }
    const after = cursor
      ? this.db.prepare('SELECT seq FROM changes WHERE checkpoint=?').get(cursor)?.seq
      : 0
    if (typeof after !== 'number') return { reset: true }
    const existing = this.db.prepare('SELECT body FROM changes WHERE id=?')
    const insert = this.db.prepare('INSERT INTO changes(id,checkpoint,body) VALUES(?,?,?)')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const change of changes) {
        const previous = existing.get(change.id)
        const json = JSON.stringify(change)
        if (Buffer.byteLength(json) > 1_000_000)
          throw new RequestError(413, 'One library change exceeds 1 MB.')
        if (!previous) insert.run(change.id, randomUUID(), json)
        else if (previous.body !== json)
          throw new RequestError(409, 'A change ID has different content. Sync stopped.')
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    const page: Operation[] = []
    let next = cursor,
      bytes = 0,
      more = false
    for (const row of this.db
      .prepare('SELECT checkpoint,body FROM changes WHERE seq>? ORDER BY seq LIMIT 101')
      .iterate(after)) {
      const json = row.body as string
      bytes += Buffer.byteLength(json)
      if (page.length === 100 || bytes > 1_500_000) {
        more = true
        break
      }
      page.push(JSON.parse(json))
      next = row.checkpoint as string
    }
    return { schemaVersion: 1, operations: page, cursor: next, more }
  }
}
