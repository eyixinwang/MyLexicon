// Package an explicit allowlist. Never ship project directories or environment files.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { createHash } from 'node:crypto'

const tar = 'dist/mylexicon.tar.gz'
const site = readdirSync('dist/web', { recursive: true, encoding: 'utf8' })
for (const path of site) {
  const info = lstatSync('dist/web/' + path)
  if (path === 'assets' && info.isDirectory()) continue
  if (
    !info.isFile() ||
    !/^(index\.html|sw\.js|manifest\.webmanifest|icon(-192|-512)?\.(svg|png)|mylexicon-capture\.zip|assets\/index-[A-Za-z0-9_-]+\.(js|css))$/.test(
      path,
    )
  )
    throw new Error('Unexpected file in release: ' + path)
}
execFileSync(
  'tar',
  [
    '-czf',
    tar,
    'dist/api/main.js',
    'dist/web',
    'scripts/build-extension.mjs',
    'scripts/generate-sw.mjs',
    'extension/background.js',
    'extension/capture.js',
    'extension/config.js',
    'extension/icon.png',
    'extension/manifest.json',
    'extension/options.css',
    'extension/options.html',
    'extension/options.js',
    'extension/panel.html',
    'extension/panel.js',
    'extension/popup.html',
    'extension/service-bridge.js',
    'extension/README.md',
    '-C',
    'deploy',
    'Caddyfile',
    'install.sh',
    'node24.sh',
    'mylexicon.service',
  ],
  { env: { ...process.env, COPYFILE_DISABLE: '1' } },
)
console.log(createHash('sha256').update(readFileSync(tar)).digest('hex'), tar)
