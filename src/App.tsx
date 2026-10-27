import { useEffect, useRef, useState, type FormEvent } from 'react'

type Task = {
  id: string
  title: string
  completed: boolean
  createdAt: string
}

type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking'

type RecognitionResultEvent = {
  results: ArrayLike<ArrayLike<{ transcript: string }>>
  resultIndex: number
}

type RecognitionErrorEvent = {
  error: string
}

type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: RecognitionResultEvent) => void) | null
  onerror: ((event: RecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike
  webkitSpeechRecognition?: new () => SpeechRecognitionLike
}

const STORAGE_KEY = 'aarvis.tasks.v1'

function isTask(value: unknown): value is Task {
  if (typeof value !== 'object' || value === null) return false
  const task = value as Record<string, unknown>
  return (
    typeof task.id === 'string' &&
    typeof task.title === 'string' &&
    typeof task.completed === 'boolean' &&
    typeof task.createdAt === 'string'
  )
}

function formatClock(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(date)
}

function App() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskTitle, setTaskTitle] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [storageReady, setStorageReady] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [transcript, setTranscript] = useState('')
  const [cliToken, setCliToken] = useState(() => {
    try {
      return sessionStorage.getItem('aarvis.cli-token.v1') ?? ''
    } catch {
      return ''
    }
  })
  const [codeTaskId, setCodeTaskId] = useState('')
  const [codeTaskStatus, setCodeTaskStatus] = useState('')
  const taskInput = useRef<HTMLInputElement>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const noticeTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed: unknown = JSON.parse(saved)
        if (!Array.isArray(parsed) || !parsed.every(isTask)) {
          throw new Error('Saved tasks are not in the expected format.')
        }
        setTasks(parsed)
      }
      setStorageReady(true)
    } catch (error) {
      setStorageError(
        error instanceof Error
          ? `Couldn't load saved tasks: ${error.message}`
          : "Couldn't load saved tasks from this browser.",
      )
    }
  }, [])

  useEffect(() => {
    if (!storageReady) return
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks))
      setStorageError('')
    } catch (error) {
      setStorageError(
        error instanceof Error
          ? `Couldn't save tasks: ${error.message}`
          : "Couldn't save tasks in this browser.",
      )
    }
  }, [storageReady, tasks])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!codeTaskId || !cliToken) return
    let cancelled = false
    let timer: number | undefined

    async function checkTask() {
      try {
        const response = await fetch(`/api/code-tasks/${codeTaskId}`, {
          headers: { Authorization: `Bearer ${cliToken}` },
        })
        const result: { status?: string; message?: string; error?: string } = await response.json()
        if (!response.ok) throw new Error(result.error ?? `Status check failed (${response.status}).`)
        if (cancelled) return
        if (result.status === 'running') {
          setCodeTaskStatus(`Task ${codeTaskId} is running. Approve Copilot requests in the terminal; type /exit there when finished.`)
          timer = window.setTimeout(() => void checkTask(), 3000)
        } else {
          setCodeTaskStatus(result.message ?? `Task ${codeTaskId} ${result.status ?? 'finished'}.`)
          setCodeTaskId('')
        }
      } catch (error) {
        if (!cancelled) {
          setCodeTaskStatus(error instanceof Error ? `Couldn't check task status: ${error.message}` : "Couldn't check task status.")
          setCodeTaskId('')
        }
      }
    }

    void checkTask()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [codeTaskId, cliToken])

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()
      window.clearTimeout(noticeTimer.current)
    }
  }, [])

  function showNotice(message: string) {
    setNotice(message)
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 5000)
  }

  function speak(message: string) {
    if (!('speechSynthesis' in window)) {
      setVoiceState('idle')
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(message)
    utterance.onstart = () => setVoiceState('speaking')
    utterance.onend = () => setVoiceState('idle')
    utterance.onerror = () => setVoiceState('idle')
    window.speechSynthesis.speak(utterance)
  }

  async function handleVoiceCommand(rawCommand: string) {
    const command = rawCommand.trim().replace(/^hey aarvis[,. ]*/i, '')
    const taskMatch = command.match(/^(?:add|create)\s+(?:a\s+)?task\s+(?:to\s+)?(.+)$/i)
    if (taskMatch?.[1]) {
      const title = taskMatch[1].trim().replace(/[.!?]+$/, '')
      setTasks((current) => [
        {
          id: crypto.randomUUID(),
          title,
          completed: false,
          createdAt: new Date().toISOString(),
        },
        ...current,
      ])
      const response = `I've added ${title} to your task list.`
      showNotice(response)
      speak(response)
      return
    }

    if (/\b(schedule|calendar|meeting|appointment)\b/i.test(command)) {
      const response = "Google Calendar isn't connected yet, so I haven't created an event. Connect your Google account to enable scheduling."
      showNotice(response)
      speak(response)
      return
    }

    if (/\b(feature|change|update|code|bug|fix)\b/i.test(command)) {
      if (!cliToken) {
        const response = 'The Copilot coding CLI is not connected. Start it in the project terminal and add its session token in Connections.'
        showNotice(response)
        speak(response)
        return
      }
      try {
        const response = await fetch('/api/code-tasks', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cliToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ prompt: command }),
        })
        const result: { id?: string; message?: string; error?: string } = await response.json()
        if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
        const message = result.message ?? 'Copilot started your coding task in an isolated worktree.'
        setCodeTaskId(result.id ?? '')
        setCodeTaskStatus(`Task ${result.id ?? ''} is running. Approve Copilot requests in the CLI terminal.`)
        showNotice(message)
        speak('I’ve sent that coding request to Copilot. It is working in an isolated branch; check the terminal for progress and approve any tool requests there.')
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not connect to the local coding CLI.'
        showNotice(`Coding request was not started: ${message}`)
        speak(`I couldn't start the coding request. ${message}`)
      }
      return
    }

    if (/\b(tasks|to.?do|what do i have)\b/i.test(command)) {
      const pendingTasks = tasks.filter((task) => !task.completed)
      const response = pendingTasks.length
        ? `You have ${pendingTasks.length} task${pendingTasks.length === 1 ? '' : 's'}: ${pendingTasks.map((task) => task.title).join('. ')}.`
        : 'You have no open tasks right now.'
      showNotice(response)
      speak(response)
      return
    }

    const response = "I heard you, but I can currently add tasks or read your task list. Calendar and coding integrations aren't connected yet."
    showNotice(response)
    speak(response)
  }

  function startVoice() {
    const speechWindow = window as SpeechRecognitionWindow
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
    if (!Recognition) {
      const response = 'Voice input is not supported in this browser. Try a supported desktop browser, or use a Siri Shortcut on iPhone.'
      showNotice(response)
      speak(response)
      return
    }

    const recognition = new Recognition()
    recognition.lang = navigator.language || 'en-US'
    recognition.continuous = false
    recognition.interimResults = false
    recognition.onresult = (event) => {
      const result = event.results[event.resultIndex]?.[0]?.transcript
      if (!result) return
      setTranscript(result)
      setVoiceState('processing')
      void handleVoiceCommand(result)
    }
    recognition.onerror = (event) => {
      setVoiceState('idle')
      const response = event.error === 'not-allowed'
        ? 'Microphone access was denied. Allow microphone access in your browser settings to use voice input.'
        : `Voice input stopped (${event.error}). Tap the microphone to try again.`
      showNotice(response)
    }
    recognition.onend = () => {
      recognitionRef.current = null
      setVoiceState((current) => current === 'listening' ? 'idle' : current)
    }
    recognitionRef.current = recognition
    setTranscript('')
    setVoiceState('listening')
    try {
      recognition.start()
    } catch (error) {
      recognitionRef.current = null
      setVoiceState('idle')
      showNotice(error instanceof Error ? `Couldn't start voice input: ${error.message}` : "Couldn't start voice input.")
    }
  }

  function stopVoice() {
    recognitionRef.current?.stop()
    recognitionRef.current = null
    setVoiceState('idle')
  }

  function updateCliToken(value: string) {
    setCliToken(value)
    try {
      if (value) sessionStorage.setItem('aarvis.cli-token.v1', value)
      else sessionStorage.removeItem('aarvis.cli-token.v1')
    } catch (error) {
      showNotice(error instanceof Error ? `Couldn't save CLI token for this tab: ${error.message}` : "Couldn't save the CLI token for this tab.")
    }
  }

  function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = taskTitle.trim()
    if (!title) return

    setTasks((current) => [
      {
        id: crypto.randomUUID(),
        title,
        completed: false,
        createdAt: new Date().toISOString(),
      },
      ...current,
    ])
    setTaskTitle('')
    setNotice('Added to your task list.')
    window.setTimeout(() => setNotice(''), 2600)
  }

  function toggleTask(id: string) {
    setTasks((current) =>
      current.map((task) =>
        task.id === id ? { ...task, completed: !task.completed } : task,
      ),
    )
  }

  function removeTask(id: string) {
    setTasks((current) => current.filter((task) => task.id !== id))
  }

  const completedCount = tasks.filter((task) => task.completed).length
  const pendingCount = tasks.length - completedCount
  const greeting =
    now.getHours() < 12
      ? 'Good morning'
      : now.getHours() < 18
        ? 'Good afternoon'
        : 'Good evening'

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" aria-label="Aarvis home">
          <span className="brand-mark">A</span>
          <span className="brand-name">AARVIS<span>AI</span></span>
        </a>

        <div className="sidebar-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Main navigation">
          <a className="nav-item active" href="#overview">
            <span className="nav-icon">⌂</span> Overview
          </a>
          <a className="nav-item" href="#tasks">
            <span className="nav-icon">✓</span> My tasks
            {pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}
          </a>
          <a className="nav-item" href="#connections">
            <span className="nav-icon">◈</span> Connections
          </a>
        </nav>

        <div className="sidebar-spacer" />
        <div className="sidebar-note">
          <span className="live-dot" />
          <div>
            <strong>Personal workspace</strong>
            <span>Your data stays in this browser</span>
          </div>
        </div>
        <div className="profile">
          <div className="avatar">A</div>
          <div className="profile-copy">
            <strong>Aaron</strong>
            <span>Personal assistant</span>
          </div>
          <span className="profile-menu">···</span>
        </div>
      </aside>

      <section className="main-content" id="overview">
        <header className="topbar">
          <div className="breadcrumb">Workspace <span>/</span> Overview</div>
          <div className="topbar-right">
            <span className="system-status"><span className="status-dot" /> LOCAL MODE</span>
            <div className="topbar-divider" />
            <time className="topbar-time">{formatClock(now)}</time>
          </div>
        </header>

        <div className="dashboard">
          <section className="welcome-row">
            <div>
              <p className="eyebrow">{formatDate(now).toUpperCase()}</p>
              <h1>{greeting}, <span>Master.</span></h1>
              <p className="welcome-subtitle">Your personal command center is ready when you are.</p>
            </div>
            <button className="primary-button" onClick={() => taskInput.current?.focus()}>
              <span className="button-plus">+</span> Add a task
            </button>
          </section>

          <section className={`hero-card voice-${voiceState}`}>
            <div className="hero-grid" />
            <div className="hero-copy">
              <div className="assistant-status"><span className="status-dot" /> AARVIS VOICE INTERFACE</div>
              <h2>{voiceState === 'listening' ? 'I’m listening.' : voiceState === 'speaking' ? 'At your service.' : voiceState === 'processing' ? 'On it, Master.' : 'At your command.'}</h2>
              <p>{transcript ? `“${transcript}”` : 'Tap the core to add a task, ask about your list, or request a code fix.'}</p>
              <button
                className={`voice-button${voiceState === 'listening' ? ' is-listening' : ''}`}
                type="button"
                onClick={voiceState === 'listening' ? stopVoice : startVoice}
                aria-label={voiceState === 'listening' ? 'Stop listening' : 'Start voice command'}
              >
                <span className="voice-button-icon">{voiceState === 'listening' ? '■' : '◖'}</span>
                {voiceState === 'listening' ? 'Stop listening' : 'Tap to talk'}
              </button>
              <div className="wake-word-note">WAKE WORD NOT ACTIVE · TAP TO TALK</div>
            </div>
            <button
              className={`core-art${voiceState === 'listening' ? ' core-listening' : ''}`}
              type="button"
              onClick={voiceState === 'listening' ? stopVoice : startVoice}
              aria-label={voiceState === 'listening' ? 'Stop listening to Aarvis' : 'Talk to Aarvis'}
            >
              <div className="core-orbit orbit-one" />
              <div className="core-orbit orbit-two" />
              <div className="core-wave wave-one" />
              <div className="core-wave wave-two" />
              <div className="core-ring">
                <div className="core-inner">
                  <span className="core-letter">A</span>
                  <span className="core-line" />
                </div>
              </div>
              <span className="core-spark spark-one" />
              <span className="core-spark spark-two" />
            </button>
            <div className="hero-index">{voiceState === 'listening' ? 'LIVE' : '01'} <span>/ 04</span></div>
          </section>

          <section className="stat-grid" aria-label="Today's overview">
            <article className="stat-card">
              <div className="stat-heading"><span className="stat-icon cyan">✓</span><span>TASKS TO DO</span></div>
              <div className="stat-value">{pendingCount.toString().padStart(2, '0')}</div>
              <div className="stat-foot">in your list today</div>
              <div className="stat-accent" />
            </article>
            <article className="stat-card">
              <div className="stat-heading"><span className="stat-icon violet">✦</span><span>COMPLETED</span></div>
              <div className="stat-value">{completedCount.toString().padStart(2, '0')}</div>
              <div className="stat-foot">small wins add up</div>
              <div className="stat-accent violet-accent" />
            </article>
            <article className="stat-card connection-stat">
              <div className="stat-heading"><span className="stat-icon blue">⌁</span><span>LOCAL AI</span></div>
              <div className="connection-value"><span className="disconnected-dot" /> Ollama planned</div>
              <div className="stat-foot">Private, replaceable model runtime</div>
              <a href="#connections" className="stat-arrow" aria-label="View connections">↗</a>
            </article>
          </section>

          <div className="content-grid">
            <section className="panel task-panel" id="tasks">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">YOUR DAY</p>
                  <h2>Task list <span className="heading-count">{tasks.length}</span></h2>
                </div>
                <span className="panel-date">{new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(now)}</span>
              </div>

              <form className="task-form" onSubmit={addTask}>
                <span className="form-plus">+</span>
                <input
                  ref={taskInput}
                  aria-label="New task"
                  placeholder="What do you need to get done?"
                  value={taskTitle}
                  onChange={(event) => setTaskTitle(event.target.value)}
                  maxLength={120}
                />
                <button type="submit" disabled={!taskTitle.trim()}>Add</button>
              </form>

              {storageError && <p className="storage-message" role="alert">{storageError}</p>}
              {notice && <p className="notice-message" role="status">{notice}</p>}

              {tasks.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">✳</div>
                  <strong>A clear slate.</strong>
                  <span>Add your first task above and we’ll keep it here.</span>
                </div>
              ) : (
                <ul className="task-list">
                  {tasks.map((task) => (
                    <li className={`task-row${task.completed ? ' is-complete' : ''}`} key={task.id}>
                      <button
                        className="task-check"
                        type="button"
                        aria-label={task.completed ? `Mark ${task.title} incomplete` : `Complete ${task.title}`}
                        aria-pressed={task.completed}
                        onClick={() => toggleTask(task.id)}
                      >
                        {task.completed && <span>✓</span>}
                      </button>
                      <span className="task-title">{task.title}</span>
                      <span className="task-time">{formatClock(new Date(task.createdAt))}</span>
                      <button className="task-remove" type="button" aria-label={`Remove ${task.title}`} onClick={() => removeTask(task.id)}>×</button>
                    </li>
                  ))}
                </ul>
              )}
              {tasks.length > 0 && (
                <div className="task-footer">{completedCount} of {tasks.length} complete</div>
              )}
            </section>

            <section className="panel integrations-panel" id="connections">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">MAKE IT YOURS</p>
                  <h2>Connections</h2>
                </div>
                <span className="connection-count">0 / 4</span>
              </div>
              <p className="panel-description">Connect the services that make Aarvis useful in your everyday routine.</p>
              <div className="integration-row">
                <div className="integration-icon calendar-icon">▦</div>
                <div className="integration-copy"><strong>Google Calendar</strong><span>Read your day &amp; schedule events</span></div>
                <span className="connect-label">COMING UP</span>
              </div>
              <div className="integration-row">
                <div className="integration-icon gmail-icon">G</div>
                <div className="integration-copy"><strong>Gmail</strong><span>Inbox summaries &amp; follow-ups</span></div>
                <span className="connect-label">COMING UP</span>
              </div>
              <div className="integration-row">
                <div className="integration-icon local-ai-icon">✳</div>
                <div className="integration-copy"><strong>Local AI · Ollama</strong><span>Local model, switchable provider</span></div>
                <span className="connect-label">COMING UP</span>
              </div>
              <div className="integration-row">
                <div className="integration-icon home-icon">⌂</div>
                <div className="integration-copy"><strong>Google Home / Nest</strong><span>Thermostat &amp; home routines</span></div>
                <span className="connect-label">COMING UP</span>
              </div>
              <div className="integration-tip">
                <span className="tip-icon">i</span>
                <p>Google Calendar and Gmail connect directly through Google sign-in; no Muse agent is required. Local AI model choice depends on your computer’s memory and GPU.</p>
              </div>
              <details className="cli-setup">
                <summary>Connect Copilot CLI</summary>
                <p>Run <code>npm run aarvis:cli</code> in this project terminal. Paste its session token here. Voice coding requests run on a separate Git branch; approve Copilot tool requests in the terminal.</p>
                <label htmlFor="cli-token">Local CLI session token</label>
                <input
                  id="cli-token"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste token from the CLI terminal"
                  value={cliToken}
                  onChange={(event) => updateCliToken(event.target.value.trim())}
                />
                {codeTaskStatus && <p className="cli-task-status" role="status">{codeTaskStatus}</p>}
              </details>
            </section>
          </div>

          <footer className="footer">
            <span><span className="footer-mark">A</span> AARVIS PERSONAL ASSISTANT</span>
            <span>BUILT FOR YOUR EVERYDAY <span className="footer-star">✳</span></span>
          </footer>
        </div>
      </section>
    </main>
  )
}

export default App
