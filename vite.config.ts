import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig(({ isSsrBuild }) => ({
  publicDir: isSsrBuild ? false : 'public',
  server: {
    fs: {
      // Keep Vite's default exclusions and protect local libraries and exports.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key}',
        '**/.git/**',
        '**/.state/**',
        '*.db*',
        'mylexicon-*.json',
        'server.env',
      ],
    },
  },
  plugins: [react()],
  ssr: { noExternal: ['jose', 'eventsource-parser'] },
  build: { target: isSsrBuild ? 'node24' : 'es2022' },
  test: { environment: 'node' },
}))
