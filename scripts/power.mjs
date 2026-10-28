import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export function createPowerController({ projectRoot, run, keepAwake, onIdle = async () => {}, reportError = console.error }) {
  const script = path.join(projectRoot, 'scripts', 'power.ps1')
  const args = (action) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, '-Root', projectRoot]
  run ??= async (action) => {
    if (process.platform !== 'win32') throw new Error('PC power controls require Windows.')
    await execFileAsync('powershell.exe', args(action), { windowsHide: true, timeout: 20_000 })
  }
  keepAwake ??= () => new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args('keep-awake'), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    let errors = ''
    let ready = false
    let stopping = false
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Timed out keeping the PC awake.'))
    }, 15_000)
    child.stderr.on('data', (data) => { errors += data })
    child.stdin.on('error', (error) => { if (!stopping) reportError(error) })
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', (code) => {
      clearTimeout(timer)
      const error = new Error(`PC keep-awake process exited (${code}): ${errors.trim()}`)
      if (!ready) reject(error)
      else if (!stopping) reportError(error)
    })
    child.stdout.on('data', (data) => {
      output += data
      if (!ready && output.includes('ready')) {
        ready = true
        clearTimeout(timer)
        resolve(() => { stopping = true; child.stdin.end('\n') })
      }
    })
  })

  let enabled = existsSync(path.join(projectRoot, '.aarvis', 'power-state.json'))
  let active = 0
  let stopAwake
  let queue = Promise.resolve()
  function serialize(operation) {
    const result = queue.then(operation)
    queue = result.catch(() => {})
    return result
  }
  const state = () => ({ lowPower: enabled, busy: active > 0 })

  async function ensureAwake() {
    if (!stopAwake) stopAwake = await keepAwake()
  }

  return {
    state,
    initialize: () => serialize(async () => {
      if (enabled) {
        await ensureAwake()
        await run('low')
      }
    }),
    standby: () => serialize(async () => {
      await ensureAwake()
      try {
        await run('low')
      } catch (error) {
        if (!enabled) {
          stopAwake?.()
          stopAwake = undefined
          enabled = existsSync(path.join(projectRoot, '.aarvis', 'power-state.json'))
        }
        throw error
      }
      enabled = true
      if (active > 0) await run('normal')
      else await onIdle()
      await run('monitors-off')
      return state()
    }),
    restore: () => serialize(async () => {
      if (enabled) await run('restore')
      enabled = false
      stopAwake?.()
      stopAwake = undefined
      return state()
    }),
    monitorsOn: () => serialize(() => run('monitors-on')),
    async withPerformance(operation) {
      await serialize(async () => {
        if (enabled && active === 0) await run('normal')
        active += 1
      })
      try {
        return await operation()
      } finally {
        await serialize(async () => {
          active -= 1
          if (enabled && active === 0) {
            await run('low')
            await onIdle()
          }
        })
      }
    },
  }
}
