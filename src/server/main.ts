import { configuration } from './identity'
import { service } from './service'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'

process.umask(0o077)
const cfg = configuration(process.env)
const root = resolve(process.env.STATE_DIRECTORY || './.state')
mkdirSync(root, { recursive: true, mode: 0o700 })
const app = service(cfg, resolve(root, 'lexicon.db'))
app.api.listen(8787, '127.0.0.1', () => console.log('MyLexicon API listening on loopback.'))
app.callback?.listen(1455, '127.0.0.1')
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  void app.close().finally(() => process.exit(0))
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
