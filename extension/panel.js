const field = document.querySelector('textarea')
const blank = { text: '', url: '', title: '', context: '' }
let input = blank
let windowId
async function take() {
  const item = await chrome.runtime.sendMessage({ action: 'take-panel', windowId })
  if (!item) return
  input = item.input
  field.value = input.text
  if (input.text) globalThis.__myLexiconCapture.show(input, item.quick)
  else {
    globalThis.__myLexiconCapture.close()
    field.focus()
  }
}
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'panel-ready' && message.windowId === windowId) void take()
})
chrome.windows.getCurrent().then((w) => {
  windowId = w.id
  void take()
})
field.addEventListener('input', () => {
  input = blank
  globalThis.__myLexiconCapture.close()
})
function run(quick) {
  if (field.reportValidity())
    globalThis.__myLexiconCapture.show({ ...input, text: field.value.trim() }, quick)
}
document.querySelector('form').onsubmit = (event) => {
  event.preventDefault()
  run(false)
}
document.querySelector('#collect').onclick = () => run(true)
