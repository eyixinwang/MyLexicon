import tutor from './tutor.md?raw'
import reading from './reading.md?raw'
import translation from './translation.md?raw'
import chinese from './chinese.md?raw'
import fields from './fields.md?raw'

export function promptText(...parts: string[]) {
  return parts
    .map((part) => {
      const text = part.trim().replace(/\r\n/g, '\n')
      if (!text) throw new Error('An AI instruction file is empty.')
      return text
    })
    .join('\n')
}

export function lookupInstructions(isReading: boolean, isChinese: boolean) {
  return promptText(tutor, isReading ? reading : translation, ...(isChinese ? [chinese] : []))
}

// Level-two headings are stable schema keys. Only their bodies go to the model.
const descriptions = new Map<string, string>()
for (const section of promptText(fields)
  .split(/^##[ \t]+/m)
  .slice(1)) {
  const [heading, ...lines] = section.split('\n')
  const name = heading.trim()
  const text = lines.join('\n').trim()
  if (!name || !text || descriptions.has(name))
    throw new Error('Empty or duplicate section in prompts/fields.md: ' + name)
  descriptions.set(name, text)
}

export function fieldDescription(name: string) {
  const description = descriptions.get(name)
  if (!description) throw new Error('Missing section in prompts/fields.md: ' + name)
  return description
}
