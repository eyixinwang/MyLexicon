import { useEffect, useState } from 'react'

export function CopyText({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 2500)
    return () => clearTimeout(timer)
  }, [status])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Copied')
    } catch {
      setStatus('Select and copy manually')
    }
  }

  return (
    <button
      type="button"
      className="text-button"
      onClick={copy}
      aria-label={status || label}
      aria-live="polite"
    >
      {status || 'Copy'}
    </button>
  )
}
