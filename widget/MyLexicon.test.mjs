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
    requests: [],
    secrets,
    cache: null,
    async run(inApp = false, choice = 0, input = token) {
      let widget
      const labels = []
      class ListWidget {
        setPadding() {}
        addStack() {
          return this
        }
        centerAlignContent() {}
        addSpacer() {}
        addText(text) {
          labels.push(text)
          return {}
        }
        async presentMedium() {
          widget = this
        }
      }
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
          return choice
        }
        textFieldValue() {
          return input
        }
      }
      await runInNewContext('(async () => {' + source + '\n})()', {
        config: { runsInApp: inApp },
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
      return { labels, widget }
    },
  }
  return device
}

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
  expect(labels).toEqual(['MyLexicon', 'Revisit', first.text, first.meaningZh, 'PHRASE'])
  expect(d.cache).not.toContain(token)
  expect(widget.url).not.toContain(token)
  expect(d.requests[1].url).toBe(widget.url + '/api/widget/entries')
  expect(d.requests[1].headers.Authorization).toBe('Bearer ' + token)
  expect(d.requests[1].onRedirect()).toBeNull()
  expect(widget.refreshAfterDate.getTime()).toBe(d.now + hour / 2)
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
