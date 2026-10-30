import { randomUUID, timingSafeEqual } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGoogle } from './google.mjs'
import { createSpotify } from './spotify.mjs'
import { createTts } from './tts.mjs'
import { createPush } from './push.mjs'
import { getSessionToken } from './token.mjs'
import { getLocalContext as loadLocalContext, validLocation } from './local-context.mjs'
import { createPlaces } from './places.mjs'
import { createGooglePlatform } from './google-platform.mjs'
import { createTasks } from './tasks.mjs'
import { createDb } from './db.mjs'
import { createTwilio, normalizePhone } from './twilio.mjs'
import { createAgent } from './agent.mjs'
import { createWatchers } from './watchers.mjs'
import { createVault } from './vault.mjs'
import { createInstagram } from './instagram.mjs'
import { createTravel } from './travel.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (existsSync(path.join(projectRoot, '.env'))) process.loadEnvFile(path.join(projectRoot, '.env'))
const vault = createVault(projectRoot)
const db = createDb(projectRoot, undefined, vault)
{
  const dataDir = path.join(projectRoot, '.aarvis')
  const migrated = db.secrets.migrate() + ['google-tokens.json', 'spotify-tokens.json', 'google-platform.json', 'vapid.json', 'push-subscriptions.json']
    .filter((name) => { try { return vault.migrateFile(path.join(dataDir, name)) } catch { return false } }).length
  if (migrated) console.log(`[vault] Encrypted ${migrated} previously plaintext secret(s).`)
}
if (!db.kv.get('widgets:v2')) {
  for (const user of db.users.list()) {
    const widgets = [...db.settings.all(user.id).widgets]
    if (!widgets.includes('trip')) widgets.splice(1, 0, 'trip')
    for (const id of ['instagram', 'connections']) if (!widgets.includes(id)) widgets.push(id)
    db.settings.update(user.id, { widgets })
  }
  db.kv.set('widgets:v2', true)
}
const places = createPlaces(projectRoot)
const port = Number(process.env.AARVIS_CLI_PORT ?? 4179)
const google = createGoogle({ projectRoot, port, vault })
const googlePlatform = createGooglePlatform(projectRoot, fetch, vault)
const sharedTasks = createTasks(projectRoot)
// Without a fresh device fix, use the phone's latest reported position or the saved home address instead of a Toronto default.
const getLocalContext = async (location, user = db.users.ensureOwner()) => {
  if (!location) {
    try {
      const settings = db.settings.all(user.id)
      const point = await travel.whereIs(user.id, settings)
      if (point) {
        const context = await loadLocalContext({ latitude: point.latitude, longitude: point.longitude }, fetch, { googlePlatform })
        return { ...context, source: point.kind === 'live' ? 'device' : 'home', label: point.kind === 'live' ? 'Near you' : `Home · ${settings.homeAddress}` }
      }
    } catch (error) {
      console.error(`[Aarvis] Home location lookup failed: ${error.message}`)
    }
  }
  return loadLocalContext(location, fetch, { googlePlatform })
}
const spotify = createSpotify({ projectRoot, port, vault })
const tts = createTts()
const push = createPush({ projectRoot, vault })
const siriKey = process.env.AARVIS_SIRI_KEY ?? ''
const proposals = new Map()
const ollamaUrl = new URL(process.env.AARVIS_OLLAMA_URL ?? 'http://127.0.0.1:11434')
const ollamaModel = process.env.AARVIS_OLLAMA_MODEL ?? 'qwen3:4b-instruct-2507-q4_K_M'
const token = getSessionToken(projectRoot)
const allowedOrigin = /^(http:\/\/(localhost|127\.0\.0\.1):\d+|https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net)$/
const runningTasks = new Set()
let lastModelReady = 0
const tasks = new Map()
const maxPromptLength = 4000

if (
  ollamaUrl.protocol !== 'http:' ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(ollamaUrl.hostname)
) {
  console.error('AARVIS_OLLAMA_URL must point to a local Ollama server.')
  process.exit(1)
}

if (!ollamaModel.trim() || ollamaModel.length > 100) {
  console.error('AARVIS_OLLAMA_MODEL must be between 1 and 100 characters.')
  process.exit(1)
}

// Keys saved from Settings (database) win over .env so nothing needs a restart or file editing.
const keys = {
  gemini: () => db.secrets.get('gemini') || process.env.GEMINI_API_KEY || '',
  tavily: () => db.secrets.get('tavily') || process.env.TAVILY_API_KEY || '',
  geminiModels: () => [...new Set([process.env.AARVIS_GEMINI_MODEL || 'gemini-3.6-flash', process.env.AARVIS_GEMINI_FALLBACK || 'gemini-3.5-flash', 'gemini-3.1-flash-lite'])],
  muse: () => db.secrets.get('metaApiKey') || process.env.MODEL_API_KEY || '',
  // Contributor mode is ~12x cheaper but lets Meta train on what Aarvis sends; Standard keeps it private.
  museModel: () => process.env.AARVIS_MUSE_MODEL || (db.kv.get('muse:mode') === 'contributor' ? 'muse-spark-1.3-contributor' : 'muse-spark-1.3'),
}
const twilioClient = createTwilio(() => ({
  sid: db.secrets.get('twilioSid') || process.env.TWILIO_ACCOUNT_SID,
  token: db.secrets.get('twilioToken') || process.env.TWILIO_AUTH_TOKEN,
  from: db.secrets.get('twilioFrom') || process.env.TWILIO_FROM_NUMBER,
}))
// Remember the last call/text failure (e.g. trial limits) so Connections shows the real blocker until one succeeds.
const trackTwilio = (send) => async (...args) => {
  try {
    const result = await send(...args)
    db.kv.set('twilio:lastError', null)
    return result
  } catch (error) {
    db.kv.set('twilio:lastError', { message: error.message, trial: /trial/i.test(error.message), at: Date.now() })
    throw error
  }
}
const twilio = { ...twilioClient, call: trackTwilio(twilioClient.call), sms: trackTwilio(twilioClient.sms) }
const instagram = createInstagram(() => ({
  token: db.secrets.get('instagramToken'),
  appSecret: db.secrets.get('metaAppSecret'),
  verifyToken: db.secrets.get('instagramVerifyToken'),
}), { saveToken: (value, expires) => { db.secrets.set('instagramToken', value); db.kv.set('instagram:tokenExpires', expires) } })
const travel = createTravel({ db, google, googlePlatform, push })
const agent = createAgent({
  db, google, spotify, places, sharedTasks, push, twilio, keys, instagram, travel,
  getLocalContext: (location) => getLocalContext(location),
  directions: (destination, origin, location) => routeResult(places.directions(destination, origin, location)),
  screens: { sleep: () => sleepScreens(), wake: () => wakeScreens() },
  ollama: { url: ollamaUrl, model: ollamaModel },
})
const watchers = createWatchers({ db, google, push, twilio, agent, keys, travel, instagram, ollama: { url: ollamaUrl, model: ollamaModel } })
agent.setInstagramIngest((messages) => watchers.inboundInstagram(messages))

