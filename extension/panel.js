const field = document.querySelector('textarea')
const form = document.querySelector('form')
const popup = document.body.classList.contains('popup')
const blank = { text: '', url: '', title: '', context: '' }
let input = blank
let windowId
let edited = false

// Keep the toolbar usable even when Chrome doesn't grant access to the current page.
async function useSelection() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (edited || !tab?.id || !/^https?:/i.test(tab.url || '')) return
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['capture.js'] })
  const selected = await chrome.tabs.sendMessage(
    tab.id,
    { channel: 'mylexicon-input' },
    { frameId: 0 },
  )
  if (edited || !selected?.text || selected.text.length > field.maxLength) return
  input = selected
  field.value = input.text
  field.select()
  globalThis.__myLexiconCapture.show(input)
}

async function take() {
  const item = await chrome.runtime.sendMessage({ action: 'take-panel', windowId })
  if (!item) return
  field.setCustomValidity('')
  input = item.input
  field.value = input.text
  if (item.translate && input.text) globalThis.__myLexiconCapture.translate(input.text)
  else if (input.text) globalThis.__myLexiconCapture.show(input, item.quick)
  else {
    globalThis.__myLexiconCapture.close()
    field.focus()
  }
}
if (popup) {
  field.focus()
  field.addEventListener('compositionstart', () => {
    edited = true
  })
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229)
      return
    event.preventDefault()
    if (!event.repeat) form.requestSubmit()
  })
  document.querySelector('#open').onclick = () =>
    chrome.runtime.sendMessage({ action: 'open-service' })
  void useSelection().catch(() => {
    // Restricted pages and some PDF viewers support manual entry only.
  })
} else {
  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'panel-ready' && message.windowId === windowId) void take()
  })
  chrome.windows.getCurrent().then((w) => {
    windowId = w.id
    void take()
  })
}
field.addEventListener('input', () => {
  edited = true
  field.setCustomValidity('')
  input = blank
  globalThis.__myLexiconCapture.close()
})
function run(action) {
  const text = field.value.trim()
  field.setCustomValidity(/[a-z\p{Script=Han}]/iu.test(text) ? '' : '请输入英文或中文。')
  if (!field.reportValidity()) return
  if (action === 'translate') globalThis.__myLexiconCapture.translate(text)
  else globalThis.__myLexiconCapture.show({ ...input, text }, action === 'quick')
}
form.onsubmit = (event) => {
  event.preventDefault()
  run('explain')
}
document.querySelector('#translate').onclick = () => run('translate')
document.querySelector('#collect').onclick = () => run('quick')
