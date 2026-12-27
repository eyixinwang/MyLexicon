import { mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'vite'

process.umask(0o077)
const host = '127.0.0.1'
const port = 5173
let app
const vite = await createServer({
  mode: 'local-ai',
  server: { host, port, strictPort: true, cors: false },
  plugins: [
    {
      name: 'mylexicon-local-ai',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.headers.host !== host + ':' + port) return res.writeHead(403).end()
          res.setHeader('X-Frame-Options', 'DENY')
          res.setHeader('Referrer-Policy', 'no-referrer')
          if (req.url?.startsWith('/api/')) return app.handle(req, res)
          next()
        })
      },
    },
  ],
})

async function close() {
  await Promise.all([app?.close(), vite.close()])
}
try {
  const { localAI } = await vite.ssrLoadModule('/src/server/localAI.ts')
  mkdirSync('.state/development', { recursive: true, mode: 0o700 })
  app = localAI('.state/development/ai.db', async (query, reading) => {
    // Reload the current Markdown and schema without replacing the active grant.
    const { entrySpec } = await vite.ssrLoadModule('/src/ai/entry.ts')
    return entrySpec(query, reading)
  })
  app.callback.listen(1455, host)
  await once(app.callback, 'listening')
  await vite.listen()
  console.log('\nMyLexicon local AI')
  console.log('http://' + host + ':' + port + '/')
  console.log('Open Settings → AI provider → Continue with ChatGPT. Press Ctrl+C to stop.\n')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close)
} catch (error) {
  await close()
  if (error.code === 'EADDRINUSE' && error.port === 1455)
    console.error(
      'Port 1455 is busy. Close your SSH callback tunnel or other sign-in listener and retry.',
    )
  else console.error(error.message)
  process.exitCode = 1
}
