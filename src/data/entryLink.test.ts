import { afterEach, expect, it, vi } from 'vitest'
import { linkedEntryId, linkedSearchId, rememberWidgetLink, takeWidgetLink } from './entryLink'
import { emptyEntry, newEntryOperation } from '../domain/model'
import { Library } from '../server/database'
import { createWidgetToken, widgetFeed } from '../server/widget'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('opens the exact synced ID for duplicate text and follows an entry moved out of Revisit', () => {
  const db = new Library(':memory:')
  try {
    const bearer = 'Bearer ' + createWidgetToken(db).token
    const data = { ...emptyEntry(), text: 'in hindsight', meaningZh: '事后看来' }
    const capture = newEntryOperation('词/🗂️?#', [], { ...data, collection: 'revisit' }, 'a')
    const other = newEntryOperation('same words', [], data, 'b')
    db.sync({ cursor: '', operations: [other, capture] })
    const feed = () => widgetFeed(db, bearer).entries
    const original = feed().find((e) => e.collection === 'revisit')!
    const id = linkedEntryId('#entry=' + original.cursor)
    expect(id).toBe(capture.entryId)
    const move = newEntryOperation(id!, [capture.id], data, 'a')
    db.sync({ cursor: '', operations: [move] })
    expect(feed().find((e) => e.cursor === original.cursor)?.collection).toBe('library')
    db.sync({ cursor: '', operations: [newEntryOperation(id!, [move.id], null, 'b')] })
    expect(feed().map((e) => linkedEntryId('#entry=' + e.cursor))).toEqual([other.entryId])
  } finally {
    db.close()
  }
})

it('distinguishes other pages from malformed, invalid UTF-8 or oversized links', () => {
  expect(linkedEntryId('')).toBeUndefined()
  expect(linkedEntryId('#settings')).toBeUndefined()
  for (const bad of [
    '',
    'a',
    '_w',
    'YQ&extra=1',
    'https://example.com',
    'x'.repeat(401),
    Buffer.from('a'.repeat(101)).toString('base64url'),
  ])
    expect(linkedEntryId('#entry=' + bad)).toBe('')
})

it('remembers only a valid tab-local widget link across login, once and for at most five minutes', () => {
  const store = new Map()
  vi.stubGlobal('sessionStorage', {
    setItem: store.set.bind(store),
    getItem: store.get.bind(store),
    removeItem: store.delete.bind(store),
  })
  vi.useFakeTimers()
  const id = 'a-_9'.repeat(8)
  expect(linkedSearchId('#search=' + id)).toBe(id)
  rememberWidgetLink('#search=' + id)
  expect(takeWidgetLink()).toBe('#search=' + id)
  expect(takeWidgetLink()).toBe('')
  for (const raw of ['hello', '查词', id + '&extra=1', id.slice(1), id + 'x']) {
    rememberWidgetLink('#search=' + raw)
    expect(takeWidgetLink()).toBe('')
  }
  rememberWidgetLink('#entry=YQ')
  expect(takeWidgetLink()).toBe('#entry=YQ')
  expect(takeWidgetLink()).toBe('')
  rememberWidgetLink('#entry=YQ')
  vi.advanceTimersByTime(300000)
  expect(takeWidgetLink()).toBe('')
  rememberWidgetLink('#entry=YQ')
  rememberWidgetLink('#entry=//example.com')
  expect(takeWidgetLink()).toBe('')
})
