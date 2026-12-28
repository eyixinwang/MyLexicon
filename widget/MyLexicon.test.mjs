import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

// Exercise the standalone script verbatim with Scriptable's iOS objects stubbed out.
const source = readFileSync(new URL('./MyLexicon.js', import.meta.url), 'utf8')
const token = 'mlx_' + 'a'.repeat(43)
const first = {
  cursor: 'YQ',
  text: 'in hindsight',
  meaningZh: '事后看来',
  kind: 'phrase',
  collection: 'revisit',
}
const second = {
  cursor: 'Yg',
  text: 'subtle',
  meaningZh: '微妙的',
  kind: 'word',
  collection: 'library',
}
const hour = 3600000

function phone() {
  const secrets = new Map()
  const device = {
    now: Date.now(),
    status: 200,
    entries: [first, second],
    family: 'large',
    version: '17.5',
    timers: [],
    action: null,
    query: {},
    runURL: 'scriptable:///run/MyLexicon',
    spoken: [],
    alerts: [],
    requests: [],
    secrets,
    cache: null,
    async run(inApp = false, choice = 0, input = token) {
      let widget
      const labels = []
      const buttons = []
      const speakers = []
      const links = []
      class ListWidget {
        setPadding() {}
        addStack() {
          return new ListWidget()
        }
        addImage(image) {
          speakers.push({ image, after: labels.at(-1), stack: this })
          return {}
        }
        centerAlignContent() {}
        layoutVertically() {}
        addSpacer() {}
        addText(text) {
          labels.push(text)
          if (this.url?.startsWith('scriptable:')) links.push({ text, url: this.url })
          return {}
        }
        setAction(title, options) {
          this.action = { title, ...options }
        }
        addButton(title, options) {
          buttons.push({ title, ...options })
        }
        async presentLarge() {
          widget = this
        }
      }
      if (device.noStackActions) delete ListWidget.prototype.setAction
      if (device.noButtons) delete ListWidget.prototype.addButton
      class Request {
        constructor(url) {
          this.url = url
        }
        async loadString() {
          device.requests.push(this)
          if (!device.status) throw Error('offline')
          this.response = { statusCode: device.status }
          if (device.status !== 200) throw Error('HTTP error')
          return JSON.stringify({ entries: device.entries })
        }
      }
      class Alert {
        addAction() {}
        addDestructiveAction() {}
        addCancelAction() {}
        addSecureTextField() {}
        async presentAlert() {
          device.alerts.push(this.message)
          return choice
        }
        textFieldValue() {
          return input
        }
      }
      await runInNewContext('(async () => {' + source + '\n})()', {
        config: { runsInApp: inApp, widgetFamily: inApp ? null : device.family },
        args: { widgetAction: device.action, queryParameters: device.query },
        Device: { systemVersion: () => device.version },
        Timer: {
          schedule(ms, repeats, callback) {
            device.timers.push({ ms, repeats })
            callback()
          },
        },
        URLScheme: { forRunningScript: () => device.runURL },
        SFSymbol: { named: (image) => ({ image }) },
        Size: class {},
        Speech:
          device.noSpeech && !inApp
            ? undefined
            : {
                speak(text) {
                  if (device.speechError) throw Error('unavailable')
                  device.spoken.push(text)
                },
              },
        Date: class extends Date {
          static now() {
            return device.now
          }
        },
        Request,
        ListWidget,
        Alert,
        Script: {
          setWidget(value) {
            widget = value
          },
          complete() {},
        },
        Font: class {
          static systemFont() {}
          static semiboldSystemFont() {}
        },
        Color: class {
          static dynamic() {}
        },
        Keychain: {
          contains: (k) => secrets.has(k),
          get: (k) => secrets.get(k),
          set: (k, v) => secrets.set(k, v),
          remove: (k) => secrets.delete(k),
        },
        FileManager: {
          local: () => ({
            libraryDirectory: () => '/library',
            joinPath: (a, b) => a + '/' + b,
            fileExists: () => device.cache !== null,
            readString: () => device.cache,
            writeString: (_, s) => {
              device.cache = s
            },
            remove: () => {
              device.cache = null
            },
          }),
        },
      })
      return { labels, widget, buttons, speakers, links }
    },
  }
  return device
}

