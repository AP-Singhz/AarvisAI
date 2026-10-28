import { randomBytes, randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.AARVIS_CLI_PORT ?? 4179)
const ollamaUrl = new URL(process.env.AARVIS_OLLAMA_URL ?? 'http://127.0.0.1:11434')
const ollamaModel = process.env.AARVIS_OLLAMA_MODEL ?? 'qwen3:4b'
const token = process.env.AARVIS_CLI_TOKEN || randomBytes(32).toString('hex')
const allowedOrigin = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/
const runningTasks = new Set()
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

function handleRequest(request, response) {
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
    sendJson(response, 200, {
      ok: true,
      active: runningTasks.size > 0,
      ai: { provider: 'ollama', model: ollamaModel },
    }, origin)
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