async function syncOwnerAccount() {
  const owner = db.users.ensureOwner()
  if (!google.status().connected || owner.email) return
  try {
    const { email } = await google.profile()
    db.users.update(owner.id, { email })
  } catch (error) {
    console.error(`[Aarvis] Could not read the Google account email: ${error.message}`)
  }
}

const userOf = (request) => db.users.resolve(String(request.headers['x-aarvis-user'] ?? '').slice(0, 100))

function runGit(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd ?? projectRoot,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `git ${args[0]} failed`)
  }
  return result.stdout.trim()
}

function sendJson(response, status, value, origin) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(origin ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Aarvis-User',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      Vary: 'Origin',
    } : {}),
  })
  response.end(JSON.stringify(value))
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > maxPromptLength + 1000) {
        reject(new Error('Request body is too large.'))
        request.destroy()
      }
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(body))
      } catch {
        reject(new Error('Request body must be valid JSON.'))
      }
    })
    request.on('error', reject)
  })
}

function spawnCopilot(worktreePath, prompt) {
  const executable = process.platform === 'win32' ? 'copilot.exe' : 'copilot'
  const instructions = [
    'Implement the user-requested code change in this isolated Git worktree only.',
    'Inspect relevant project instructions and code first, then make the smallest complete change.',
    'Run applicable tests or checks if dependencies are already available; do not install packages.',
    'Do not commit, push, publish, merge, or deploy. Do not access secrets or perform unrelated external actions.',
    'Summarize the files changed, checks run, and any limitations before finishing.',
    '',
    'User request:',
    prompt,
  ].join('\n')

  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '--autopilot',
      '--max-autopilot-continues',
      '10',
      '--no-ask-user',
      '-i',
      instructions,
    ], {
      cwd: worktreePath,
      stdio: 'inherit',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Copilot CLI exited with status ${code ?? 'unknown'}.`))
    })
  })
}

async function routeResult(result) {
  if (!result?.mapsUrl || !('routeOrigin' in result)) return result
  const { routeOrigin, ...publicResult } = result
  if (!googlePlatform.status().configured) return { ...publicResult, route: null, routeNotice: 'Live ETA needs a Google Maps Platform key. Open Maps for traffic and directions.' }
  if (!routeOrigin) return { ...publicResult, route: null, routeNotice: 'Choose a starting place or allow location to check a live driving ETA.', answer: 'Google Routes needs a starting place or permitted device location to check the driving ETA. Choose From in Places, or open Google Maps to select a start there.' }
  try {
    const route = await googlePlatform.route(routeOrigin, result.destination)
    return {
      ...publicResult, route, routeNotice: '',
      answer: `${route.durationMinutes} minutes driving to ${result.destination}, ${route.distanceKm} km, according to Google Maps with current traffic. Checked ${new Date(route.checkedAt).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }).replace(/\.$/, '')}. Times can change; open Maps before leaving.`,
    }
  } catch (error) {
    const routeNotice = error instanceof Error ? error.message : 'Google Routes is unavailable.'
    console.error(`[Aarvis] ${routeNotice}`)
    return { ...publicResult, route: null, routeNotice, answer: `I could not check a live ETA: ${routeNotice} You can still open Google Maps for this route.` }
  }
}

async function placeCommand(prompt, location) {
  return routeResult(places.command(prompt, location))
}

async function handleCodeTask(taskId, prompt) {
  const branch = `aarvis/task-${taskId}`
  const worktreePath = path.join(os.tmpdir(), 'aarvis-worktrees', taskId)
  const task = { id: taskId, branch, worktreePath, status: 'running' }
  tasks.set(taskId, task)
  runningTasks.add(taskId)
  console.log(`\n[Aarvis] Starting ${taskId}: ${prompt}`)

  try {
    mkdirSync(path.dirname(worktreePath), { recursive: true })
    runGit(['worktree', 'add', '-b', branch, worktreePath, 'HEAD'])
    console.log(`[Aarvis] Created isolated branch ${branch}`)
    await spawnCopilot(worktreePath, prompt)
    task.status = 'complete'
    task.message = 'Copilot finished. Review this isolated worktree before adopting changes.'
    console.log(`\n[Aarvis] Finished. Review changes in ${worktreePath}`)
    console.log(`[Aarvis] Compare against the starting commit with: git -C "${worktreePath}" diff HEAD`)
  } catch (error) {
    task.status = 'failed'
    task.message = error instanceof Error ? error.message : 'The coding task failed.'
    console.error(`\n[Aarvis] ${task.message}`)
    console.error(`[Aarvis] The worktree, if created, was kept for inspection: ${worktreePath}`)
  } finally {
    runningTasks.delete(taskId)
    tasks.set(taskId, task)
    if (tasks.size > 25) tasks.delete(tasks.keys().next().value)
  }
  return task
}

async function ollamaJson(system, prompt) {
  const response = await fetch(new URL('/api/chat', ollamaUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({
      model: ollamaModel,
      stream: false,
      think: false,
      keep_alive: '60m',
      format: 'json',
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      options: { temperature: 0 },
    }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new Error(result?.error ?? `Ollama returned HTTP ${response.status}.`)
  try {
    return JSON.parse(result.message.content)
  } catch {
    throw new Error('The local AI did not return a usable answer. Please rephrase and try again.')
  }
}

const pad = (value) => String(value).padStart(2, '0')
const localStamp = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00`

async function proposeEvent(prompt) {
  const now = new Date()
  const parsed = await ollamaJson(
    `Extract a calendar event from the request. Current local date and time: ${localStamp(now)} (${now.toLocaleDateString('en-US', { weekday: 'long' })}). Reply with JSON only: {"title": string, "start": "YYYY-MM-DDTHH:mm", "durationMinutes": number}. The title must be a short noun phrase such as "Dentist appointment" or "Team meeting", never including the date, the time, or words like schedule, book, or add. Resolve relative dates like tomorrow or next Friday. Default duration is 60. If the request lacks a clear date or time, reply {"error": "reason"}.`,
    prompt,
  )
  if (parsed.error) throw new Error(String(parsed.error))
  const start = new Date(String(parsed.start))
  const minutes = Number(parsed.durationMinutes) || 60
  if (typeof parsed.title !== 'string' || !parsed.title.trim() || Number.isNaN(start.getTime()) || minutes < 5 || minutes > 1440) {
    throw new Error('I could not work out the event title and time. Please say it again with a date and time.')
  }
  const end = new Date(start.getTime() + minutes * 60_000)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const proposal = { kind: 'event', title: parsed.title.trim().slice(0, 200), start: localStamp(start), end: localStamp(end), timeZone }
  const when = start.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return { proposal, summary: `${proposal.title} on ${when} for ${minutes} minutes` }
}

