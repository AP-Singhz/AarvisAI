import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { KokoroTTS as KokoroModel } from 'kokoro-js'

type Task = {
  id: string
  title: string
  completed: boolean
  createdAt: string
}

type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking'
type MobileView = 'talk' | 'tasks' | 'week' | 'more'
type PcState = { sleeping: boolean; lowPower: boolean; busy: boolean }

type RecognitionResultEvent = {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>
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

declare const __AARVIS_TOKEN__: string

const STORAGE_KEY = 'aarvis.tasks.v1'
const VOICE_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
let voiceModelPromise: Promise<KokoroModel> | null = null
let voiceModelReady = false

function loadVoiceModel() {
  if (!voiceModelPromise) {
    const load = (device: 'webgpu' | 'wasm') => import('kokoro-js')
      .then(({ KokoroTTS }) => KokoroTTS.from_pretrained(VOICE_MODEL_ID, {
        dtype: device === 'webgpu' ? 'fp32' : 'q8',
        device,
      }))
    voiceModelPromise = (('gpu' in navigator) ? load('webgpu').catch(() => load('wasm')) : load('wasm'))
      .then(async (model) => {
        await model.generate('Ready.', { voice: 'bm_george' })
        voiceModelReady = true
        return model
      })
      .catch((error: unknown) => {
        voiceModelPromise = null
        throw error
      })
  }
  return voiceModelPromise
}

type WeekEvent = { id: string; title: string; start: string; end: string; allDay: boolean }

const isIOSDevice = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
// The iOS home-screen app cannot keep microphone permission or listen in the background; a Safari tab can.
const isHomeScreenApp = isIOSDevice && Boolean((navigator as Navigator & { standalone?: boolean }).standalone)

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
const eventDate = (event: WeekEvent) => new Date(event.allDay ? `${event.start}T00:00:00` : event.start)

function SleepScreen({ now, brightness, onBrightness, onWake }: {
  now: Date
  brightness: number
  onBrightness: (value: number) => void
  onWake: () => void
}) {
  return (
    <div className="sleep-screen" role="dialog" aria-label="Sleep mode">
      <div className="sleep-content" style={{ opacity: brightness / 100 }}>
        <div className="sleep-reactor"><ArcReactor /></div>
        <time className="sleep-clock">{formatClock(now)}</time>
        <p className="sleep-date">{formatDate(now).toUpperCase()}</p>
        <p className="sleep-note">SLEEP MODE · SAY “HEY AARVIS, WAKE UP” OR PRESS ANY KEY</p>
      </div>
      <div className="sleep-controls">
        <label>
          BRIGHTNESS
          <input type="range" min={3} max={100} value={brightness} onChange={(event) => onBrightness(Number(event.target.value))} />
        </label>
        <button type="button" onClick={onWake}>Wake</button>
      </div>
    </div>
  )
}

function ArcReactor() {
  const ticks = Array.from({ length: 72 }, (_, index) => index)
  const triangle = '200,128 262,236 138,236'
  return (
    <svg className="reactor" viewBox="0 0 400 400" aria-hidden="true">
      <defs>
        <radialGradient id="rx-core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#eafffd" />
          <stop offset="35%" stopColor="#7ff6ec" />
          <stop offset="100%" stopColor="#0f6d72" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="rx-halo" cx="50%" cy="50%" r="50%">
          <stop offset="55%" stopColor="#35d8d0" stopOpacity="0" />
          <stop offset="100%" stopColor="#35d8d0" stopOpacity=".22" />
        </radialGradient>
      </defs>
      <circle cx="200" cy="200" r="196" fill="url(#rx-halo)" />
      <circle className="rx-line" cx="200" cy="200" r="192" />
      <g className="rx-spin-rev">
        {ticks.map((tick) => (
          <line
            key={tick}
            className={tick % 6 === 0 ? 'rx-tick rx-tick-long' : 'rx-tick'}
            x1="200" y1="14" x2="200" y2={tick % 6 === 0 ? 30 : 22}
            transform={`rotate(${tick * 5} 200 200)`}
          />
        ))}
      </g>
      <circle className="rx-dash rx-spin" cx="200" cy="200" r="166" />
      <circle className="rx-seg rx-spin-rev" cx="200" cy="200" r="150" />
      <circle className="rx-amber rx-spin" cx="200" cy="200" r="136" />
      <circle className="rx-line" cx="200" cy="200" r="120" />
      <g className="rx-spin-slow">
        {[30, 150, 270].map((angle) => (
          <line key={angle} className="rx-spoke" x1="200" y1="132" x2="200" y2="82" transform={`rotate(${angle} 200 200)`} />
        ))}
        <circle className="rx-line rx-bright" cx="200" cy="200" r="76" />
      </g>
      <polygon className="rx-triangle" points={triangle} />
      <polygon className="rx-triangle rx-triangle-inner" points="200,152 241,222 159,222" />
      <g className="rx-core">
        <circle cx="200" cy="200" r="58" fill="url(#rx-core)" />
        <text x="200" y="217" textAnchor="middle" className="rx-letter">A</text>
      </g>
    </svg>
  )
}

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
  const [mobileView, setMobileView] = useState<MobileView>('talk')
  const [compact, setCompact] = useState(() => isIOSDevice || window.matchMedia('(max-width: 760px)').matches)
  const [pcState, setPcState] = useState<PcState | null>(null)
  const [pcError, setPcError] = useState('')
  const [powerPending, setPowerPending] = useState(false)
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskTitle, setTaskTitle] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [storageReady, setStorageReady] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [transcript, setTranscript] = useState('')
  const [speechStatus, setSpeechStatus] = useState<'ready' | 'loading' | 'playing'>('ready')
  const [voiceEngineStatus, setVoiceEngineStatus] = useState('LOCAL NEURAL VOICE · BRITISH ENGLISH')
  const [cliToken, setCliToken] = useState(() => {
    if (__AARVIS_TOKEN__) return __AARVIS_TOKEN__
    try {
      return sessionStorage.getItem('aarvis.cli-token.v1') ?? ''
    } catch {
      return ''
    }
  })
  const [codeTaskId, setCodeTaskId] = useState('')
  const [codeTaskStatus, setCodeTaskStatus] = useState('')
  const [google, setGoogle] = useState({ configured: false, connected: false })
  const [spotify, setSpotify] = useState({ configured: false, connected: false })
  const [aiReady, setAiReady] = useState(false)
  const [proposal, setProposal] = useState<{ id: string; summary: string; kind: string } | null>(null)
  const proposalRef = useRef<{ id: string; summary: string; kind: string } | null>(null)
  const taskInput = useRef<HTMLInputElement>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const submitVoiceRef = useRef<(() => void) | null>(null)
  const noticeTimer = useRef<number | undefined>(undefined)
  const speechAudioRef = useRef<HTMLAudioElement | null>(null)
  const speechObjectUrlRef = useRef<string | null>(null)
  const speechRequestRef = useRef(0)
  const [wakeOn, setWakeOn] = useState(() => {
    try { return localStorage.getItem('aarvis.wake.v1') !== '0' } catch { return true }
  })
  const commandHandlerRef = useRef<(text: string) => void>(() => undefined)
  const busyRef = useRef(false)
  const speakingRef = useRef(false)
  const stopSpeechRef = useRef<() => void>(() => undefined)

  useEffect(() => {
    commandHandlerRef.current = (text) => { void handleVoiceCommand(text) }
    busyRef.current = voiceState !== 'idle' || speechStatus !== 'ready'
    speakingRef.current = voiceState === 'speaking' || speechStatus !== 'ready'
    stopSpeechRef.current = stopSpeech
  })

  const [micState, setMicState] = useState<'unknown' | 'granted' | 'prompt' | 'denied'>('unknown')
  const [micArmed, setMicArmed] = useState(false)
  const [week, setWeek] = useState<WeekEvent[] | null>(null)
  const [weekError, setWeekError] = useState('')

  useEffect(() => {
    if (!google.connected || !cliToken) return
    let cancelled = false
    const load = () => {
      bridge<{ events: WeekEvent[] }>('/api/google/week').then(
        (result) => { if (!cancelled) { setWeek(result.events); setWeekError('') } },
        (error: unknown) => { if (!cancelled) setWeekError(error instanceof Error ? error.message : 'Could not load your week.') },
      )
    }
    load()
    const timer = window.setInterval(load, 5 * 60_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [google.connected, cliToken])

  useEffect(() => {
    let status: PermissionStatus | undefined
    navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((result) => {
      status = result
      setMicState(result.state)
      result.onchange = () => setMicState(result.state)
    }).catch(() => undefined)
    return () => { if (status) status.onchange = null }
  }, [])

  const [wakeHeard, setWakeHeard] = useState(false)
  const [sleepMode, setSleepMode] = useState(false)
  const [sleepBrightness, setSleepBrightness] = useState(() => {
    try { return Math.min(100, Math.max(3, Number(localStorage.getItem('aarvis.sleep.brightness')) || 35)) } catch { return 35 }
  })
  const sleepChangedAt = useRef(0)
  const wakeActive = !isHomeScreenApp && wakeOn && (micState === 'granted' || micArmed)

  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)')
    const update = () => setCompact(isIOSDevice || media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    // On desktop, ask once so the wake word can run without a tap; the browser remembers the answer.
    if (!isIOSDevice && wakeOn && micState === 'prompt') void enableMicrophone()
  }, [micState, wakeOn])

  async function enableMicrophone() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      setMicState('granted')
      setMicArmed(true)
      showNotice('Microphone enabled. Your browser will remember this.')
    } catch {
      setMicState('denied')
      showNotice('Microphone access was blocked. Allow it in your browser’s site settings, then tap Enable again.')
    }
  }

  useEffect(() => {
    // Only listen in the background once access is already granted, so opening the app never triggers a prompt.
    if (isHomeScreenApp || !wakeOn || voiceState === 'listening' || (micState !== 'granted' && !micArmed)) return
    const speechWindow = window as SpeechRecognitionWindow
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
    if (!Recognition) return
    let active = true
    let armed = false
    let armedTimer: number | undefined
    let startedAt = 0
    let quickEnds = 0
    const wake = /\b(?:hey|hay|hi|okay|ok)?[\s,]*(?:aarvis|arvis|jarvis|harvis|alvis|ar vis|aar vis|service)\b[\s,.!?]*/i
    const recognition = new Recognition()
    recognition.lang = 'en-US'
    recognition.continuous = true
    recognition.interimResults = true
    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i]
        const text = result?.[0]?.transcript?.trim()
        if (!text) continue
        const match = wake.exec(text)
        // Barge-in: "Hey Aarvis, stop" cuts off speech immediately, even from an interim result.
        if (match && speakingRef.current && /\b(stop|quiet|enough|silence|shush|cancel|shut up|be quiet)\b/i.test(text.slice(match.index + match[0].length))) {
          stopSpeechRef.current()
          armed = false
          continue
        }
        if (!result.isFinal || busyRef.current) continue
        if (match) {
          const command = text.slice(match.index + match[0].length).trim()
          if (command) {
            setTranscript(command)
            commandHandlerRef.current(command)
          } else {
            armed = true
            setWakeHeard(true)
            window.clearTimeout(armedTimer)
            armedTimer = window.setTimeout(() => { armed = false; setWakeHeard(false) }, 8000)
          }
        } else if (armed) {
          armed = false
          window.clearTimeout(armedTimer)
          setWakeHeard(false)
          setVoiceState('processing')
          setTranscript(text)
          commandHandlerRef.current(text)
        }
      }
    }
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        active = false
        setWakeOn(false)
        showNotice('Microphone access was denied. Allow it in your browser settings to use "Hey Aarvis".')
      }
    }
    recognition.onend = () => {
      if (!active) return
      quickEnds = Date.now() - startedAt < 1500 ? quickEnds + 1 : 0
      if (quickEnds >= 4) {
        active = false
        setWakeOn(false)
        showNotice('Wake word paused because the browser keeps interrupting it. Tap the toggle to retry.')
        return
      }
      window.setTimeout(() => {
        if (!active) return
        startedAt = Date.now()
        try { recognition.start() } catch { /* already started */ }
      }, 300)
    }
    startedAt = Date.now()
    try { recognition.start() } catch { /* ignore */ }
    return () => {
      active = false
      window.clearTimeout(armedTimer)
      setWakeHeard(false)
      recognition.onend = null
      try { recognition.stop() } catch { /* ignore */ }
    }
  }, [wakeOn, voiceState === 'listening', micState, micArmed])

  useEffect(() => {
    // Shortcut links can add ?listen=1 to start listening on open; iOS may still require a tap.
    const params = new URLSearchParams(window.location.search)
    if (params.get('listen') !== '1') return
    window.history.replaceState(null, '', window.location.pathname)
    const timer = window.setTimeout(() => startVoice(), 700)
    return () => window.clearTimeout(timer)
  }, [])

  function toggleWake() {
    if (wakeOn && micState !== 'granted' && !micArmed) {
      void enableMicrophone()
      return
    }
    const next = !wakeOn
    setWakeOn(next)
    if (next) setMicArmed(true)
    try { localStorage.setItem('aarvis.wake.v1', next ? '1' : '0') } catch { /* ignore */ }
    showNotice(next ? 'Wake word on. Say "Hey Aarvis" followed by your request.' : 'Wake word off.')
  }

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
    if (!cliToken) return
    let cancelled = false
    fetch('/api/google/status', { headers: { Authorization: `Bearer ${cliToken}` } })
      .then((response) => (response.ok ? response.json() : null))
      .then((status: { configured: boolean; connected: boolean } | null) => {
        if (!cancelled && status) setGoogle(status)
      })
      .catch(() => undefined)
    fetch('/api/spotify/status', { headers: { Authorization: `Bearer ${cliToken}` } })
      .then((response) => (response.ok ? response.json() : null))
      .then((status: { configured: boolean; connected: boolean } | null) => {
        if (!cancelled && status) setSpotify(status)
      })
      .catch(() => undefined)
    fetch('/api/health', { headers: { Authorization: `Bearer ${cliToken}` } })
      .then((response) => (response.ok ? response.json() : null))
      .then((health: { ai?: { ready?: boolean } } | null) => {
        if (!cancelled && health) setAiReady(Boolean(health.ai?.ready))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [cliToken])

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()
      window.clearTimeout(noticeTimer.current)
      speechAudioRef.current?.pause()
      if (speechObjectUrlRef.current) URL.revokeObjectURL(speechObjectUrlRef.current)
    }
  }, [])

  function showNotice(message: string) {
    setNotice(message)
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 5000)
  }

  function clearSpeechAudio() {
    const audio = speechAudioRef.current
    if (audio) {
      audio.onended = null
      audio.onerror = null
      audio.pause()
      audio.src = ''
      speechAudioRef.current = null
    }
    if (speechObjectUrlRef.current) {
      URL.revokeObjectURL(speechObjectUrlRef.current)
      speechObjectUrlRef.current = null
    }
  }

  function stopSpeech() {
    speechRequestRef.current += 1
    window.speechSynthesis?.cancel()
    clearSpeechAudio()
    setSpeechStatus('ready')
    setVoiceEngineStatus('LOCAL NEURAL VOICE · BRITISH ENGLISH')
    setVoiceState('idle')
  }

  useEffect(() => {
    if (!isIOSDevice) void loadVoiceModel().catch(() => undefined)
  }, [])

  async function speak(message: string) {
    const requestId = ++speechRequestRef.current
    clearSpeechAudio()
    // Kokoro is too heavy to download and run on a phone, so iOS uses the built-in voice.
    if ((isIOSDevice || !voiceModelReady) && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(message)
      const voices = window.speechSynthesis.getVoices()
      utterance.voice = voices.find((v) => /en-GB/i.test(v.lang) && /male|george|ryan|daniel/i.test(v.name))
        ?? voices.find((v) => /en-GB/i.test(v.lang)) ?? null
      utterance.lang = 'en-GB'
      utterance.rate = 1.05
      utterance.onstart = () => setVoiceState('speaking')
      utterance.onend = () => { if (requestId === speechRequestRef.current) setVoiceState('idle') }
      window.speechSynthesis.speak(utterance)
      return
    }
    setSpeechStatus('loading')
    setVoiceState('processing')
    setVoiceEngineStatus('LOADING KOKORO · FIRST USE DOWNLOADS MODEL')

    try {
      const tts = await loadVoiceModel()
      if (requestId !== speechRequestRef.current) return

      // Speak sentence by sentence so audio starts after the first one is generated.
      const sentences = message.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [message]
      const generate = (text: string) => tts.generate(text, { voice: 'bm_george', speed: 0.95 })
      let next: ReturnType<typeof generate> | null = generate(sentences[0])
      for (let i = 0; i < sentences.length; i += 1) {
        const output = await next!
        if (requestId !== speechRequestRef.current) return
        next = i + 1 < sentences.length ? generate(sentences[i + 1]) : null

        clearSpeechAudio()
        const objectUrl = URL.createObjectURL(output.toBlob())
        const audio = new Audio(objectUrl)
        speechObjectUrlRef.current = objectUrl
        speechAudioRef.current = audio
        const finished = new Promise<void>((resolve, reject) => {
          audio.onended = () => resolve()
          audio.onerror = () => reject(new Error('The generated voice audio could not be played.'))
        })
        audio.onplay = () => {
          if (requestId !== speechRequestRef.current) return
          setSpeechStatus('playing')
          setVoiceState('speaking')
          setVoiceEngineStatus('KOKORO · BM GEORGE · RUNNING LOCALLY')
        }
        await audio.play()
        await finished
        if (requestId !== speechRequestRef.current) return
      }
      clearSpeechAudio()
      setSpeechStatus('ready')
      setVoiceState('idle')
      setVoiceEngineStatus('LOCAL NEURAL VOICE · BRITISH ENGLISH')
    } catch (error) {
      if (requestId !== speechRequestRef.current) return
      clearSpeechAudio()
      setSpeechStatus('ready')
      setVoiceState('idle')
      setVoiceEngineStatus('LOCAL VOICE ERROR')
      const detail = error instanceof Error ? error.message : 'Unknown model or playback error.'
      showNotice(`Aarvis local voice failed: ${detail}`)
    }
  }

  async function bridge<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${cliToken}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const result = (await response.json().catch(() => ({}))) as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
    return result
  }

  function setPendingProposal(next: { id: string; summary: string; kind: string } | null) {
    proposalRef.current = next
    setProposal(next)
  }

  async function connectGoogle() {
    try {
      const { url } = await bridge<{ url: string }>('/api/google/start', {})
      window.location.href = url
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Couldn't start Google sign-in.")
    }
  }

  async function enterSleep() {
    sleepChangedAt.current = Date.now()
    setSleepMode(true)
    void document.documentElement.requestFullscreen?.().catch(() => undefined)
    try {
      await bridge<{ message: string }>('/api/system/sleep', {})
    } catch (error) {
      setSleepMode(false)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
      const message = error instanceof Error ? error.message : 'Could not start sleep mode.'
      showNotice(message)
      void speak(message)
    }
  }

  async function wakeUp() {
    sleepChangedAt.current = Date.now()
    setSleepMode(false)
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
    try {
      await bridge<{ message: string }>('/api/system/wake', {})
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Could not wake the screens.')
    }
  }

  async function changePcPower(action: 'standby' | 'wake' | 'power/restore') {
    if (powerPending) return
    setPowerPending(true)
    try {
      const result = await bridge<{ message: string }>(`/api/system/${action}`, {})
      const state = await bridge<PcState>('/api/system/state')
      setPcState(state)
      setPcError('')
      setSleepMode(!compact && state.sleeping)
      showNotice(result.message)
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Could not change PC power settings.')
    } finally {
      setPowerPending(false)
    }
  }

  function changeSleepBrightness(value: number) {
    setSleepBrightness(value)
    try { localStorage.setItem('aarvis.sleep.brightness', String(value)) } catch { /* ignore */ }
  }

  useEffect(() => {
    // Phone clients control the PC without inheriting its desktop sleep overlay.
    if (!cliToken) { setPcState(null); return }
    let cancelled = false
    const refresh = async () => {
      try {
        const state = await bridge<PcState>('/api/system/state')
        if (cancelled) return
        setPcState(state)
        setPcError('')
        if (Date.now() - sleepChangedAt.current >= 6000) setSleepMode(!compact && state.sleeping)
      } catch {
        if (!cancelled) {
          setPcState(null)
          setPcError('Home PC unavailable. Check that Aarvis and Tailscale are running at home.')
        }
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [cliToken, compact])

  useEffect(() => {
    if (!sleepMode || compact) return
    const onKey = (event: KeyboardEvent) => {
      // Arrow keys still adjust the brightness slider; any other key wakes.
      const onSlider = (event.target as HTMLElement | null)?.tagName === 'INPUT'
      if (onSlider && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return
      void wakeUp()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sleepMode, compact])

  async function connectSpotify() {
    try {
      const { url } = await bridge<{ url: string }>('/api/spotify/start', {})
      window.location.href = url
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Couldn't start Spotify sign-in.")
    }
  }

  async function proposeGoogle(kind: 'event' | 'draft', prompt: string) {
    try {
      const result = await bridge<{ id: string; summary: string; kind: string }>('/api/google/propose', { kind, prompt })
      setPendingProposal(result)
      const message = `${kind === 'event' ? 'Shall I add' : 'Shall I save'} ${result.summary}? Say confirm or cancel.`
      showNotice(message)
      void speak(message)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Google request failed.'
      showNotice(message)
      void speak(message)
    }
  }

  async function confirmProposal() {
    const current = proposalRef.current
    if (!current) return
    setPendingProposal(null)
    try {
      const result = await bridge<{ message: string }>('/api/google/confirm', { id: current.id })
      showNotice(result.message)
      void speak(result.message)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Google request failed.'
      showNotice(message)
      void speak(message)
    }
  }

  function cancelProposal() {
    setPendingProposal(null)
    showNotice('Cancelled. Nothing was saved.')
    void speak('Cancelled. Nothing was saved.')
  }

  async function googleBriefing(kind: 'morning' | 'evening') {
    const data = await bridge<{
      events: { title: string; start: string; allDay: boolean }[]
      inbox: { unreadEstimate: number; messages: { from: string; subject: string }[] }
    }>('/api/google/briefing')
    const today = new Date().toDateString()
    const time = (iso: string, allDay: boolean) => allDay ? 'all day' : new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    const describe = (list: typeof data.events) => list.map((event) => `${event.title}, ${time(event.start, event.allDay)}`).join('. ')
    const todayEvents = data.events.filter((event) => new Date(event.start).toDateString() === today)
    const tomorrowEvents = data.events.filter((event) => new Date(event.start).toDateString() !== today)
    const mail = data.inbox.messages.length
      ? `You have unread email, including ${data.inbox.messages.slice(0, 3).map((message) => `${message.from} about ${message.subject}`).join('. ')}.`
      : 'Your inbox has no unread messages.'
    return kind === 'morning'
      ? `${todayEvents.length ? `Today you have ${todayEvents.length} event${todayEvents.length === 1 ? '' : 's'}: ${describe(todayEvents)}.` : 'Your calendar is clear today.'} ${mail}`
      : `${tomorrowEvents.length ? `Tomorrow you have: ${describe(tomorrowEvents)}.` : 'Nothing is scheduled for tomorrow.'} ${mail}`
  }

  function runBriefing(kind: 'morning' | 'evening') {
    const openTasks = tasks.filter((task) => !task.completed)
    const doneTasks = tasks.filter((task) => task.completed)
    const trackedTasks = tasks.length
      ? tasks.map((task) => `${task.completed ? 'Completed' : 'Still open'}: ${task.title}`).join('. ')
      : 'There are no tasks in the local list yet.'
    const taskLine = kind === 'morning'
      ? `${openTasks.length ? `You have ${openTasks.length} open task${openTasks.length === 1 ? '' : 's'}: ${openTasks.map((task) => task.title).join('. ')}.` : 'Your local task list is clear.'}`
      : `You completed ${doneTasks.length} of ${tasks.length} tracked tasks. ${trackedTasks}`
    const opening = kind === 'morning' ? 'Good morning, Master.' : 'Evening debrief, Master.'
    const finish = (extra: string) => {
      const response = `${opening} ${taskLine} ${extra}`
      showNotice(response)
      void speak(response)
    }
    if (google.connected && cliToken) {
      googleBriefing(kind).then(
        (extra) => finish(extra),
        (error: unknown) => finish(`I couldn't reach Google: ${error instanceof Error ? error.message : 'unknown error'}.`),
      )
      return
    }
    finish(kind === 'morning'
      ? 'Calendar and email will be included once Google is connected.'
      : 'Tomorrow’s calendar and inbox follow-ups will appear when Google is connected. I will not start Spotify unless you explicitly ask me to play something.')
  }

  async function handleVoiceCommand(rawCommand: string) {
    const command = rawCommand.trim().replace(/^hey aarvis[,. ]*/i, '')
    if (proposalRef.current) {
      if (/^(yes|yeah|confirm|confirmed|go ahead|do it|save it|that'?s right|correct)\b/i.test(command)) {
        void confirmProposal()
        return
      }
      if (/^(no|nope|cancel|stop|never ?mind|don'?t)\b/i.test(command)) {
        cancelProposal()
        return
      }
      setPendingProposal(null)
    }
    if (/\b(good morning|morning briefing|morning routine|start my day)\b/i.test(command)) {
      runBriefing('morning')
      return
    }

    if (/\b(evening debrief|night routine|good night|wind.?down|wrap up my day)\b/i.test(command)) {
      runBriefing('evening')
      return
    }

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

    if (/\b(wake the (screens?|monitors?|displays?)|(screens?|monitors?|displays?) on|turn on (the |my )?(screens?|monitors?|displays?))\b/i.test(command)) {
      void changePcPower('wake')
      return
    }

    if (/\bwake up\b/i.test(command)) {
      void speak('I am here, Master. Your PC monitors have not been changed.')
      return
    }

    if (/\b(good ?night|go to sleep|turn off (the |my )?(monitors?|screens?|displays?)|(monitors?|screens?|displays?) off)\b/i.test(command)) {
      void changePcPower('standby')
      return
    }

    const musicWords = /^(?:please\s+)?(?:play|put on|queue up)\s+(.+)$/i.exec(command)
    const musicControl = /^(?:please\s+)?(pause|stop)(?:\s+(?:the\s+)?(?:music|song|spotify))?$|^(?:please\s+)?(resume|continue)(?:\s+(?:the\s+)?(?:music|song|spotify))?$|^(?:please\s+)?(?:(next|skip)(?:\s+(?:song|track))?|(previous|go back)(?:\s+(?:song|track))?)$/i.exec(command)
    if (musicWords || musicControl || /\b(spotify|play music)\b/i.test(command)) {
      if (!spotify.connected || !cliToken) {
        const response = 'Spotify is not connected yet. Connect it from the Connections panel and I will play on request.'
        showNotice(response)
        speak(response)
        return
      }
      try {
        let message: string
        if (musicControl) {
          const word = (musicControl[1] ?? musicControl[2] ?? musicControl[3] ?? musicControl[4] ?? '').toLowerCase()
          const action = word === 'stop' ? 'pause' : word === 'continue' ? 'resume' : word === 'skip' ? 'next' : word === 'go back' ? 'previous' : word
          message = (await bridge<{ message: string }>('/api/spotify/control', { action })).message
        } else if (musicWords) {
          const query = musicWords[1].replace(/\s+(?:on|in)\s+spotify$/i, '').replace(/^(?:some\s+)?/i, '').trim()
          const kind = /\bplaylist\b/i.test(query) ? 'playlist' : /\balbum\b/i.test(query) ? 'album' : 'track'
          message = (await bridge<{ message: string }>('/api/spotify/play', { query: query.replace(/\b(playlist|album)\b/gi, '').trim() || query, kind })).message
        } else {
          message = 'Tell me what to play, for example: play Blinding Lights.'
        }
        showNotice(message)
        void speak(message)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Spotify request failed.'
        showNotice(message)
        void speak(message)
      }
      return
    }

    if (/\b(schedule|calendar|meeting|appointment|remind me)\b/i.test(command)) {
      if (!google.connected || !cliToken) {
        const response = "Google Calendar isn't connected yet, so I haven't created an event. Connect your Google account to enable scheduling."
        showNotice(response)
        speak(response)
        return
      }
      if (/\b(what'?s|what is|show|read|do i have)\b.*\b(calendar|schedule|today|tomorrow)\b/i.test(command)) {
        try {
          const summary = await googleBriefing(/tomorrow/i.test(command) ? 'evening' : 'morning')
          showNotice(summary)
          void speak(summary)
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Google request failed.'
          showNotice(message)
          void speak(message)
        }
        return
      }
      await proposeGoogle('event', command)
      return
    }

    if (/\b(gmail|email|e-mail|draft|inbox)\b/i.test(command)) {
      if (!google.connected || !cliToken) {
        const response = 'Gmail is not connected yet, so I have not read or drafted any message. Gmail will never send a message without your review.'
        showNotice(response)
        speak(response)
        return
      }
      if (/\b(draft|write|compose)\b/i.test(command)) {
        await proposeGoogle('draft', command)
        return
      }
      try {
        const data = await bridge<{ inbox: { messages: { from: string; subject: string }[] } }>('/api/google/briefing').then((result) => result.inbox)
        const response = data.messages.length
          ? `You have unread email, including ${data.messages.slice(0, 5).map((message) => `${message.from} about ${message.subject}`).join('. ')}.`
          : 'Your inbox has no unread messages.'
        showNotice(response)
        void speak(response)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Google request failed.'
        showNotice(message)
        void speak(message)
      }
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

    if (!cliToken) {
      const response = "I can manage your local tasks and read briefings, but the local AI is not connected yet. Start Ollama and connect the Aarvis local CLI."
      showNotice(response)
      speak(response)
      return
    }
    try {
      const response = await fetch('/api/assistant', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cliToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt: command }),
      })
      const result: { answer?: string; error?: string } = await response.json()
      if (!response.ok) throw new Error(result.error ?? `Local AI request failed (${response.status}).`)
      const answer = result.answer
      if (!answer) throw new Error('Local AI returned an empty response.')
      showNotice(answer)
      speak(answer)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Local AI request failed.'
      showNotice(message)
      speak(message)
    }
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
    recognition.continuous = true
    recognition.interimResults = true
    let heard = ''
    let silenceTimer: number | undefined
    let submitted = false
    const submit = () => {
      window.clearTimeout(silenceTimer)
      if (submitted) return
      submitted = true
      submitVoiceRef.current = null
      try { recognition.stop() } catch { /* already stopped */ }
      const text = heard.trim()
      recognitionRef.current = null
      if (!text) {
        setVoiceState('idle')
        return
      }
      setTranscript(text)
      setVoiceState('processing')
      void handleVoiceCommand(text)
    }
    submitVoiceRef.current = submit
    recognition.onresult = (event) => {
      let text = ''
      for (let i = 0; i < event.results.length; i += 1) text += `${event.results[i]?.[0]?.transcript ?? ''} `
      heard = text
      setTranscript(text.trim())
      window.clearTimeout(silenceTimer)
      silenceTimer = window.setTimeout(submit, 2000)
    }
    recognition.onerror = (event) => {
      window.clearTimeout(silenceTimer)
      if (event.error === 'no-speech' || event.error === 'aborted') return
      submitted = true
      submitVoiceRef.current = null
      setVoiceState('idle')
      const response = event.error === 'not-allowed'
        ? 'Microphone access was denied. Allow microphone access in your browser settings to use voice input.'
        : `Voice input stopped (${event.error}). Tap the microphone to try again.`
      showNotice(response)
    }
    recognition.onend = () => {
      if (!submitted) {
        if (heard.trim()) submit()
        else {
          window.clearTimeout(silenceTimer)
          submitVoiceRef.current = null
          recognitionRef.current = null
          setVoiceState((current) => current === 'listening' ? 'idle' : current)
        }
      }
    }
    recognitionRef.current = recognition
    setTranscript('')
    setVoiceState('listening')
    try {
      recognition.start()
    } catch (error) {
      submitVoiceRef.current = null
      recognitionRef.current = null
      setVoiceState('idle')
      showNotice(error instanceof Error ? `Couldn't start voice input: ${error.message}` : "Couldn't start voice input.")
    }
  }

  function stopVoice() {
    if (submitVoiceRef.current) {
      submitVoiceRef.current()
      return
    }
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
    <main className={`app-shell mobile-view-${mobileView}${pcState?.lowPower ? ' low-power' : ''}`}>
      <nav className="mobile-nav" aria-label="Phone navigation">
        {(['talk', 'tasks', 'week', 'more'] as const).map((view) => (
          <button key={view} type="button" aria-current={mobileView === view ? 'page' : undefined} onClick={() => {
            setMobileView(view)
            window.scrollTo({ top: 0 })
          }}>{view === 'talk' ? 'Aarvis' : view === 'week' ? 'Calendar' : view === 'more' ? 'More' : 'Tasks'}</button>
        ))}
      </nav>
      <aside className="sidebar">
        <a className="brand" href="#" aria-label="Aarvis AI home">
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
          {notice && <p className="notice-message" role="status">{notice}</p>}
          <section className="welcome-row">
            <div>
              <p className="eyebrow">{formatDate(now).toUpperCase()}</p>
              <h1>{greeting}, <span>Master.</span></h1>
              <p className="welcome-subtitle">Your personal command center is ready when you are.</p>
            </div>
            <div className="welcome-actions">
              <button className="secondary-button desktop-sleep" type="button" onClick={() => void enterSleep()} title="Dim this window and turn off your other displays until you press Wake.">
                <span aria-hidden="true">☾</span> Sleep
              </button>
              <button className="primary-button" onClick={() => {
                setMobileView('tasks')
                window.setTimeout(() => taskInput.current?.focus(), 0)
              }}>
                <span className="button-plus">+</span> Add a task
              </button>
            </div>
          </section>

          <section className="panel pc-controls" aria-label="Home PC controls">
            <div>
              <h2>Home PC</h2>
              <p role="status">{pcError || (!cliToken ? 'Connect your local bridge under More / Connections.' : !pcState ? 'Connecting...' : pcState.lowPower ? (pcState.busy ? 'Low-power mode · performance boost active' : 'Low-power mode · available for requests') : 'Normal power mode')}</p>
            </div>
            <div className="pc-actions">
              <button className="voice-button" type="button" disabled={powerPending || !pcState} onClick={() => void changePcPower('standby')}>{powerPending ? 'Applying...' : 'All monitors off + low power'}</button>
              <details className="pc-options">
                <summary>PC options</summary>
                <button className="voice-test-button" type="button" disabled={powerPending || !pcState} onClick={() => void changePcPower('wake')}>Turn monitors on</button>
                <button className="voice-test-button" type="button" disabled={powerPending || !pcState?.lowPower} onClick={() => void changePcPower('power/restore')}>Exit low power</button>
              </details>
            </div>
            <p className="pc-hint">Opening or waking Aarvis never turns on your PC monitors.</p>
          </section>

          <section className={`jarvis voice-${voiceState}`} aria-label="Aarvis voice interface">
            <span className="jv-corner jv-tl" />
            <span className="jv-corner jv-tr" />
            <span className="jv-corner jv-bl" />
            <span className="jv-corner jv-br" />
            <div className="jv-scan" aria-hidden="true" />
            <div className="jv-title">
              <span className="jv-wordmark">A A R V I S</span>
              <span className="jv-subtitle">PERSONAL INTELLIGENCE · {wakeHeard ? 'AWAKE' : voiceState === 'idle' ? (wakeActive ? 'SAY “HEY AARVIS”' : 'STANDING BY') : voiceState.toUpperCase()}</span>
            </div>

            <div className="jv-side jv-left">
              <div className="jv-panel">
                <span className="jv-label">LOCAL TIME</span>
                <strong className="jv-big">{formatClock(now)}</strong>
                <span className="jv-sub">{formatDate(now).toUpperCase()}</span>
              </div>
              <div className="jv-panel">
                <span className="jv-label">TASK MATRIX</span>
                <div className="jv-split">
                  <div><strong className="jv-num">{pendingCount.toString().padStart(2, '0')}</strong><span>OPEN</span></div>
                  <div><strong className="jv-num jv-amber">{completedCount.toString().padStart(2, '0')}</strong><span>DONE</span></div>
                </div>
                <div className="jv-gauge"><span style={{ width: `${pendingCount + completedCount ? Math.round((completedCount / (pendingCount + completedCount)) * 100) : 0}%` }} /></div>
              </div>
              <div className="jv-panel">
                <span className="jv-label">VOICE CHANNEL</span>
                <span className="jv-line"><i className={`jv-led${voiceState !== 'idle' ? ' on' : ''}`} /> {voiceState === 'listening' ? 'RECEIVING' : voiceState === 'speaking' ? 'TRANSMITTING' : voiceState === 'processing' ? 'ANALYSING' : 'IDLE'}</span>
                <span className="jv-sub">{voiceEngineStatus}</span>
              </div>
            </div>

            <div className="jv-center">
              <button
                className={`jv-core${voiceState === 'listening' ? ' core-listening' : ''}`}
                type="button"
                onClick={voiceState === 'listening' ? stopVoice : startVoice}
                aria-label={voiceState === 'listening' ? 'Stop listening to Aarvis' : 'Talk to Aarvis'}
              >
                <ArcReactor />
              </button>
              <div className="hero-copy jv-copy">
                <h2>{wakeHeard ? 'Yes, Master?' : voiceState === 'listening' ? 'I’m listening.' : voiceState === 'speaking' ? 'At your service.' : voiceState === 'processing' ? 'On it, Master.' : 'At your command.'}</h2>
                <p>{transcript ? `“${transcript}”` : 'Tap the core, say “Hey Aarvis”, or ask Siri to “Ask Aarvis”.'}</p>
                <div className="voice-actions">
                  <button
                    className={`voice-button${voiceState === 'listening' ? ' is-listening' : ''}`}
                    type="button"
                    onClick={voiceState === 'listening' ? stopVoice : startVoice}
                    aria-label={voiceState === 'listening' ? 'Stop listening' : 'Start voice command'}
                  >
                    <span className="voice-button-icon">{voiceState === 'listening' ? '■' : '◖'}</span>
                    {voiceState === 'listening' ? 'Stop listening' : 'Tap to talk'}
                  </button>
                  <details className="voice-options">
                    <summary>Voice options</summary>
                  <button
                    className={`voice-test-button${wakeOn && !isHomeScreenApp ? ' is-on' : ''}`}
                    type="button"
                    onClick={toggleWake}
                    aria-pressed={wakeOn && !isHomeScreenApp}
                    disabled={isHomeScreenApp}
                  >
                    {isHomeScreenApp ? 'Hey Aarvis: USE SIRI' : !wakeOn ? 'Hey Aarvis: OFF' : micState === 'granted' || micArmed ? 'Hey Aarvis: ON' : 'Hey Aarvis: TAP TO ENABLE'}
                  </button>
                  <button
                    className="voice-test-button"
                    type="button"
                    onClick={speechStatus === 'ready'
                      ? () => void speak('Good evening, Master. I am Aarvis, your personal assistant. How may I help you?')
                      : stopSpeech}
                    aria-label={speechStatus === 'ready' ? 'Hear Aarvis voice sample' : 'Stop Aarvis voice'}
                  >
                    {speechStatus === 'ready' ? 'Hear voice' : speechStatus === 'loading' ? 'Cancel voice' : 'Stop voice'}
                  </button>
                  </details>
                </div>
                {proposal && (
                  <div className="proposal-card" role="alertdialog" aria-label="Confirm Google action">
                    <p>{proposal.summary}</p>
                    <div>
                      <button type="button" onClick={() => void confirmProposal()}>Confirm</button>
                      <button type="button" onClick={cancelProposal}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="jv-side jv-right">
              <div className="jv-panel">
                <span className="jv-label">SYSTEMS</span>
                <ul className="jv-systems">
                  <li><i className={`jv-led${aiReady ? ' on' : ''}`} /> AI CORE <b>{aiReady ? 'ONLINE' : 'OFFLINE'}</b></li>
                  <li><i className={`jv-led${google.connected ? ' on' : ''}`} /> CALENDAR · MAIL <b>{google.connected ? 'LINKED' : 'NOT LINKED'}</b></li>
                  <li><i className={`jv-led${spotify.connected ? ' on' : ''}`} /> SPOTIFY <b>{spotify.connected ? 'LINKED' : 'NOT LINKED'}</b></li>
                  <li><i className={`jv-led${wakeOn && !isHomeScreenApp ? ' on' : ''}`} /> WAKE WORD <b>{isHomeScreenApp ? 'USE SIRI' : wakeOn ? 'ARMED' : 'OFF'}</b></li>
                  <li>
                    <i className={`jv-led${micState === 'granted' ? ' on' : ''}`} /> MICROPHONE
                    {isHomeScreenApp
                      ? <b>ON TAP</b>
                      : micState === 'granted'
                      ? <b>ENABLED</b>
                      : <button type="button" className="jv-enable" onClick={() => void enableMicrophone()}>{micState === 'denied' ? 'BLOCKED · RETRY' : 'ENABLE'}</button>}
                  </li>
                </ul>
              </div>
              <div className="jv-panel">
                <span className="jv-label">PROTOCOL</span>
                <span className="jv-line">MODEL · QWEN3 4B</span>
                <span className="jv-line">VOICE · KOKORO BM GEORGE</span>
                <span className="jv-line">MEMORY · LOCAL ONLY</span>
              </div>
            </div>

            <div className="hud-wave" aria-hidden="true">
              {Array.from({ length: 64 }, (_, index) => (
                <span key={index} style={{ animationDelay: `${(index % 16) * 0.07}s` }} />
              ))}
            </div>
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
              <div className="connection-value"><span className={aiReady ? 'status-dot' : 'disconnected-dot'} /> {aiReady ? 'Qwen3 4B ready' : 'Ollama not ready'}</div>
              <div className="stat-foot">Private, replaceable model runtime</div>
              <a href="#connections" className="stat-arrow" aria-label="View connections">↗</a>
            </article>
          </section>

          <section className="routine-grid" aria-label="Daily briefings and routines">
            <article className="routine-card morning-routine">
              <div className="routine-topline"><span className="routine-icon">☼</span><span className="routine-label">START YOUR DAY</span></div>
              <h2>Morning briefing</h2>
              <p>Calendar · inbox · priorities · tasks</p>
              <button type="button" onClick={() => runBriefing('morning')}>Preview briefing <span>↗</span></button>
            </article>
            <article className="routine-card evening-routine">
              <div className="routine-topline"><span className="routine-icon">☾</span><span className="routine-label">WIND DOWN</span></div>
              <h2>Evening debrief</h2>
              <p>Wins · unfinished tasks · tomorrow · follow-ups</p>
              <button type="button" onClick={() => runBriefing('evening')}>Preview debrief <span>↗</span></button>
            </article>
            <article className="routine-card music-routine">
              <div className="routine-topline"><span className="routine-icon">♫</span><span className="routine-label">ALWAYS YOUR CALL</span></div>
              <h2>Spotify, on request</h2>
              <p>No automatic playback. Ask for calm music when you want it—even for five minutes.</p>
              <span className="music-manual-label"><span className="manual-dot" /> NEVER AUTO-STARTS</span>
            </article>
          </section>

          <section className="panel week-panel" id="week" aria-label="This week">
            <div className="panel-header">
              <div>
                <p className="eyebrow">GOOGLE CALENDAR</p>
                <h2>This week</h2>
              </div>
              <span className="panel-date">{!google.connected ? 'NOT CONNECTED' : weekError ? 'UNAVAILABLE' : week ? `${week.length} EVENT${week.length === 1 ? '' : 'S'}` : 'LOADING'}</span>
            </div>
            {!google.connected && <p className="panel-description">Connect Google under Connections to see your week here.</p>}
            {weekError && <p className="storage-message">{weekError}</p>}
            {google.connected && week && (
              <div className="week-grid">
                {Array.from({ length: 7 }, (_, index) => {
                  const day = new Date(now)
                  day.setHours(0, 0, 0, 0)
                  day.setDate(day.getDate() + index)
                  const events = week.filter((event) => dayKey(eventDate(event)) === dayKey(day))
                  return (
                    <div key={index} className={`week-day${index === 0 ? ' is-today' : ''}`}>
                      <div className="week-day-head">
                        <span>{day.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()}</span>
                        <strong>{day.getDate()}</strong>
                      </div>
                      {events.length === 0 && <span className="week-empty">Clear</span>}
                      {events.map((event) => (
                        <div key={event.id} className="week-event">
                          <time>{event.allDay ? 'ALL DAY' : eventDate(event).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</time>
                          <span>{event.title}</span>
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            )}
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
                <span className="connection-count">{(google.connected ? 2 : 0) + (spotify.connected ? 1 : 0) + (aiReady ? 1 : 0)} / 4</span>
              </div>
              <p className="panel-description">Connect the services that make Aarvis useful in your everyday routine.</p>
              <div className="integration-row">
                <div className="integration-icon calendar-icon">▦</div>
                <div className="integration-copy"><strong>Google Calendar</strong><span>Read your day &amp; schedule events</span></div>
                {google.connected ? <span className="connect-label">CONNECTED</span> : <button className="connect-button" type="button" disabled={!google.configured} onClick={() => void connectGoogle()}>{google.configured ? 'CONNECT' : 'NEEDS .ENV'}</button>}
              </div>
              <div className="integration-row">
                <div className="integration-icon gmail-icon">G</div>
                <div className="integration-copy"><strong>Gmail</strong><span>Inbox summaries &amp; drafts · never auto-sends</span></div>
                {google.connected ? <span className="connect-label">CONNECTED</span> : <button className="connect-button" type="button" disabled={!google.configured} onClick={() => void connectGoogle()}>{google.configured ? 'CONNECT' : 'NEEDS .ENV'}</button>}
              </div>
              <div className="integration-row">
                <div className="integration-icon local-ai-icon">✳</div>
                <div className="integration-copy"><strong>Local AI · Ollama</strong><span>Qwen3 4B · switchable provider</span></div>
                <span className="connect-label">{aiReady ? 'CONNECTED' : 'NOT READY'}</span>
              </div>
              <div className="integration-row">
                <div className="integration-icon spotify-icon">♫</div>
                <div className="integration-copy"><strong>Spotify</strong><span>Plays only when you ask · never routine-triggered</span></div>
                {spotify.connected ? <span className="connect-label">CONNECTED</span> : <button className="connect-button" type="button" disabled={!spotify.configured} onClick={() => void connectSpotify()}>{spotify.configured ? 'CONNECT' : 'NEEDS .ENV'}</button>}
              </div>
              <div className="integration-tip">
                <span className="tip-icon">i</span>
                <p>Direct Google connections need your authorization. Qwen3 4B is an Apache-2.0 local-model starting point for your 32 GB RAM and RTX 3060 Ti. Aarvis can switch models without changing integrations.</p>
              </div>
              <details className="cli-setup">
                <summary>Set up local AI &amp; coding assistant</summary>
                <p>Install Ollama, then run <code>ollama pull qwen3:4b-instruct-2507-q4_K_M</code>. Start <code>npm run aarvis:cli</code> in this project terminal and paste its session token here. Voice coding requests use Copilot CLI on a separate Git branch; approve its tool requests in that terminal.</p>
                <label htmlFor="cli-token">Local bridge session token</label>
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
      {sleepMode && !compact && (
        <SleepScreen now={now} brightness={sleepBrightness} onBrightness={changeSleepBrightness} onWake={() => void wakeUp()} />
      )}
    </main>
  )
}

export default App
