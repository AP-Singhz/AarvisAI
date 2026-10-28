import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createGoogle } from './google.mjs'
import { createSpotify } from './spotify.mjs'
import { createPowerController } from './power.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.AARVIS_CLI_PORT ?? 4179)
const google = createGoogle({ projectRoot, port })
const spotify = createSpotify({ projectRoot, port })
const siriKey = process.env.AARVIS_SIRI_KEY ?? ''
const proposals = new Map()
const ollamaUrl = new URL(process.env.AARVIS_OLLAMA_URL ?? 'http://127.0.0.1:11434')
const ollamaModel = process.env.AARVIS_OLLAMA_MODEL ?? 'qwen3:4b-instruct-2507-q4_K_M'
const token = process.env.AARVIS_CLI_TOKEN || randomBytes(32).toString('hex')
const allowedOrigin = /^(http:\/\/(localhost|127\.0\.0\.1):\d+|https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net)$/
const runningTasks = new Set()
const tasks = new Map()
const maxPromptLength = 4000
const power = createPowerController({ projectRoot, onIdle: unloadIdleModel })
const execFileAsync = promisify(execFile)

async function unloadIdleModel() {
  try {
    const response = await fetch(new URL('/api/generate', ollamaUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ model: ollamaModel, keep_alive: 0 }),
    })
    if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`)
    await response.arrayBuffer()
  } catch (error) {
    console.error('[Aarvis] Could not unload the idle AI model; Windows Power Saver is still active.', error)
  }
}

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
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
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

async function handleAssistantChat(prompt) {
  return power.withPerformance(() => assistantChat(prompt))
}

async function assistantChat(prompt) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  try {
    const response = await fetch(new URL('/api/chat', ollamaUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: ollamaModel,
        stream: false,
        think: false,
        keep_alive: power.state().lowPower ? 0 : '60m',
        messages: [
          {
            role: 'system',
            content: [
              'You are Aarvis, Aaron’s concise personal assistant.',
              'Be warm, practical, and honest about what integrations are or are not connected.',
              'Never claim to have created calendar events, read email, controlled devices, played music, or changed code unless the application explicitly confirms that action.',
              'For actions requiring a connected service, explain that the service must be connected first.',
            ].join(' '),
          },
          { role: 'user', content: prompt },
        ],
        options: { num_predict: 350 },
      }),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) {
      const message = result?.error ?? `Ollama returned HTTP ${response.status}.`
      throw new Error(message)
    }
    const raw = result?.message?.content
    const answer = typeof raw === 'string'
      ? raw.replace(/^[\s\S]*<\/think>/, '').replace(/<think>[\s\S]*$/, '').trim()
      : ''
    if (!answer) {
      throw new Error('Ollama returned an empty assistant response.')
    }
    return answer
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('The local AI request timed out after 2 minutes.')
    }
    if (error instanceof TypeError) {
      throw new Error('Could not reach local Ollama. Start Ollama and pull the configured model.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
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
    await power.withPerformance(() => spawnCopilot(worktreePath, prompt))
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
  return power.withPerformance(() => generateOllamaJson(system, prompt))
}

async function generateOllamaJson(system, prompt) {
  const response = await fetch(new URL('/api/chat', ollamaUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({
      model: ollamaModel,
      stream: false,
      think: false,
      keep_alive: power.state().lowPower ? 0 : '60m',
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

// Sleep mode keeps the display the Aarvis window is on and switches the others off; waking restores the
// original layout. The work is done by scripts/displays.ps1, which remembers the layout in .aarvis/.
const displayLayoutFile = path.join(projectRoot, '.aarvis', 'display-layout.json')
let sleeping = false

async function runDisplays(action) {
  if (process.platform !== 'win32') throw new Error('Sleep mode is only supported on Windows.')
  await execFileAsync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(projectRoot, 'scripts', 'displays.ps1'),
    '-Action', action, '-Root', projectRoot,
  ], { windowsHide: true, timeout: 30_000 })
}

async function sleepScreens() {
  await runDisplays('sleep')
  sleeping = true
}

async function wakeScreens() {
  if (sleeping || existsSync(displayLayoutFile)) await runDisplays('wake')
  await power.monitorsOn()
  sleeping = false
}

async function standbyScreens() {
  return power.standby()
}

let siriPending = null

async function siriAnswer(text) {
  const t = text.trim()
  if (siriPending && siriPending.expires > Date.now()) {
    if (/^(yes|yeah|yep|confirm|confirmed|go ahead|do it|save it|add it|correct|that'?s right)\b/i.test(t)) {
      const pending = siriPending
      siriPending = null
      if (pending.kind === 'draft') {
        await google.createDraft(pending)
        return 'Done, Master. The draft is saved in Gmail. I have not sent it.'
      }
      await google.createEvent(pending)
      return `Done, Master. ${pending.title} is on your calendar.`
    }
    if (/^(no|nope|cancel|stop|never ?mind|don'?t)\b/i.test(t)) {
      siriPending = null
      return 'Cancelled, Master. Nothing was saved.'
    }
    siriPending = null
  }
  if (/^(?:good ?night|go to sleep|turn off (?:the |my )?(?:monitors?|screens?|displays?)|(?:monitors?|screens?|displays?) off)\b/i.test(t)) {
    await standbyScreens()
    return 'All monitors are off, Master. Aarvis stays available in low-power mode. Say turn on monitors when you want the screens back.'
  }
  if (/^(?:wake the (?:monitors?|screens?|displays?)|(?:monitors?|screens?|displays?) on|turn on (?:the |my )?(?:monitors?|screens?|displays?))\b/i.test(t)) {
    await wakeScreens()
    return 'Welcome back, Master. Your screens are on.'
  }
  if (/^wake up\b/i.test(t)) return 'I am here, Master. Your PC monitors have not been changed.'
  const wantsEvent = /^(?:please\s+)?(?:schedule|book|add|create|set up|put|remind me)\b/i.test(t) && !/\b(email|mail|draft)\b/i.test(t)
  const wantsDraft = /^(?:please\s+)?(?:draft|write|compose)\b.*\b(email|mail)\b|^(?:please\s+)?(?:email|send an email to)\b/i.test(t)
  if ((wantsEvent || wantsDraft) && !google.status().connected) return 'Google is not connected, Master.'
  if (wantsEvent || wantsDraft) {
    const result = wantsDraft ? await proposeDraft(t) : await proposeEvent(t)
    siriPending = { ...result.proposal, expires: Date.now() + 5 * 60_000 }
    return `Shall I ${wantsDraft ? 'save' : 'add'} ${result.summary}? Say Ask Aarvis, then yes or no.`
  }
  const play = /^(?:please\s+)?(?:play|put on)\s+(.+)$/i.exec(t)
  const control = /^(?:please\s+)?(pause|stop|resume|continue|next|skip|previous)\b/i.exec(t)
  if (play || control) {
    if (!spotify.status().connected) return 'Spotify is not connected, Master.'
    if (control) {
      const word = control[1].toLowerCase()
      const action = { stop: 'pause', continue: 'resume', skip: 'next' }[word] ?? word
      return spotify.control(action)
    }
    return spotify.play(play[1].replace(/\s+on\s+spotify$/i, '').trim())
  }
  if (/\b(calendar|schedule|agenda|appointments?|events?)\b|\bwhat'?s (on|up)\b/i.test(t)) {
    if (!google.status().connected) return 'Google is not connected, Master.'
    const tomorrow = /tomorrow/i.test(t)
    if (/\bweek\b/i.test(t)) {
      const from = new Date()
      from.setHours(0, 0, 0, 0)
      const to = new Date(from)
      to.setDate(to.getDate() + 7)
      const all = await google.listEvents(from.toISOString(), to.toISOString(), 60)
      if (!all.length) return 'Your week is clear, Master.'
      const clock = (iso) => new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }).replace(/\./g, '').replace(/\s+/g, ' ')
      const byDay = new Map()
      for (const e of all) {
        const d = new Date(e.allDay ? `${e.start}T00:00:00` : e.start)
        const label = d.toLocaleDateString('en-US', { weekday: 'long' })
        byDay.set(label, [...(byDay.get(label) ?? []), e.allDay ? `${e.title} all day` : `${e.title} at ${clock(e.start)}`])
      }
      return `This week: ${[...byDay].map(([day, items]) => `${day}, ${items.join(' and ')}`).join('. ')}.`
    }
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    if (tomorrow) start.setDate(start.getDate() + 1)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    const events = await google.listEvents(start.toISOString(), end.toISOString())
    const day = tomorrow ? 'tomorrow' : 'today'
    if (!events.length) return `Nothing is scheduled ${day}, Master.`
    const time = (iso) => new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }).replace(/\./g, '').replace(/\s+/g, ' ')
    return `${day === 'today' ? 'Today' : 'Tomorrow'} you have ${events.map((e) => (e.allDay ? `${e.title} all day` : `${e.title} at ${time(e.start)}`)).join(', ')}.`
  }
  if (/\b(email|emails|inbox|gmail|mail)\b/i.test(t)) {
    if (!google.status().connected) return 'Google is not connected, Master.'
    const inbox = await google.inboxSummary()
    const top = inbox.messages.slice(0, 3).map((m) => `${m.subject} from ${m.from}`).join('; ')
    return `You have about ${inbox.unreadEstimate} unread emails. Latest: ${top}.`
  }
  return handleAssistantChat(t)
}

async function handleSiri(request, response) {
  console.log(`[siri] request received at ${new Date().toLocaleTimeString()}`)
  const supplied = Buffer.from(String(request.headers['x-aarvis-key'] ?? '').trim().toLowerCase())
  const expected = Buffer.from(siriKey.toLowerCase())
  if (!siriKey || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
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
  if (request.method === 'GET' && url === '/api/spotify/status') {
    sendJson(response, 200, spotify.status(), origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/start') {
    sendJson(response, 200, { url: spotify.startAuth() }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/play') {
    const body = await readJson(request)
    if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 200) throw new Error('Tell me what to play.')
    sendJson(response, 200, { message: await spotify.play(body.query.trim(), body.kind) }, origin)
    return true
  }
  if (request.method === 'POST' && url === '/api/spotify/control') {
    const body = await readJson(request)
    sendJson(response, 200, { message: await spotify.control(body.action) }, origin)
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

async function handleRequestInner(request, response) {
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
  if (request.method === 'GET' && request.url === '/api/health') {
    const modelReady = await fetch(new URL('/api/tags', ollamaUrl), { signal: AbortSignal.timeout(3000) })
      .then((result) => result.json())
      .then((tags) => tags.models?.some((model) => model.name === ollamaModel || model.name === `${ollamaModel}:latest`) ?? false)
      .catch(() => false)
    sendJson(response, 200, {
      ok: true,
      active: runningTasks.size > 0,
      ai: { provider: 'ollama', model: ollamaModel, ready: modelReady },
    }, origin)
    return
  }
  if (request.url?.startsWith('/api/system/')) {
    try {
      if (request.method === 'GET' && request.url === '/api/system/state') {
        sendJson(response, 200, { sleeping: sleeping || existsSync(displayLayoutFile), ...power.state() }, origin)
      } else if (request.method === 'POST' && request.url === '/api/system/standby') {
        const state = await standbyScreens()
        sendJson(response, 200, { ...state, message: 'All monitors off. Aarvis stays available in low-power mode.' }, origin)
      } else if (request.method === 'POST' && request.url === '/api/system/power/restore') {
        const state = await power.restore()
        sendJson(response, 200, { ...state, message: 'Your previous Windows power plan is restored. Monitors were not changed.' }, origin)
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
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'Spotify request failed.' }, origin)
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
  if (request.method === 'POST' && request.url === '/api/assistant') {
    readJson(request).then(async (body) => {
      if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > maxPromptLength) {
        sendJson(response, 400, { error: `Prompt must be 1-${maxPromptLength} characters.` }, origin)
        return
      }
      try {
        const answer = await handleAssistantChat(body.prompt.trim())
        sendJson(response, 200, { answer, provider: 'ollama', model: ollamaModel }, origin)
      } catch (error) {
        sendJson(response, 502, {
          error: error instanceof Error ? error.message : 'Local AI request failed.',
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
await power.initialize()
server.listen(port, '127.0.0.1', () => {
  console.log(`Aarvis coding CLI listening on http://127.0.0.1:${port}`)
  console.log(`Session token (paste into the dashboard): ${token}`)
  console.log(`Local AI: Ollama at ${ollamaUrl.origin} using ${ollamaModel}`)
  console.log('Start Ollama and pull the configured model for local AI chat.')
  console.log('Copilot runs interactively in a separate Git worktree; approve tool requests in this terminal.')
  console.log('When the requested change is finished, type /exit in the Copilot session to close the task.')
  console.log('Changes are never committed, merged, or deployed automatically.')
})

process.on('SIGINT', () => server.close(() => process.exit(0)))
process.on('SIGTERM', () => server.close(() => process.exit(0)))