async function proposeDraft(prompt) {
  const parsed = await ollamaJson(
    'Write an email draft from the request. Reply with JSON only: {"to": string, "subject": string, "body": string}. Use the recipient email address exactly as stated; if no email address is given, reply {"error": "reason"}. Write the body in plain, polite text signed "Aaron".',
    prompt,
  )
  if (parsed.error) throw new Error(String(parsed.error))
  if (typeof parsed.to !== 'string' || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(parsed.to.trim()) ||
    typeof parsed.subject !== 'string' || typeof parsed.body !== 'string' || !parsed.body.trim()) {
    throw new Error('I need the recipient’s email address to draft that message.')
  }
  const proposal = { kind: 'draft', to: parsed.to.trim(), subject: parsed.subject.trim().slice(0, 200), body: parsed.body.trim().slice(0, 5000) }
  return { proposal, summary: `A draft to ${proposal.to} with subject ${proposal.subject}. It will be saved as a draft, not sent` }
}

// Sleep mode makes the Aarvis window fullscreen where it is and powers the other monitors off over DDC/CI,
// without changing the Windows display layout. The work is done by scripts/displays.ps1, which keeps its state in .aarvis/.
const displayLayoutFile = path.join(projectRoot, '.aarvis', 'sleep-state.json')
let displayOperation = Promise.resolve()

function runDisplays(action) {
  if (process.platform !== 'win32') throw new Error('Sleep mode is only supported on Windows.')
  const operation = displayOperation.then(() => new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(projectRoot, 'scripts', 'displays.ps1'),
      '-Action', action, '-Root', projectRoot,
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-8000) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `Display ${action} failed (exit ${code}).`))
    })
  }))
  displayOperation = operation.catch((error) => { console.error('Display operation failed:', error.message) })
  return operation
}

async function sleepScreens() {
  await runDisplays('sleep')
}

async function wakeScreens() {
  await runDisplays('wake')
}

async function siriAnswer(text) {
  const t = text.trim()
  if (/^(?:good ?night|go to sleep|turn off (?:the |my )?(?:monitors?|screens?|displays?)|(?:monitors?|screens?|displays?) off)\b/i.test(t)) {
    await sleepScreens()
    return 'Goodnight, Master. Your other screens are off and Aarvis is dimmed. Say wake up when you want them back.'
  }
  if (/^(?:wake up|wake the (?:monitors?|screens?|displays?)|(?:monitors?|screens?|displays?) on|turn on (?:the |my )?(?:monitors?|screens?|displays?))\b/i.test(t)) {
    await wakeScreens()
    return 'Welcome back, Master. Your screens are on.'
  }
  const result = await agent.chat({ prompt: t, surface: 'siri', voice: true })
  return result.reply
}

function siriKeyValid(request) {
  const supplied = Buffer.from(String(request.headers['x-aarvis-key'] ?? '').trim().toLowerCase())
  const expected = Buffer.from(siriKey.toLowerCase())
  return Boolean(siriKey) && supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

// iPhone Shortcuts automations ("When I leave Home" / "When I arrive Home") post here, so Aarvis knows you left
// even when no app is open. Body: { "event": "leave" | "arrive" | "update", "latitude"?: n, "longitude"?: n }
async function handleSiriLocation(request, response) {
  if (!siriKeyValid(request)) {
    sendJson(response, 401, { error: 'Invalid Aarvis key.' })
    return
  }
  const body = await readJson(request)
  const event = ['leave', 'arrive', 'update'].includes(body.event) ? body.event : 'update'
  const latitude = Number(body.latitude)
  const longitude = Number(body.longitude)
  const point = Number.isFinite(latitude) && Number.isFinite(longitude) && validLocation({ latitude, longitude }) ? { latitude, longitude, source: 'shortcut' } : {}
  const owner = db.users.ensureOwner()
  const result = await travel.onLocation(owner, point, { event })
  sendJson(response, 200, { ok: true, answer: result.trip ? `${result.trip.driveMinutes} minutes to ${result.trip.to}.` : 'Got it.' })
}

async function handleSiri(request, response) {
  console.log(`[siri] request received at ${new Date().toLocaleTimeString()}`)
  if (!siriKeyValid(request)) {
    sendJson(response, 401, { error: 'Invalid Aarvis key.' })
    return
  }
  const body = await readJson(request)
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > 500) {
    sendJson(response, 400, { answer: 'I did not catch that, Master.' })
    return
  }
  const answer = await siriAnswer(text.replace(/^(hey\s+)?aarvis[,.\s]*/i, ''))
  sendJson(response, 200, { answer: answer.replace(/\p{Extended_Pictographic}/gu, '').trim() })
}

async function handleGoogleRoute(request, response, origin) {
  const url = request.url ?? ''
  if (request.method === 'GET' && url === '/api/google/status') {
    sendJson(response, 200, google.status(), origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/google/start') {
    sendJson(response, 200, { url: google.startAuth() }, origin)
    return true
  }
  if (request.method === 'GET' && url === '/api/google/week') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + 7)
    sendJson(response, 200, { events: await google.listEvents(start.toISOString(), end.toISOString(), 60) }, origin)
    return true
  }
  if (request.method === 'GET' && url === '/api/google/briefing') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + 2)
    const [events, inbox] = await Promise.all([
      google.listEvents(start.toISOString(), end.toISOString()),
      google.inboxSummary(),
    ])
    sendJson(response, 200, { events, inbox }, origin)
    return true
  }
  if (request.method === 'POST' && (url === '/api/google/propose' || url === '/api/google/confirm')) {
    const body = await readJson(request)
    if (url === '/api/google/propose') {
      if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > maxPromptLength) {
        throw new Error(`Prompt must be 1-${maxPromptLength} characters.`)
      }
      if (!google.status().connected) throw new Error('Google is not connected.')
      const result = body.kind === 'draft' ? await proposeDraft(body.prompt.trim()) : await proposeEvent(body.prompt.trim())
      const id = randomUUID()
      proposals.set(id, { ...result.proposal, expires: Date.now() + 10 * 60_000 })
      if (proposals.size > 20) proposals.delete(proposals.keys().next().value)
      sendJson(response, 200, { id, summary: result.summary, kind: result.proposal.kind }, origin)
      return true
    }
    const proposal = proposals.get(body.id)
    proposals.delete(body.id)
    if (!proposal || proposal.expires < Date.now()) throw new Error('That request expired. Please ask again.')
    if (proposal.kind === 'event') {
      await google.createEvent(proposal)
      sendJson(response, 200, { message: `${proposal.title} has been added to your Google Calendar.` }, origin)
    } else {
      await google.createDraft(proposal)
      sendJson(response, 200, { message: `The draft to ${proposal.to} is saved in Gmail. I have not sent it.` }, origin)
    }
    return true
  }
  return false
}

