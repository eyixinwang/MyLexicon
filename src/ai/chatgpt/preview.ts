export interface LookupPreview {
  text: string
  meaningZh: string
}

export function isPreview(value: unknown): value is LookupPreview {
  if (!value || typeof value !== 'object') return false
  const { text, meaningZh } = value as Partial<LookupPreview>
  return (
    typeof text === 'string' &&
    text.length <= 5000 &&
    /[a-z]/i.test(text) &&
    typeof meaningZh === 'string' &&
    meaningZh.length <= 20000 &&
    !!meaningZh.trim()
  )
}

// The strict schema puts text, kind and meaningZh before definitionEn. Only
// decode a closed prefix, even when escapes or multibyte characters span chunks.
export function previewReader(show: (value: LookupPreview) => void) {
  let prefix = ''
  let finished = false
  return (delta: string) => {
    if (finished) return
    prefix += delta
    if (prefix.length > 32768) {
      finished = true
      return
    }
    const boundary = prefix.search(/,\s*"definitionEn"\s*:/)
    if (boundary < 0) return
    finished = true
    let value: unknown
    try {
      value = JSON.parse(prefix.slice(0, boundary) + '}')
    } catch {
      return // An unexpected field order can still yield a valid final entry.
    }
    if (isPreview(value)) show({ text: value.text, meaningZh: value.meaningZh })
  }
}
