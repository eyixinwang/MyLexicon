// Safari may create the tab in the background while switching from Scriptable.
// Start once on the first visible page, even if several wake-up events arrive.
export function startWidgetLookup(run: () => void) {
  let pending = true
  function stop() {
    pending = false
    document.removeEventListener('visibilitychange', start)
    window.removeEventListener('pageshow', start)
    window.removeEventListener('focus', start)
  }
  function start() {
    if (!pending || document.visibilityState === 'hidden') return
    stop()
    run()
  }
  document.addEventListener('visibilitychange', start)
  window.addEventListener('pageshow', start)
  window.addEventListener('focus', start)
  // Let React clean up a discarded mount before starting any work.
  queueMicrotask(start)
  return stop
}