async function handleSpotifyRoute(request, response, origin) {
  const url = request.url ?? ''
  // The surface that asked decides where music plays: 'phone' (iPhone) or 'pc' (this PC's Chrome player).
  const whereOf = (body, fallback) => (body.where === 'phone' || body.where === 'pc' ? body.where : fallback)
  if (request.method === 'GET' && url === '/api/spotify/status') {
    sendJson(response, 200, spotify.status(), origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/start') {
    sendJson(response, 200, { url: spotify.startAuth() }, origin)
    return true
  }
  if (request.method === 'GET' && url === '/api/spotify/web-token') {
    sendJson(response, 200, await spotify.webToken(), origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/play') {
    const body = await readJson(request)
    if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 200) throw new Error('Tell me what to play.')
    if (body.deviceId !== undefined && (typeof body.deviceId !== 'string' || !/^[\w-]{1,100}$/.test(body.deviceId))) throw new Error('Pick a device.')
    sendJson(response, 200, { message: await spotify.play(body.query.trim(), body.kind, whereOf(body), body.deviceId) }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/control') {
    const body = await readJson(request)
    const deviceId = typeof body.deviceId === 'string' && /^[\w-]{1,100}$/.test(body.deviceId) ? body.deviceId : undefined
    sendJson(response, 200, { message: await spotify.control(body.action, { deviceId, where: whereOf(body, body.phone === true ? 'phone' : undefined) }) }, origin)
    return true
  }
  if (request.method === 'GET' && url === '/api/spotify/now') {
    sendJson(response, 200, await spotify.nowPlaying(), origin)
    return true
  }
  if (request.method === 'GET' && url === '/api/spotify/devices') {
    sendJson(response, 200, { devices: await spotify.deviceList() }, origin)
    return true
  }
  if (request.method === 'GET' && url.startsWith('/api/spotify/search?')) {
    const q = (new URL(url, 'http://127.0.0.1').searchParams.get('q') ?? '').trim()
    if (!q || q.length > 100) throw new Error('Type what you want to search for.')
    sendJson(response, 200, { tracks: await spotify.searchTracks(q) }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/transfer') {
    const body = await readJson(request)
    if (typeof body.deviceId !== 'string' || !/^[\w-]{1,100}$/.test(body.deviceId)) throw new Error('Pick a device.')
    await spotify.transfer(body.deviceId, body.play !== false)
    sendJson(response, 200, { message: 'Switched device.' }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/play-uri') {
    const body = await readJson(request)
    if (typeof body.uri !== 'string' || !/^spotify:(track|album|playlist|artist):[A-Za-z0-9]{22}$/.test(body.uri)) throw new Error('That is not a Spotify item.')
    if (body.deviceId !== undefined && (typeof body.deviceId !== 'string' || !/^[\w-]{1,100}$/.test(body.deviceId))) throw new Error('Pick a device.')
    await spotify.playUri(body.uri, body.deviceId, whereOf(body, 'phone'))
    sendJson(response, 200, { message: 'Playing.' }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/shuffle') {
    const body = await readJson(request)
    const deviceId = typeof body.deviceId === 'string' && /^[\w-]{1,100}$/.test(body.deviceId) ? body.deviceId : undefined
    await spotify.setShuffle(body.on === true, deviceId, whereOf(body, 'phone'))
    sendJson(response, 200, { message: body.on === true ? 'Shuffle on.' : 'Shuffle off.' }, origin)
    return true
  }
  return false
}

function handleSpotifyCallback(request, response) {
  const params = new URL(request.url, 'http://127.0.0.1').searchParams
  const code = params.get('code')
  const state = params.get('state')
  const finish = (message, ok) => {
    response.writeHead(ok ? 302 : 400, ok
      ? { Location: 'http://localhost:5173/?spotify=connected', 'Cache-Control': 'no-store' }
      : { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(ok ? undefined : message)
  }
  if (!code || !state) {
    finish('Spotify sign-in was cancelled or incomplete. Close this tab and try again from Aarvis.', false)
    return
  }
  spotify.finishAuth(code, state).then(
    () => finish('', true),
    (error) => finish(error instanceof Error ? error.message : 'Spotify sign-in failed.', false),
  )
}

function handleGoogleCallback(request, response) {
  const params = new URL(request.url, 'http://localhost').searchParams
  const code = params.get('code')
  const state = params.get('state')
  const finish = (message, ok) => {
    response.writeHead(ok ? 302 : 400, ok
      ? { Location: 'http://localhost:5173/?google=connected', 'Cache-Control': 'no-store' }
      : { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(ok ? undefined : message)
  }
  if (!code || !state) {
    finish('Google sign-in was cancelled or incomplete. Close this tab and try again from Aarvis.', false)
    return
  }
  google.finishAuth(code, state).then(
    () => finish('', true),
    (error) => finish(error instanceof Error ? error.message : 'Google sign-in failed.', false),
  )
}

function handleRequest(request, response) {
  handleRequestInner(request, response).catch((error) => {
    if (!response.headersSent) {
      sendJson(response, 500, { error: error instanceof Error ? error.message : 'Unexpected error.' })
    }
  })
}

function readForm(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > 20_000) {
        reject(new Error('Request body is too large.'))
        request.destroy()
      }
    })
    request.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))))
    request.on('error', reject)
  })
}

const publicUrl = () => (db.secrets.get('publicUrl') || process.env.AARVIS_PUBLIC_URL || '').replace(/\/+$/, '')

function readRaw(request, limit = 200_000) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { reject(new Error('Request body is too large.')); request.destroy(); return }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

