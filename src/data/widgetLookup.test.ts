import { afterEach, expect, it, vi } from 'vitest'
import { startWidgetLookup } from './widgetLookup'

afterEach(() => vi.unstubAllGlobals())

function browser(visibilityState: string) {
  const page = Object.assign(new EventTarget(), { visibilityState })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', new EventTarget())
  return page
}

it('starts on a visible page without a timer and skips discarded React mounts', async () => {
  browser('visible')
  const run = vi.fn()
  startWidgetLookup(run)()
  startWidgetLookup(run)
  await Promise.resolve()
  expect(run).toHaveBeenCalledOnce()
  window.dispatchEvent(new Event('pageshow'))
  expect(run).toHaveBeenCalledOnce()
})

it('waits for Safari to come forward, then starts once across repeated wake-ups', async () => {
  const page = browser('hidden')
  const run = vi.fn()
  startWidgetLookup(run)
  await Promise.resolve()
  window.dispatchEvent(new Event('pageshow'))
  expect(run).not.toHaveBeenCalled()
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('pageshow'))
  expect(run).toHaveBeenCalledOnce()
})

it('drops a pending lookup when the user leaves or opens a newer search', async () => {
  const page = browser('hidden')
  const first = vi.fn()
  const second = vi.fn()
  const cancel = startWidgetLookup(first)
  await Promise.resolve()
  cancel()
  startWidgetLookup(second)
  page.visibilityState = 'visible'
  window.dispatchEvent(new Event('pageshow'))
  await Promise.resolve()
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledOnce()
})
