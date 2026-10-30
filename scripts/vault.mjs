import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Everything secret (API keys, OAuth refresh tokens, push keys) is encrypted with AES-256-GCM before it touches disk.
// The 32-byte master key is itself wrapped with Windows DPAPI, so it can only be unwrapped by this Windows account on
// this PC. Copies of the .aarvis folder (OneDrive sync, backups, a stolen laptop drive) are useless on their own.
const PREFIX = 'aarvis-sealed:v1:'
const keys = new Map()

function dpapi(mode, base64) {
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ` +
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${mode}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input: base64, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  if (result.status !== 0 || !result.stdout.trim()) throw new Error(`Windows could not ${mode === 'Protect' ? 'protect' : 'unlock'} the Aarvis key vault. ${result.stderr?.trim().split('\n')[0] ?? ''}`)
  return result.stdout.trim()
}

export function masterKey(projectRoot) {
  const file = path.join(projectRoot, '.aarvis', 'master.key')
  if (keys.has(file)) return keys.get(file)
  let key
  if (process.env.AARVIS_MASTER_KEY) {
    key = Buffer.from(process.env.AARVIS_MASTER_KEY, 'hex')
  } else if (existsSync(file)) {
    const [kind, value] = readFileSync(file, 'utf8').trim().split(':')
    key = Buffer.from(kind === 'dpapi' ? dpapi('Unprotect', value) : value, 'base64')
  } else {
    key = randomBytes(32)
    mkdirSync(path.dirname(file), { recursive: true })
    const stored = process.platform === 'win32' ? `dpapi:${dpapi('Protect', key.toString('base64'))}` : `raw:${key.toString('base64')}`
    writeFileSync(file, stored, { mode: 0o600 })
  }
  if (key.length !== 32) throw new Error('The Aarvis master key is damaged. Delete .aarvis/master.key and re-enter your keys and connections.')
  keys.set(file, key)
  return key
}

export const isSealed = (text) => typeof text === 'string' && text.startsWith(PREFIX)

export function seal(key, text) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()])
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

// Plaintext values written by older versions are returned as-is so they can be migrated on the next write.
export function unseal(key, text) {
  if (!isSealed(text)) return text
  const raw = Buffer.from(text.slice(PREFIX.length), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

export function createVault(projectRoot) {
  const key = () => masterKey(projectRoot)
  return {
    seal: (text) => seal(key(), text),
    unseal: (text) => unseal(key(), text),
    readJson(file, fallback = null) {
      if (!existsSync(file)) return fallback
      return JSON.parse(unseal(key(), readFileSync(file, 'utf8').trim()))
    },
    writeJson(file, value) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, seal(key(), JSON.stringify(value)), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    },
    // Re-encrypts a legacy plaintext JSON file in place. Returns true when something was migrated.
    migrateFile(file) {
      if (!existsSync(file)) return false
      const text = readFileSync(file, 'utf8').trim()
      if (!text || isSealed(text)) return false
      this.writeJson(file, JSON.parse(text))
      return true
    },
  }
}