// The only routes reachable from the internet (Tailscale Funnel maps https://<pc>:8443/hooks → here).
// Each one proves its sender with an HMAC signature; nothing else on this server is exposed publicly.
async function handleHooks(request, response) {
  const url = new URL(request.url, 'http://localhost')
  if (request.method === 'POST' && (url.pathname === '/hooks/twilio/sms' || url.pathname === '/twilio/sms')) {
    const params = await readForm(request)
    const base = publicUrl()
    if (!base || !twilio.validSignature(`${base}${url.pathname}`, params, request.headers['x-twilio-signature'])) {
      response.writeHead(403).end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/xml' }).end('<Response/>')
    watchers.inboundText({ from: params.From ?? 'unknown', body: params.Body ?? '' }).catch((error) => console.error(`[twilio] ${error.message}`))
    return
  }
  if (url.pathname === '/hooks/instagram' && request.method === 'GET') {
    const challenge = instagram.verifyChallenge(url.searchParams)
    if (challenge === null) { response.writeHead(403).end(); return }
    response.writeHead(200, { 'Content-Type': 'text/plain' }).end(String(challenge).slice(0, 200))
    return
  }
  if (url.pathname === '/hooks/instagram' && request.method === 'POST') {
    const raw = await readRaw(request)
    if (!instagram.validSignature(raw, request.headers['x-hub-signature-256'])) { response.writeHead(403).end(); return }
    response.writeHead(200).end('EVENT_RECEIVED')
    let payload = null
    try { payload = JSON.parse(raw.toString('utf8')) } catch { return }
    const messages = instagram.parseWebhook(payload)
    for (const message of messages) {
      if (message.direction === 'in') {
        const known = db.instagram.threads().find((thread) => thread.threadId === message.threadId)?.name
        message.senderName = known || await instagram.profile(message.senderId)
      }
    }
    watchers.inboundInstagram(messages).catch((error) => console.error(`[instagram] ${error.message}`))
    return
  }
  response.writeHead(404).end()
}

const keyStatus = () => ({
  gemini: Boolean(keys.gemini()),
  geminiModel: keys.geminiModels()[0],
  tavily: Boolean(keys.tavily()),
  muse: { configured: Boolean(keys.muse()), model: keys.museModel(), mode: db.kv.get('muse:mode') === 'contributor' ? 'contributor' : 'standard' },
  twilio: twilio.status(),
  instagram: instagram.status(),
  publicUrl: publicUrl(),
  webhooks: publicUrl() ? { twilioSms: `${publicUrl()}/hooks/twilio/sms`, instagram: `${publicUrl()}/hooks/instagram` } : null,
  vault: 'AES-256-GCM, key protected by Windows DPAPI',
  ollama: ollamaModel,
})

const ownerOnly = (user) => { if (user.role !== 'owner') throw new Error('Only the main account can change connections.') }

async function handleAgentRoute(request, response, origin) {
  const url = new URL(request.url, 'http://localhost')
  const route = `${request.method} ${url.pathname}`
  const user = userOf(request)
  const body = request.method === 'POST' ? await readJson(request) : {}
  switch (route) {
    case 'POST /api/agent/chat': {
      if (body.location !== undefined && body.location !== null && !validLocation(body.location)) throw new Error('Invalid location coordinates.')
      const surface = ['pc', 'phone'].includes(body.surface) ? body.surface : 'pc'
      sendJson(response, 200, await agent.chat({ userId: user.id, prompt: body.prompt, location: body.location ?? undefined, surface, voice: body.voice === true, deep: typeof body.deep === 'boolean' ? body.deep : undefined, spotifyDeviceId: typeof body.spotifyDeviceId === 'string' ? body.spotifyDeviceId : undefined }), origin)
      return true
    }
    case 'GET /api/agent/history':
      sendJson(response, 200, { messages: db.messages.recent(user.id, 60) }, origin)
      return true
    case 'POST /api/agent/reset':
      agent.reset(user.id)
      sendJson(response, 200, { ok: true }, origin)
      return true
    case 'GET /api/agent/overview': {
      const settings = db.settings.all(user.id)
      sendJson(response, 200, {
        user, users: db.users.list(), settings, keys: keyStatus(),
        feed: db.feed.list(user.id, 40), reminders: db.reminders.pending(user.id), memories: db.memories.list(user.id),
        services: { google: google.status(), spotify: spotify.status(), maps: googlePlatform.status(), instagram: instagram.status() },
        pending: db.actions.pending(user.id), presence: db.kv.get(`presence:${user.id}`) ?? null,
      }, origin)
      return true
    }
    case 'GET /api/feed':
      sendJson(response, 200, { feed: db.feed.list(user.id, 40) }, origin)
      return true
    case 'POST /api/feed/read':
      if (Array.isArray(body.ids)) db.feed.markRead(user.id, body.ids.map(Number).filter(Number.isInteger))
      else db.feed.markAllRead(user.id)
      sendJson(response, 200, { feed: db.feed.list(user.id, 40) }, origin)
      return true
    case 'POST /api/feed/remove':
      db.feed.remove(user.id, Number(body.id))
      sendJson(response, 200, { feed: db.feed.list(user.id, 40) }, origin)
      return true
    case 'POST /api/users': {
      if (body.action === 'create') db.users.create(body.name)
      else if (body.action === 'rename') db.users.update(db.users.resolve(body.id).id, { name: body.name })
      else if (body.action === 'remove') db.users.remove(String(body.id))
      else throw new Error('Unknown profile action.')
      sendJson(response, 200, { users: db.users.list() }, origin)
      return true
    }
    case 'POST /api/settings': {
      const patch = { ...(body.settings ?? {}) }
      if (typeof patch.phoneNumber === 'string' && patch.phoneNumber.trim()) {
        patch.phoneNumber = normalizePhone(patch.phoneNumber)
        if (!patch.phoneNumber) throw new Error('Enter your phone number with area code, e.g. +1 416 555 0123.')
      }
      if (patch.widgets !== undefined && (!Array.isArray(patch.widgets) || patch.widgets.some((item) => typeof item !== 'string'))) throw new Error('Widgets must be a list.')
      if (patch.eventAlertMinutes !== undefined) patch.eventAlertMinutes = Math.min(Math.max(Math.round(Number(patch.eventAlertMinutes) || 0), 0), 240)
      if (patch.homeAddress !== undefined) {
        patch.homeAddress = String(patch.homeAddress ?? '').trim().slice(0, 200)
        if (patch.homeAddress && !await travel.geocode(patch.homeAddress)) throw new Error('I could not find that home address on the map. Try adding the city.')
        db.kv.set(`presence:${user.id}`, null)
      }
      if (patch.thinking !== undefined && !['auto', 'fast', 'deep'].includes(patch.thinking)) throw new Error('Thinking must be auto, fast or deep.')
      if (patch.museRole !== undefined && !['deep', 'primary', 'backup', 'off'].includes(patch.museRole)) throw new Error('Muse role must be deep, primary, backup or off.')
      sendJson(response, 200, { settings: db.settings.update(user.id, patch) }, origin)
      return true
    }
    case 'POST /api/memories/remove':
      db.memories.remove(user.id, Number(body.id))
      sendJson(response, 200, { memories: db.memories.list(user.id) }, origin)
      return true
    case 'POST /api/reminders/cancel':
      db.reminders.cancel(user.id, Number(body.id))
      sendJson(response, 200, { reminders: db.reminders.pending(user.id) }, origin)
      return true
    case 'GET /api/keys':
      sendJson(response, 200, keyStatus(), origin)
      return true
    case 'POST /api/keys': {
      ownerOnly(user)
      const fields = { gemini: 'gemini', tavily: 'tavily', metaApiKey: 'metaApiKey', twilioSid: 'twilioSid', twilioToken: 'twilioToken', twilioFrom: 'twilioFrom', publicUrl: 'publicUrl', instagramToken: 'instagramToken', metaAppSecret: 'metaAppSecret' }
      for (const [field, name] of Object.entries(fields)) {
        if (typeof body[field] !== 'string') continue
        const value = body[field].trim()
        if (value.length > (field === 'instagramToken' ? 1000 : 300)) throw new Error(`${field} is too long.`)
        if (field === 'publicUrl' && value && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(value.replace(/\/+$/, ''))) throw new Error('Public URL must look like https://your-pc.tailnet.ts.net')
        if (field === 'twilioFrom' && value && !normalizePhone(value)) throw new Error('Twilio number must include the country code, e.g. +14165550123.')
        if (field === 'metaAppSecret' && value && !/^[a-f0-9]{32}$/i.test(value)) throw new Error('The Meta app secret is a 32-character code from App settings → Basic.')
        if (field === 'metaApiKey') db.kv.set('muse:lastError', null)
        db.secrets.set(name, field === 'twilioFrom' && value ? normalizePhone(value) : value)
        if (field === 'instagramToken') { db.kv.set('instagram:me', null); db.kv.set('instagram:tokenExpires', value ? Date.now() + 50 * 86_400_000 : 0) }
      }
      if (body.museMode !== undefined) {
        if (!['standard', 'contributor'].includes(body.museMode)) throw new Error('Muse mode must be standard or contributor.')
        db.kv.set('muse:mode', body.museMode)
      }
      if (db.secrets.get('instagramToken') && !db.secrets.get('instagramVerifyToken')) db.secrets.set('instagramVerifyToken', randomUUID().replace(/-/g, ''))
      sendJson(response, 200, keyStatus(), origin)
      return true
    }
    case 'GET /api/actions':
      sendJson(response, 200, { pending: db.actions.pending(user.id) }, origin)
      return true
    case 'POST /api/actions/confirm':
      sendJson(response, 200, { result: await agent.confirmAction(user.id, Number(body.id)), pending: db.actions.pending(user.id) }, origin)
      return true
    case 'POST /api/actions/cancel':
      agent.cancelAction(user.id, Number(body.id))
      sendJson(response, 200, { pending: db.actions.pending(user.id) }, origin)
      return true
    case 'POST /api/location': {
      const point = { latitude: Number(body.latitude), longitude: Number(body.longitude), accuracy: Number.isFinite(Number(body.accuracy)) ? Number(body.accuracy) : null, source: body.source === 'pc' ? 'pc' : 'phone' }
      if (!validLocation(point)) throw new Error('Invalid location coordinates.')
      if (!db.settings.all(user.id).shareLocation) { sendJson(response, 200, { ignored: true }, origin); return true }
      sendJson(response, 200, await travel.onLocation(user, point), origin)
      return true
    }
    case 'POST /api/trip':
      sendJson(response, 200, await travel.planTrip(user.id, db.settings.all(user.id), { destination: typeof body.destination === 'string' ? body.destination.slice(0, 300) : undefined }), origin)
      return true
    case 'GET /api/twilio/account':
      ownerOnly(user)
      sendJson(response, 200, await twilio.account(), origin)
      return true
    case 'POST /api/twilio/claim': {
      ownerOnly(user)
      const account = await twilio.account()
      let number = account.numbers[0]
      if (!number) {
        if (account.type === 'Trial' && !account.verified.length) throw new Error('Twilio needs your cell verified first: console.twilio.com → Phone Numbers → Verified Caller IDs → add your number, then press this again.')
        number = await twilio.claimNumber({ smsUrl: publicUrl() ? `${publicUrl()}/hooks/twilio/sms` : undefined })
      } else if (publicUrl()) {
        await twilio.pointSmsAt(number.sid, `${publicUrl()}/hooks/twilio/sms`)
      }
      db.secrets.set('twilioFrom', number.number)
      db.kv.set('twilio:lastError', null)
      sendJson(response, 200, { number: number.number, keys: keyStatus() }, origin)
      return true
    }
    case 'POST /api/instagram/test': {
      ownerOnly(user)
      const me = await instagram.me()
      db.kv.set('instagram:me', me)
      db.kv.set('instagram:lastSync', 0)
      const synced = await agent.syncInstagram().catch((error) => { throw new Error(`Connected as @${me.username}, but reading DMs failed: ${error.message}`) })
      sendJson(response, 200, { username: me.username, synced, threads: db.instagram.threads().length }, origin)
      return true
    }
    case 'GET /api/instagram/setup':
      ownerOnly(user)
      sendJson(response, 200, { callbackUrl: publicUrl() ? `${publicUrl()}/hooks/instagram` : null, verifyToken: db.secrets.get('instagramVerifyToken') || null, status: instagram.status() }, origin)
      return true
    case 'GET /api/instagram/threads':
      sendJson(response, 200, { threads: db.instagram.threads() }, origin)
      return true
    case 'GET /api/connections': {
      const settings = db.settings.all(user.id)
      const presence = db.kv.get(`presence:${user.id}`)
      sendJson(response, 200, {
        gemini: { ready: Boolean(keys.gemini()), detail: keys.geminiModels()[0] },
        muse: (() => {
          const problem = db.kv.get('muse:lastError')
          const blocked = problem && [401, 402, 403].includes(problem.status)
          return { ready: Boolean(keys.muse()) && !blocked, detail: !keys.muse() ? '' : blocked ? (problem.status === 402 ? 'Add billing at dev.meta.ai/billing' : 'Key rejected') : `${keys.museModel()} · ${settings.museRole ?? 'deep'}` }
        })(),
        google: { ready: google.status().connected, detail: google.status().connected ? 'Gmail + Calendar' : '' },
        spotify: { ready: spotify.status().connected },
        maps: { ready: googlePlatform.status().configured },
        tavily: { ready: Boolean(keys.tavily()) },
        twilio: (() => {
          const status = twilio.status()
          const problem = db.kv.get('twilio:lastError')
          const ready = status.configured && Boolean(settings.phoneNumber) && !problem
          const detail = ready ? status.from
            : !status.linked ? 'Add Twilio keys'
              : !settings.phoneNumber ? 'Add your cell in settings'
                : !status.configured ? 'Verify your cell in Twilio, then Claim'
                  : problem.trial ? 'Upgrade Twilio (trial blocks custom calls/texts) · push used instead'
                    : problem.message.slice(0, 120)
          return { ready, detail }
        })(),
        instagram: { ready: instagram.status().configured, detail: instagram.status().configured ? (db.kv.get('instagram:me')?.username ? `@${db.kv.get('instagram:me').username}` : '') : 'Not set up yet' },
        webhooks: { ready: Boolean(publicUrl()), detail: publicUrl() },
        location: { ready: Boolean(settings.homeAddress), detail: presence?.atHome === true ? 'home' : presence?.atHome === false ? 'out' : '' },
        push: { ready: push.info().subscribed > 0, detail: `${push.info().subscribed} device(s)` },
      }, origin)
      return true
    }
    case 'POST /api/agent/test-contact': {
      const channel = ['call', 'sms', 'push'].includes(body.channel) ? body.channel : 'push'
      const settings = db.settings.all(user.id)
      sendJson(response, 200, { result: await agent.contact(user, settings, channel, 'This is a test from Aarvis. Your alerts are working.') }, origin)
      return true
    }
    case 'POST /api/agent/check-mail':
      await watchers.runGmail()
      sendJson(response, 200, { feed: db.feed.list(user.id, 40) }, origin)
      return true
    default:
      return false
  }
}

async function handleRequestInner(request, response) {
  if (request.url?.startsWith('/hooks/') || (request.method === 'POST' && request.url === '/twilio/sms')) {
    try {
      await handleHooks(request, response)
    } catch (error) {
      if (!response.headersSent) response.writeHead(400).end()
    }
    return
  }
  if (request.method === 'POST' && request.url === '/api/siri/location') {
    try {
      await handleSiriLocation(request, response)
    } catch (error) {
      if (!response.headersSent) sendJson(response, 400, { error: error instanceof Error ? error.message : 'Bad request.' })
    }
    return
  }
  if (request.method === 'GET' && request.url?.startsWith('/auth/google/callback')) {
    handleGoogleCallback(request, response)
    return
  }
  if (request.method === 'GET' && request.url?.startsWith('/auth/spotify/callback')) {
    handleSpotifyCallback(request, response)
    return
  }
  if (request.method === 'POST' && request.url === '/api/siri') {
    try {
      await handleSiri(request, response)
    } catch (error) {
      if (!response.headersSent) sendJson(response, 200, { answer: error instanceof Error ? error.message : 'Something went wrong.' })
    }
    return
  }
  const origin = request.headers.origin
  if (origin && !allowedOrigin.test(origin)) {
    sendJson(response, 403, { error: 'Requests must come from the local Aarvis app.' })
    return
  }
  if (request.method === 'OPTIONS') {
    if (!origin || !allowedOrigin.test(origin)) {
      sendJson(response, 403, { error: 'Requests must come from the local Aarvis app.' })
      return
    }
    sendJson(response, 204, {}, origin)
    return
  }
  if (request.headers.authorization !== `Bearer ${token}`) {
    sendJson(response, 401, { error: 'Invalid CLI session token.' }, origin)
    return
  }
  const agentPaths = ['/api/agent/', '/api/feed', '/api/users', '/api/settings', '/api/memories/', '/api/reminders/', '/api/keys', '/api/actions', '/api/location', '/api/trip', '/api/twilio/', '/api/instagram/', '/api/connections']
  if (agentPaths.some((prefix) => request.url?.startsWith(prefix))) {
    try {
      if (!(await handleAgentRoute(request, response, origin))) sendJson(response, 404, { error: 'Not found.' }, origin)
    } catch (error) {
      if (!response.headersSent) sendJson(response, 400, { error: error instanceof Error ? error.message : 'Request failed.' }, origin)
    }
    return
  }
  if (request.method === 'GET' && request.url === '/api/health') {
    // Voice generation can briefly starve Ollama's tag list, so a recent "ready" answer is kept for a minute instead of flapping.
    const modelReady = await fetch(new URL('/api/tags', ollamaUrl), { signal: AbortSignal.timeout(8000) })
      .then((result) => result.json())
      .then((tags) => tags.models?.some((model) => model.name === ollamaModel || model.name === `${ollamaModel}:latest`) ?? false)
      .catch(() => false)
    if (modelReady) lastModelReady = Date.now()
    sendJson(response, 200, {
      ok: true,
      active: runningTasks.size > 0,
      ai: keys.gemini()
        ? { provider: 'gemini', model: keys.geminiModels()[0], ready: true, fallback: { provider: 'ollama', model: ollamaModel, ready: modelReady } }
        : { provider: 'ollama', model: ollamaModel, ready: modelReady || Date.now() - lastModelReady < 60_000 },
      services: { google: google.status(), spotify: spotify.status(), maps: googlePlatform.status() },
    }, origin)
    return
  }
  if (request.url?.startsWith('/api/system/')) {
    try {
      if (request.method === 'GET' && request.url === '/api/system/state') {
        sendJson(response, 200, { sleeping: existsSync(displayLayoutFile) }, origin)
      } else if (request.method === 'POST' && request.url === '/api/system/sleep') {
        await sleepScreens()
        sendJson(response, 200, { sleeping: true, message: 'Sleep mode on. Your other screens are off.' }, origin)
      } else if (request.method === 'POST' && request.url === '/api/system/wake') {
        await wakeScreens()
        sendJson(response, 200, { sleeping: false, message: 'Welcome back. Your screens are on.' }, origin)
      } else {
        sendJson(response, 404, { error: 'Not found.' }, origin)
      }
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Display change failed.' }, origin)
    }
    return
  }
  if (request.url?.startsWith('/api/spotify/')) {
    handleSpotifyRoute(request, response, origin).then((handled) => {
      if (!handled) sendJson(response, 404, { error: 'Not found.' }, origin)
    }).catch((error) => {
      if (!response.headersSent) {
        // 409 tells the phone its iPhone is not visible to Spotify, so it can offer to open the Spotify app.
        sendJson(response, error?.code === 'NO_PHONE' || error?.code === 'NO_PC' ? 409 : 400, { error: error instanceof Error ? error.message : 'Spotify request failed.', code: error?.code }, origin)
      }
    })
    return
  }
  if (request.url?.startsWith('/api/google/')) {
    handleGoogleRoute(request, response, origin).then((handled) => {
      if (!handled) sendJson(response, 404, { error: 'Not found.' }, origin)
    }).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'Google request failed.' }, origin)
      }
    })
    return
  }
  if (request.method === 'GET' && request.url?.startsWith('/api/code-tasks/')) {
    const id = request.url.slice('/api/code-tasks/'.length)
    const task = tasks.get(id)
    sendJson(response, task ? 200 : 404, task ?? { error: 'Task not found.' }, origin)
    return
  }
  if (request.method === 'POST' && request.url === '/api/tts') {
    try {
      const body = await readJson(request)
      const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : ''
      if (!text || text.length > 500) {
        sendJson(response, 400, { error: 'Text must be 1-500 characters.' }, origin)
        return
      }
      const wav = await tts.synthesize(text)
      response.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': wav.length,
        'Cache-Control': 'no-store',
        ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
      })
      response.end(wav)
    } catch (error) {
      if (!response.headersSent) sendJson(response, 502, { error: error instanceof Error ? error.message : 'Voice failed.' }, origin)
    }
    return
  }
  if (request.url?.startsWith('/api/push/')) {
    try {
      if (request.method === 'GET' && request.url === '/api/push/info') {
        sendJson(response, 200, push.info(), origin)
        return
      }
      const body = await readJson(request)
      if (request.method === 'POST' && request.url === '/api/push/subscribe') {
        push.subscribe(body.subscription)
        sendJson(response, 200, push.info(), origin)
      } else if (request.method === 'POST' && request.url === '/api/push/unsubscribe') {
        if (typeof body.endpoint === 'string') push.unsubscribe(body.endpoint)
        sendJson(response, 200, push.info(), origin)
      } else if (request.method === 'POST' && request.url === '/api/push/test') {
        const delivered = await push.send({ title: 'Aarvis', body: 'Incoming call from Aarvis.', kind: 'test' })
        sendJson(response, 200, { delivered }, origin)
      } else if (request.method === 'POST' && request.url === '/api/push/remind') {
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text) throw new Error('Tell me what to remind you about.')
        sendJson(response, 200, { at: push.remind(Number(body.minutes), text) }, origin)
      } else if (request.method === 'POST' && request.url === '/api/push/settings') {
        sendJson(response, 200, { settings: push.updateSettings(body) }, origin)
      } else {
        sendJson(response, 404, { error: 'Not found.' }, origin)
      }
    } catch (error) {
      if (!response.headersSent) sendJson(response, 400, { error: error instanceof Error ? error.message : 'Push request failed.' }, origin)
    }
    return
  }
  if (request.url === '/api/tasks' && request.method === 'GET') {
    sendJson(response, 200, sharedTasks.snapshot(), origin)
    return
  }
  if (request.url === '/api/tasks/sync' && request.method === 'POST') {
    try {
      const body = await readJson(request)
      sendJson(response, 200, sharedTasks.apply(body?.operations), origin)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Task sync failed.' }, origin)
    }
    return
  }
  if (request.url === '/api/platform/status' && request.method === 'GET') {
    sendJson(response, 200, googlePlatform.status(), origin)
    return
  }
  if (request.url === '/api/platform/configure' && request.method === 'POST') {
    try {
      const body = await readJson(request)
      sendJson(response, 200, googlePlatform.configure(body?.apiKey), origin)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Google configuration failed.' }, origin)
    }
    return
  }
  if (request.url === '/api/platform/test' && request.method === 'POST') {
    try {
      const body = await readJson(request)
      if (!body || !validLocation(body.location)) throw new Error('Invalid location.')
      const location = body.location ?? { latitude: 43.6532, longitude: -79.3832 }
      const weather = await googlePlatform.weather(location)
      sendJson(response, 200, { ok: true, provider: weather.provider, forecastDays: weather.daily.length, checkedAt: weather.fetchedAt }, origin)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Google Weather check failed.' }, origin)
    }
    return
  }
  if (request.url?.startsWith('/api/places')) {
    try {
      if (request.method === 'GET' && request.url === '/api/places') {
        sendJson(response, 200, { places: places.list() }, origin)
        return
      }
      if (request.method !== 'POST') throw new Error('Unsupported saved places request.')
      const body = await readJson(request)
      if (!body || !validLocation(body.location)) throw new Error('Invalid location coordinates.')
      if (request.url === '/api/places/save') {
        places.save(body.name, body.address)
        sendJson(response, 200, { places: places.list() }, origin)
      } else if (request.url === '/api/places/remove') {
        places.remove(body.name)
        sendJson(response, 200, { places: places.list() }, origin)
      } else if (request.url === '/api/places/directions') {
        sendJson(response, 200, await routeResult(places.directions(body.destination, body.origin, body.location)), origin)
      } else if (request.url === '/api/places/command') {
        if (typeof body.prompt !== 'string' || body.prompt.length > 800) throw new Error('Place command must be up to 800 characters.')
        sendJson(response, 200, { result: await placeCommand(body.prompt, body.location) }, origin)
      } else {
        sendJson(response, 404, { error: 'Unknown saved places endpoint.' }, origin)
      }
    } catch (error) {
      if (!response.headersSent) sendJson(response, 400, { error: error instanceof Error ? error.message : 'Saved places request failed.' }, origin)
    }
    return
  }
  if (request.method === 'POST' && request.url === '/api/local-context') {
    readJson(request).then(async (body) => {
      if (!body || !validLocation(body.location)) {
        sendJson(response, 400, { error: 'Invalid location coordinates.' }, origin)
        return
      }
      sendJson(response, 200, await getLocalContext(body.location), origin)
    }).catch((error) => {
      if (!response.headersSent) sendJson(response, 400, { error: error.message }, origin)
    })
    return
  }
  if (request.method === 'POST' && request.url === '/api/phone/assistant') {
    readJson(request).then(async (body) => {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (!prompt || prompt.length > 800) {
        sendJson(response, 400, { error: 'Prompt must be 1-800 characters.' }, origin)
        return
      }
      if (!validLocation(body.location)) {
        sendJson(response, 400, { error: 'Invalid location coordinates.' }, origin)
        return
      }
      try {
        const result = await agent.chat({ userId: userOf(request).id, prompt, location: body.location, surface: 'phone', voice: body.voice === true })
        sendJson(response, 200, { reply: result.reply, tools: result.tools, addTasks: [], completeTasks: [], removeTasks: [], provider: result.provider, model: result.model, pending: (result.pending ?? []).filter((action) => Date.now() - Date.parse(`${action.createdAt.replace(' ', 'T')}Z`) < 5 * 60_000) }, origin)
      } catch (error) {
        sendJson(response, 502, { error: error instanceof Error ? error.message : 'AI request failed.' }, origin)
      }
    }).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'Invalid request.' }, origin)
      }
    })
    return
  }
  if (request.method === 'POST' && request.url === '/api/assistant') {
    readJson(request).then(async (body) => {
      if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > maxPromptLength) {
        sendJson(response, 400, { error: `Prompt must be 1-${maxPromptLength} characters.` }, origin)
        return
      }
      if (!validLocation(body.location)) {
        sendJson(response, 400, { error: 'Invalid location coordinates.' }, origin)
        return
      }
      try {
        const result = await agent.chat({ userId: userOf(request).id, prompt: body.prompt.trim(), location: body.location, surface: 'pc', voice: body.voice === true })
        sendJson(response, 200, { answer: result.reply, tools: result.tools, provider: result.provider, model: result.model }, origin)
      } catch (error) {
        sendJson(response, 502, {
          error: error instanceof Error ? error.message : 'AI request failed.',
        }, origin)
      }
    }).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'Invalid request.' }, origin)
      }
    })
    return
  }

  if (request.method !== 'POST' || request.url !== '/api/code-tasks') {
    sendJson(response, 404, { error: 'Not found.' }, origin)
    return
  }

  readJson(request).then((body) => {
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > maxPromptLength) {
      sendJson(response, 400, { error: `Prompt must be 1-${maxPromptLength} characters.` }, origin)
      return
    }
    if (runningTasks.size > 0) {
      sendJson(response, 409, { error: 'A coding task is already running. Try again when it finishes.' }, origin)
      return
    }

    const taskId = randomUUID().slice(0, 8)
    sendJson(response, 202, {
      id: taskId,
      status: 'running',
      message: 'Coding task accepted in an isolated worktree. Watch the CLI terminal for progress.',
    }, origin)
    tasks.set(taskId, {
      id: taskId,
      branch: `aarvis/task-${taskId}`,
      status: 'running',
      message: 'Waiting for the local Copilot process.',
    })
    void handleCodeTask(taskId, body.prompt.trim())
  }).catch((error) => {
    if (!response.headersSent) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Invalid request.' }, origin)
    }
  })
}

