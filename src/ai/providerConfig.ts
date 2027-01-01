export const providers = {
  chatgpt: {
    label: 'ChatGPT subscription',
    host: 'api.openai.com',
    pricing: 'https://chatgpt.com/settings/usage',
  },
  deepseek: {
    label: 'DeepSeek',
    host: 'api.deepseek.com',
    pricing: 'https://api-docs.deepseek.com/quick_start/pricing',
  },
} as const

export type Provider = keyof typeof providers
// Historical records retain their original source even after a provider is retired.
export type SourceProvider = Provider | 'gemini' | 'openai' | 'openrouter'
export function sourceLabel(source: SourceProvider) {
  if (source === 'gemini') return 'Google Gemini'
  if (source === 'openai') return 'OpenAI API'
  if (source === 'openrouter') return 'OpenRouter'
  return providers[source].label
}

export interface AIProfile {
  provider: Provider
  key: string
  model: string
  extensionModel?: string
}
export const initialProfile: AIProfile = {
  provider: 'chatgpt',
  key: '',
  model: '',
}
export const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && Object.hasOwn(providers, value)

export function unsupportedKey(input: string) {
  return /^(?:sk-(?:or-v1|proj|svcacct|ant)-|AIza|AQ\.)/.test(input.trim())
}
