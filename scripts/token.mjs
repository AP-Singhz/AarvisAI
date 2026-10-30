import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// The session token is stored in git-ignored .aarvis/ so it survives restarts. A random token per start
// left any open phone page holding a stale token, which made every AI request fail until it was reloaded.
export function getSessionToken(projectRoot) {
  if (process.env.AARVIS_CLI_TOKEN) return process.env.AARVIS_CLI_TOKEN
  const file = path.join(projectRoot, '.aarvis', 'session-token')
  try {
    const saved = readFileSync(file, 'utf8').trim()
    if (!/^[0-9a-f]{64}$/.test(saved)) throw new Error('The saved bridge token is invalid; repair .aarvis/session-token. It has not been overwritten.')
    return saved
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const created = randomBytes(32).toString('hex')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, created, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  chmodSync(file, 0o600)
  return created
}