const repoRoot = runGit(['rev-parse', '--show-toplevel'])
if (path.resolve(repoRoot).toLowerCase() !== projectRoot.toLowerCase()) {
  console.error('Aarvis must have its own Git repository before the coding CLI can run.')
  process.exit(1)
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('AARVIS_CLI_PORT must be a valid TCP port.')
  process.exit(1)
}

const server = createServer(handleRequest)
server.on('error', (error) => {
  console.error(`[Aarvis] Could not start the local CLI server: ${error.message}`)
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => {
  console.log(`Aarvis coding CLI listening on http://127.0.0.1:${port}`)
  console.log('Bridge authentication enabled. The local .aarvis/session-token file survives restarts; never share it.')
  console.log(`AI brain: ${keys.gemini() ? `Gemini ${keys.geminiModels()[0]} (falls back to Ollama ${ollamaModel})` : `Ollama ${ollamaModel} at ${ollamaUrl.origin} - add a free Gemini key in Settings for a much smarter agent`}`)
  console.log('Copilot runs interactively in a separate Git worktree; approve tool requests in this terminal.')
  console.log('When the requested change is finished, type /exit in the Copilot session to close the task.')
  console.log('Changes are never committed, merged, or deployed automatically.')
  push.start()
  void syncOwnerAccount()
  watchers.start()
  void tts.warm()
})

process.on('SIGINT', () => server.close(() => process.exit(0)))
process.on('SIGTERM', () => server.close(() => process.exit(0)))
