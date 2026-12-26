import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { Grant } from '../ai/chatgpt/openai'

// One active registration per owner. Never serialize an access token or an ID token.
export class PlanStore {
  constructor(
    private file: string,
    private key: Buffer,
    private context: string,
  ) {
    if (key.length !== 32) throw new Error('Expected a 32-byte ChatGPT key.')
  }

  load(): Grant | undefined {
    let data: Buffer
    try {
      data = readFileSync(this.file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      throw e
    }
    const cipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
    cipher.setAAD(Buffer.from(this.context))
    cipher.setAuthTag(data.subarray(12, 28))
    const { refresh, registration, email } = JSON.parse(
      Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(),
    )
    if (!refresh || !registration?.clientId || !registration.subjectHash || !email)
      throw new Error('Invalid ChatGPT session.')
    return { refresh, registration, email, access: '', expiresAt: 0 }
  }

  save({ refresh, registration, email }: Grant) {
    if (!refresh) throw new Error('Missing refresh token.')
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(this.context))
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify({ refresh, registration, email })),
      cipher.final(),
    ])
    const tmp = this.file + '.' + randomUUID()
    try {
      writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      })
      renameSync(tmp, this.file)
      this.syncDirectory()
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  clear() {
    rmSync(this.file, { force: true })
    this.syncDirectory()
  }

  private syncDirectory() {
    const fd = openSync(dirname(this.file), 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }
}
