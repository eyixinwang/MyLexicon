import prompt from './prompts/quickTranslation.md?raw'
import { isChineseSelection } from './entry'

export const translationTarget = (text: string) =>
  isChineseSelection(text) ? 'English' : 'Simplified Chinese'

export const translationInstructions = (text: string) =>
  prompt.trim().replace('{{target}}', translationTarget(text))

const maxOutput = 32000
export function completeTranslation(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxOutput)
    throw new Error('The translation was empty or incomplete. Please try again.')
  return value.trim()
}

// Providers stream deltas. The UI receives the full text so a slow reader can skip frames.
export function translationReader(show: (text: string) => void) {
  let text = ''
  return {
    append(delta: unknown) {
      if (typeof delta !== 'string' || text.length + delta.length > maxOutput)
        throw new Error('Invalid translation stream. Try a shorter passage.')
      if (!delta) return
      text += delta
      show(text)
    },
    finish: () => completeTranslation(text),
  }
}
