import { spawn, spawnSync } from 'node:child_process'
import { existsSync, statSync, readdirSync, mkdirSync, openSync, readFileSync, writeFileSync, closeSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSessionToken } from './token.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'))
const env = { ...process.env, AARVIS_CLI_TOKEN: getSessionToken(root) }
const webPort = Number(env.AARVIS_WEB_PORT ?? 5173)
const backendPort = Number(env.AARVIS_CLI_PORT ?? 4179)
const lock = path.join(root, '.aarvis', 'launcher.json')
const children = new Set()
let stopping = false
let ownsLock = false

function openApp() {
  if (env.AARVIS_NO_OPEN) return
  const url = `http://localhost:${webPort}`
  if (process.platform === 'win32') {
    const result = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${url}'`], { windowsHide: true, stdio: 'ignore' })
    result.on('error', (error) => console.error(`[Aarvis] Open ${url} manually: ${error.message}`))
  } else console.log(`Open ${url} in your browser.`)
}

async function ensureLocalAI() {
  if (env.AARVIS_OLLAMA_URL && !['http://127.0.0.1:11434', 'http://localhost:11434'].includes(env.AARVIS_OLLAMA_URL.replace(/\/$/, ''))) return
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2000) })
    if (response.ok) return
  } catch { /* The installed app can start the local runtime below. */ }
  const executable = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama app.exe')
  if (process.platform === 'win32' && executable && existsSync(executable)) {
    console.log('[Aarvis] Starting the installed Ollama app. AI status will update when it is ready.')
    const child = spawn(executable, [], { stdio: 'ignore', windowsHide: true })
    child.on('error', (error) => console.error(`[Aarvis] Ollama could not start: ${error.message}`))
    child.unref()
  } else console.warn('[Aarvis] Ollama is offline. Start it manually or install Ollama and download the configured model. Weather, tasks and connected services can still be used.')
}

async function healthy(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { Authorization: `Bearer ${env.AARVIS_CLI_TOKEN}` }, signal: AbortSignal.timeout(12_000),
    })
    return response.ok && (await response.json()).ok === true
  } catch { return false }
}

function available(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

function latest(directory) {
  return readdirSync(directory, { withFileTypes: true }).reduce((time, entry) => {
    const file = path.join(directory, entry.name)
    return Math.max(time, entry.isDirectory() ? latest(file) : statSync(file).mtimeMs)
  }, 0)
}

function stop(code = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill()
  if (ownsLock) {
    try { unlinkSync(lock) } catch (error) { console.error(`[Aarvis] Could not remove launcher lock: ${error.message}`) }
  }
  process.exitCode = code
}

function supervise(script) {
  let failures = 0
  function launch() {
    if (stopping) return
    const child = spawn(process.execPath, [path.join(root, 'scripts', script)], { cwd: root, env, stdio: 'inherit' })
    children.add(child)
    const started = Date.now()
    child.on('error', (error) => { console.error(`[Aarvis] ${script}: ${error.message}`); stop(1) })
    child.on('exit', (code) => {
      children.delete(child)
      if (stopping) return
      if (Date.now() - started > 60_000) failures = 0
      failures += 1
      if (failures > 3) { console.error(`[Aarvis] ${script} stopped repeatedly; inspect the error above. No alternate ports will be opened.`); stop(1); return }
      console.error(`[Aarvis] ${script} exited (${code}); reconnecting in 2 seconds (${failures}/3).`)
      setTimeout(launch, 2000)
    })
  }
  launch()
}

try {
  if (!Number.isInteger(webPort) || !Number.isInteger(backendPort) || webPort < 1 || backendPort < 1 || webPort > 65535 || backendPort > 65535 || webPort === backendPort) {
    throw new Error('Choose different valid AARVIS_WEB_PORT and AARVIS_CLI_PORT values.')
  }
  await ensureLocalAI()
  if (await healthy(webPort)) {
    console.log(`[Aarvis] Already running at http://localhost:${webPort}. Reusing the existing app; no duplicate instance.`)
    openApp()
  } else {
    mkdirSync(path.dirname(lock), { recursive: true })
    if (existsSync(lock)) {
      const owner = JSON.parse(readFileSync(lock, 'utf8'))
      let alive = false
      if (Number.isInteger(owner.pid) && owner.pid > 0) {
        try { process.kill(owner.pid, 0); alive = true } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      if (alive) throw new Error('Aarvis is already starting or recovering. Wait for http://localhost:5173; check its terminal if it does not respond.')
      unlinkSync(lock)
    }
    const descriptor = openSync(lock, 'wx', 0o600)
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid, webPort, backendPort }))
    closeSync(descriptor)
    ownsLock = true
    const backendUp = await healthy(backendPort)
    if (!await available(webPort)) throw new Error(`Port ${webPort} is occupied by another server. Close the duplicate app terminal; Aarvis will not silently move to another port.`)
    if (!backendUp && !await available(backendPort)) throw new Error(`Port ${backendPort} is occupied, but the Aarvis backend is not healthy. Inspect the existing backend terminal.`)
    const index = path.join(root, 'dist', 'index.html')
    const inputs = ['package.json', 'package-lock.json', 'vite.config.ts', 'index.html', '.env', '.aarvis/session-token']
      .map((name) => path.join(root, name)).filter(existsSync).map((file) => statSync(file).mtimeMs)
    const changedAt = Math.max(latest(path.join(root, 'src')), latest(path.join(root, 'public')), ...inputs)
    if (!existsSync(index) || statSync(index).mtimeMs < changedAt) {
      console.log('[Aarvis] Building the updated app once...')
      const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32',
      })
      if (result.error || result.status !== 0) throw new Error('Build failed. Resolve the errors above; the launcher has not installed or changed dependencies.')
    }
    if (!backendUp) supervise('aarvis-cli.mjs')
    supervise('serve.mjs')
    let ready = false
    for (let attempt = 0; attempt < 20 && !stopping; attempt += 1) {
      if (await healthy(webPort)) { ready = true; break }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (!ready) throw new Error('Aarvis did not become ready. Check the service errors above.')
    console.log(`[Aarvis] Ready. Open http://localhost:${webPort}. Connections, saved places and keys survive restarts.`)
    openApp()
  }
} catch (error) {
  console.error(`[Aarvis] ${error.message}`)
  stop(1)
}
process.on('SIGINT', () => stop())
process.on('SIGTERM', () => stop())