it.each([
  ['large', { pronunciationUk: '/uk/', pronunciationUs: '/us/' }, 'UK  /uk/     US  /us/'],
  ['large', { pronunciationUk: '/same/', pronunciationUs: '/same/' }, 'UK & US  /same/'],
  ['large', { pronunciation: '/legacy/' }, '/legacy/'],
  ['large', {}, second.text],
  ['medium', { pronunciationUs: '/us/' }, second.text],
])(
  'places one speaker after the right %s label and plays offline without rotating',
  async (family, ipa, after) => {
    const d = phone()
    d.family = family
    d.entries = [{ ...second, ...ipa }, first]
    if (family === 'medium') d.runURL = 'scriptable:///run?scriptName=My%20Lexicon'
    await d.run(true)
    const { speakers, widget, links } = await d.run()
    expect(speakers).toHaveLength(1)
    expect(speakers[0]).toMatchObject({ image: 'speaker.wave.2.fill', after })
    expect(widget.url).toMatch(/#entry=Yg$/)
    expect(speakers[0].stack.url).toBeUndefined()
    expect(speakers[0].stack.action.id).toBe('pronounce:' + second.cursor)
    const link = new URL(links.find((item) => item.text === 'Play in app ↗').url)
    expect(link.searchParams.get('pronounce')).toBe(second.cursor)
    expect(link.href).not.toContain(second.text)
    expect(link.href).not.toContain(token)
    const cache = d.cache
    d.status = 0
    d.action = speakers[0].stack.action
    d.now += 1000
    const result = await d.run()
    expect(result.widget.url).toBe(widget.url)
    expect(result.widget.refreshAfterDate.getTime()).toBe(widget.refreshAfterDate.getTime())
    expect(result.links).toEqual(links)
    expect(d.timers).toEqual([{ ms: 1500, repeats: false }])
    expect(d.spoken).toEqual([second.text])
    expect(d.cache).toBe(cache)
    d.action = null
    d.query = Object.fromEntries(link.searchParams)
    d.now += hour
    const playback = await d.run(true)
    expect(playback.widget).toBeUndefined()
    expect(d.spoken).toEqual([second.text, second.text])
    expect(d.requests).toHaveLength(1)
    expect(d.cache).toBe(cache)
    expect(d.alerts).toHaveLength(1) // Initial pairing only.
  },
)

it.each([{ version: '16.6' }, { noButtons: true }, { noSpeech: true }])(
  'keeps direct speaker links on unsupported widgets %o',
  async (options) => {
    const d = Object.assign(phone(), options)
    d.entries = [second]
    await d.run(true)
    const { speakers, links } = await d.run()
    expect(speakers[0].stack.url).toBe(d.runURL + '?pronounce=' + second.cursor)
    expect(speakers[0].stack.action).toBeUndefined()
    expect(links).toEqual([])
    expect(d.spoken).toEqual([])
  },
)

it('supports plain buttons and leaves a usable fallback after widget speech fails', async () => {
  const d = phone()
  d.noStackActions = true
  d.entries = [second, first]
  await d.run(true)
  const { buttons, links } = await d.run()
  expect(buttons.map((button) => button.id)).toEqual(['next', 'pronounce:Yg'])
  d.action = buttons[1]
  d.speechError = true
  const failed = await d.run()
  expect(failed.links).toEqual([{ text: 'Try in app ↗', url: links[0].url }])
  expect(d.alerts).toHaveLength(1)
  expect(d.spoken).toEqual([])
  d.speechError = false
  d.action = null
  d.query = Object.fromEntries(new URL(failed.links[0].url).searchParams)
  await d.run(true)
  expect(d.spoken).toEqual([second.text])
  expect(d.requests).toHaveLength(1)
})

it('does not advance, fetch, show dialogs or speak for stale or unpaired actions', async () => {
  const d = phone()
  d.entries = [second, first]
  await d.run(true)
  const action = (await d.run()).speakers[0].stack.action
  d.action = { id: 'next' }
  await d.run()
  d.action = action
  expect((await d.run()).labels).toContain(first.text)
  d.action = { id: 'pronounce:' + first.cursor }
  await d.run()
  d.action = { id: 'next' }
  await d.run()
  d.action = action
  const cache = d.cache
  const key = [...d.secrets.keys()][0]
  d.secrets.clear()
  expect((await d.run()).labels.join(' ')).toContain('Refresh Glance')
  expect(d.cache).toBe(cache)
  d.secrets.set(key, token)
  d.now += 24 * hour
  expect((await d.run()).labels.join(' ')).toContain('Refresh Glance')
  expect(d.cache).toBeNull()
  expect(d.spoken).toEqual([])
  expect(d.alerts).toHaveLength(1)
  expect(d.requests).toHaveLength(1)
})

it('rejects arbitrary input, stale links, phrases, bonus sentences and expired words', async () => {
  const d = phone()
  d.entries = [second, { ...first, pronunciation: '/phrase/' }, sentence]
  await d.run(true)
  d.query = { pronounce: 'arbitrary text' }
  await d.run(true)
  d.action = { id: 'next' }
  const bonus = await d.run()
  expect(bonus.labels).toContain(sentence.text)
  expect(bonus.speakers).toHaveLength(0)
  d.query = { pronounce: second.cursor }
  await d.run(true)
  const phrase = await d.run()
  expect(phrase.labels).toContain('/phrase/')
  expect(phrase.speakers).toHaveLength(0)
  d.query = { pronounce: first.cursor }
  await d.run(true)
  d.action = null
  d.cache = JSON.stringify({ ...JSON.parse(d.cache), index: 0 })
  d.now += 24 * hour
  d.query = { pronounce: second.cursor }
  await d.run(true)
  expect(d.cache).toBeNull()
  expect(d.spoken).toEqual([])
  expect(d.alerts.slice(1)).toEqual(Array(4).fill(expect.stringContaining('no longer current')))
  expect(d.requests).toHaveLength(1)
})

it('handles failed playback and missing pairing without invoking setup', async () => {
  const d = phone()
  d.entries = [second]
  await d.run(true)
  d.query = { pronounce: second.cursor }
  d.speechError = true
  await d.run(true)
  expect(d.alerts.at(-1)).toContain('Could not play')
  d.speechError = false
  d.secrets.clear()
  await d.run(true)
  expect(d.alerts.at(-1)).toContain('no longer current')
  expect(d.spoken).toEqual([])
  expect(d.requests).toHaveLength(1)
})

it('pairs only after successful authentication and keeps the token out of files and URLs', async () => {
  const d = phone()
  await d.run()
  await d.run(true, -1)
  await d.run(true, 0, 'invalid')
  expect(d.requests).toHaveLength(0)
  d.status = 401
  await d.run(true)
  expect(d.secrets.size).toBe(0)
  d.status = 200
  const { labels, widget } = await d.run(true)
  expect(labels).toEqual([
    'MyLexicon',
    'PHRASE',
    first.text,
    first.meaningZh,
    'Revisit',
    'Open entry ↗',
  ])
  expect(d.cache).not.toContain(token)
  expect(widget.url).not.toContain(token)
  expect(widget.url).toBe('https://mylexicon.ethanyxw.dev/#entry=YQ')
  expect(d.requests[1].url).toBe(new URL(widget.url).origin + '/api/widget/entries')
  expect(d.requests[1].headers.Authorization).toBe('Bearer ' + token)
  expect(d.requests[1].onRedirect()).toBeNull()
  expect(widget.refreshAfterDate.getTime()).toBe(d.now + hour / 2)
})

it.each(['medium', 'large'])(
  'advances a %s widget in place, preserving the new card on redraw',
  async (family) => {
    const d = phone()
    d.family = family
    await d.run(true)
    d.status = 0
    const initial = await d.run()
    expect(initial.buttons).toEqual([{ title: '↻ Next', id: 'next' }])
    d.now += 1000
    d.action = { id: initial.buttons[0].id }
    const next = await d.run()
    expect(next.labels).toContain(second.meaningZh)
    expect(next.widget.url).toBe('https://mylexicon.ethanyxw.dev/#entry=Yg')
    expect(next.widget.refreshAfterDate.getTime()).toBe(d.now + hour / 2)
    d.action = null
    expect((await d.run()).widget.url).toBe(next.widget.url)
    expect(d.requests).toHaveLength(1)
    d.action = { id: 'next' }
    expect((await d.run()).widget.url).toBe(initial.widget.url)
  },
)

it('uses the displayed cursor at the end of a batch and falls back to cached cards offline', async () => {
  const d = phone()
  d.entries = Array.from({ length: 48 }, (_, i) => ({
    ...first,
    cursor: Buffer.from(String(i)).toString('base64url'),
  }))
  await d.run(true)
  const last = d.entries.at(-1).cursor
  d.cache = JSON.stringify({ ...JSON.parse(d.cache), index: 47 })
  d.action = { id: 'next' }
  d.entries = [second]
  expect((await d.run()).labels).toContain(second.text)
  expect(d.requests.at(-1).headers['X-Widget-After']).toBe(last)
  d.status = 0
  expect((await d.run()).labels).toContain(second.text)
})

it.each(['medium', 'large'])(
  'shows cached word forms on %s and hides them on non-words',
  async (family) => {
    const d = phone()
    const wordForms = '过去式 wrote · 过去分词 written · 三单 writes · 现在分词 writing'
    d.entries = [
      {
        ...second,
        text: 'write',
        meaningZh: '写',
        wordForms,
        pronunciationUk: '/raɪt/',
        example: { en: 'I wrote a letter.', zh: '我写了一封信。' },
      },
      { ...first, wordForms: 'unused' },
    ]
    const preview = await d.run(true)
    expect(preview.labels).toContain(wordForms)
    expect(preview.labels).toContain('I wrote a letter.')
    d.family = family
    d.status = 0
    const card = await d.run()
    expect(card.labels).toContain(wordForms)
    expect(card.labels).toContain('写')
    expect(card.speakers).toHaveLength(1)
    d.action = { id: 'next' }
    const phrase = await d.run()
    expect(phrase.labels).not.toContain('unused')
    expect(phrase.labels).not.toContain(wordForms)
    expect(d.requests).toHaveLength(1)
  },
)

it('rejects malformed form data without replacing cached comparisons', async () => {
  const d = phone()
  const wordForms = '比较级 subtler · 最高级 subtlest'
  d.entries = [{ ...second, wordForms }]
  await d.run(true)
  d.entries = [{ ...second, wordForms: { invalid: true } }]
  d.action = { id: 'next' }
  expect((await d.run()).labels).toContain(wordForms)
  expect(d.cache).not.toContain('invalid')
})

it('renders pronunciation and examples on large only and preserves the right example while advancing offline', async () => {
  const d = phone()
  d.entries = [
    {
      ...second,
      partOfSpeech: 'adjective',
      pronunciationUk: '/same/',
      pronunciationUs: '/same/',
      domain: 'Everyday',
      medium: 'both',
      register: 'neutral',
      usage: '描述细微的变化',
      example: { en: 'It was a subtle change.', zh: '变化很微妙。' },
    },
    {
      ...first,
      pronunciationUk: '/uk/',
      pronunciationUs: '/us/',
      medium: 'written',
      example: { en: 'In hindsight, we left too early.', zh: '事后看来，我们走得太早了。' },
    },
  ]
  const preview = await d.run(true)
  expect(preview.labels).toEqual([
    'MyLexicon',
    'WORD  ·  adjective',
    second.text,
    'UK & US  /same/',
    second.meaningZh,
    'Speaking & writing  ·  Everyday',
    'neutral  ·  描述细微的变化',
    'It was a subtle change.',
    '变化很微妙。',
    'Library',
    'Open entry ↗',
  ])
  d.status = 0
  d.family = 'medium'
  expect((await d.run()).labels).toEqual([
    'MyLexicon',
    second.text,
    second.meaningZh,
    'WORD · Library',
    'Play in app ↗',
    'Open entry ↗',
  ])
  d.family = 'large'
  d.action = { id: 'next' }
  const next = await d.run()
  expect(next.labels).toContain('UK  /uk/     US  /us/')
  expect(next.labels).toContain('Writing')
  expect(next.labels).toContain(d.entries[1].example.en)
  expect(next.labels).not.toContain(d.entries[0].example.en)
  expect(next.widget.url).toMatch(/#entry=YQ$/)
  expect(d.requests).toHaveLength(1)
})

it('keeps a short English example when a long phrase needs the extra space', async () => {
  const d = phone()
  d.entries = [
    {
      ...first,
      text: 'take something into consideration',
      pronunciationUk: '/uk/',
      example: { en: 'Please take this into consideration.', zh: '请考虑这一点。' },
      usage: '用于权衡多个因素',
      medium: 'spoken',
    },
  ]
  const { labels } = await d.run(true)
  expect(labels).toContain('UK  /uk/')
  expect(labels).toContain('用于权衡多个因素')
  expect(labels).toContain(d.entries[0].example.en)
  expect(labels).not.toContain(d.entries[0].example.zh)
  expect(labels).toContain('Open entry ↗')
})

it('gives sentences space for usage and hides inapplicable fields', async () => {
  const d = phone()
  d.entries = [
    {
      ...first,
      kind: 'sentence',
      text: 'See you soon!',
      meaningZh: '回头见！',
      pronunciation: 'unused',
      partOfSpeech: 'unused',
      example: { en: 'unused', zh: 'unused' },
      medium: 'spoken',
      domain: '日常',
      register: '告别时',
      usage: '告别时',
    },
  ]
  expect((await d.run(true)).labels).toEqual([
    'MyLexicon',
    'SENTENCE',
    'See you soon!',
    '回头见！',
    'Speaking  ·  日常',
    '告别时',
    'Revisit',
    'Open entry ↗',
  ])
})

it('keeps the legacy IPA fallback and rejects malformed details without replacing a good batch', async () => {
  const d = phone()
  d.entries = [{ ...first, pronunciation: '/legacy/' }]
  expect((await d.run(true)).labels).toContain('/legacy/')
  d.entries = [{ ...second, example: { en: 1, zh: 'invalid' } }]
  d.action = { id: 'next' }
  expect((await d.run()).labels).toContain('/legacy/')
  expect(d.cache).not.toContain('invalid')
})

it('keeps early redraws stable, rotates offline, resumes from the displayed entry and clears revoked access', async () => {
  const d = phone()
  await d.run(true)
  d.now += 60000
  expect((await d.run()).labels).toContain(first.text)
  d.status = 0
  d.now += hour / 2
  expect((await d.run()).labels).toContain(second.meaningZh)
  expect(d.requests).toHaveLength(1)
  d.now += 4 * hour
  expect((await d.run()).labels).toContain(first.text)
  expect(d.requests.at(-1).headers['X-Widget-After']).toBe(second.cursor)
  d.status = 401
  d.now += hour
  expect((await d.run()).labels.join(' ')).toContain('Access ended')
  expect(d.cache).toBeNull()
  expect(d.secrets.size).toBe(0)
})

it('discards expired or corrupt caches and handles empty results, a missing meaning and local removal', async () => {
  const d = phone()
  await d.run(true)
  d.status = 0
  d.now += 24 * hour
  expect((await d.run()).labels).not.toContain(first.text)
  expect(d.cache).toBeNull()
  d.cache = '{'
  d.status = 200
  d.entries = []
  expect((await d.run()).labels.join(' ')).toContain('Save and sync')
  d.entries = [{ ...second, meaningZh: '' }]
  expect((await d.run(true)).labels).toContain('尚未添加中文释义')
  await d.run(true, 2)
  expect(d.secrets.size).toBe(0)
  expect(d.cache).toBeNull()
})

const sentence = { ...first, text: 'We made it.', kind: 'sentence', cursor: 'Yw' }

it.each(['auto', 'next'])(
  'gives sentences two spaced turns on %s without losing other cards',
  async (mode) => {
    const d = phone()
    const other = { ...sentence, text: 'They did too.', cursor: 'ZA' }
    d.entries = [first, second, sentence, other]
    await d.run(true)
    d.status = 0
    const advance = async () => {
      if (mode === 'next') d.action = { id: 'next' }
      else d.now += hour / 2
      const result = await d.run()
      d.action = null
      return result
    }
    for (const entry of [sentence, second, other, sentence, other, first]) {
      const { labels, widget } = await advance()
      expect(labels).toContain(entry.text)
      expect(widget.url).toBe('https://mylexicon.ethanyxw.dev/#entry=' + entry.cursor)
      expect((await d.run()).widget.url).toBe(widget.url)
    }
    expect(d.requests).toHaveLength(1)
  },
)

it('resumes after the regular card when a sentence coincides with the scheduled refresh', async () => {
  const d = phone()
  d.entries = [first, second, sentence]
  await d.run(true)
  d.now += 4 * hour
  expect((await d.run()).labels).toContain(sentence.text)
  d.entries = [second, sentence, first]
  d.now += hour / 2
  expect((await d.run()).labels).toContain(second.text)
  expect(d.requests.at(-1).headers['X-Widget-After']).toBe(first.cursor)
})

it('preserves ordinary rotation for small and sentence-only batches', async () => {
  const other = { ...sentence, cursor: 'ZA' }
  for (const entries of [
    [sentence, first],
    [sentence, other, { ...sentence, cursor: 'ZQ' }],
  ]) {
    const d = phone()
    d.entries = entries
    await d.run(true)
    d.action = { id: 'next' }
    for (const entry of [...entries.slice(1), entries[0]]) {
      expect((await d.run()).widget.url).toContain('#entry=' + entry.cursor)
    }
  }
})
