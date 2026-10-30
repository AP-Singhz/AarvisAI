import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { KokoroTTS as KokoroModel } from 'kokoro-js'
import DesktopPlayer from './DesktopPlayer'
import { LocalSetup, useLocalContext } from './localContext'
import { useSpotifyWebPlayback, WebPlaybackSetup } from './spotifyWebPlayback'
import { Places, usePlaces } from './Places'
import { Pagination, PagedText, usePagination } from './Pagination'
import WeatherForecast from './WeatherForecast'
import GoogleMapsSetup from './GoogleMapsSetup'
import TravelWidget from './TravelWidget'
import { useSharedTasks } from './sharedTasks'
import { CommandCenter } from './agent/CommandCenter'
import { ArcReactor } from './ArcReactor'
import { JarvisHud } from './JarvisHud'
import './desktopViews.css'

type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking'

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
          <input aria-label="Sleep brightness" aria-valuetext={`${brightness}%`} type="range" min={3} max={100} value={brightness} onChange={(event) => onBrightness(Number(event.target.value))} />
        </label>
        <output aria-live="polite">{brightness}%</output>
        <button type="button" onClick={onWake}>Wake</button>
      </div>
    </div>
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
  const [view, setView] = useState('home')
  const [connectionView, setConnectionView] = useState('services')
  const [calendarDay, setCalendarDay] = useState(0)
  const [assistantDraft, setAssistantDraft] = useState('')
  const [mapsUrl, setMapsUrl] = useState('')
  const [taskTitle, setTaskTitle] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [notice, setNotice] = useState('')
  const [lastResponse, setLastResponse] = useState('')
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
  const local = useLocalContext(cliToken)
  const memory = usePlaces(cliToken, local.location)
  const { tasks, setTasks, ready: storageReady, error: storageError, synced: tasksSynced } = useSharedTasks(cliToken)
  const taskPages = usePagination(tasks, 4)
  const [codeTaskId, setCodeTaskId] = useState('')
  const [codeTaskStatus, setCodeTaskStatus] = useState('')
  const [google, setGoogle] = useState({ configured: false, connected: false })
  const [spotify, setSpotify] = useState({ configured: false, connected: false })
  const spotifyWeb = useSpotifyWebPlayback(cliToken, spotify.connected, 'pc')
  const [aiReady, setAiReady] = useState(false)
  const [aiLabel, setAiLabel] = useState('Local · qwen3:4b')
  const [serviceError, setServiceError] = useState('')
  const [servicesChecked, setServicesChecked] = useState(false)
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
  const [lastReply, setLastReply] = useState('')
  const [following, setFollowing] = useState(false)
  const followUpRef = useRef(false)
  const previousVoiceRef = useRef<VoiceState>('idle')
  const [sleepMode, setSleepMode] = useState(false)
  const [sleepBrightness, setSleepBrightness] = useState(() => {
    try { return Math.min(100, Math.max(3, Number(localStorage.getItem('aarvis.sleep.brightness')) || 35)) } catch { return 35 }
  })
  const sleepChangedAt = useRef(0)
  const wakeActive = !isHomeScreenApp && wakeOn && (micState === 'granted' || micArmed)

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
    const previous = previousVoiceRef.current
    previousVoiceRef.current = voiceState
    if (previous === 'listening' && voiceState !== 'listening') setFollowing(false)
    if (previous !== 'speaking' || voiceState !== 'idle' || !followUpRef.current) return
    followUpRef.current = false
    if (!wakeOn || isHomeScreenApp || (micState !== 'granted' && !micArmed)) return
    const timer = window.setTimeout(() => { setFollowing(true); startVoice() }, 450)
    return () => window.clearTimeout(timer)
  }, [voiceState])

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
    let active = false
    async function check(initial = false) {
      if (active || (!initial && document.visibilityState === 'hidden')) return
      active = true
      try {
        const response = await fetch('/api/health', { headers: { Authorization: `Bearer ${cliToken}` }, signal: AbortSignal.timeout(12_000) })
        if (!response.ok) throw new Error(response.status === 401 ? 'The bridge token does not match. Open Settings → AI setup.' : 'The local bridge is unavailable. Reconnecting automatically…')
        const health = await response.json() as { ai?: { ready?: boolean; provider?: string; model?: string }; services?: { google: typeof google; spotify: typeof spotify } }
        if (cancelled) return
        setAiReady(Boolean(health.ai?.ready))
        if (health.ai?.model) setAiLabel(`${health.ai.provider === 'gemini' ? 'Gemini' : 'Local'} · ${health.ai.model}`)
        if (health.services) { setGoogle(health.services.google); setSpotify(health.services.spotify) }
        setServiceError('')
      } catch (error) {
        if (!cancelled) { setAiReady(false); setServiceError(error instanceof Error ? error.message : 'Connection failed. Retrying automatically…') }
      } finally { if (!cancelled) setServicesChecked(true); active = false }
    }
    void check(true)
    const timer = window.setInterval(() => void check(), 20_000)
    const visible = () => { if (document.visibilityState === 'visible') void check() }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', visible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', visible)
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
    setLastResponse(message)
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
    followUpRef.current = false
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
      signal: AbortSignal.timeout(route.includes('/assistant') ? 120_000 : 30_000),
    })
    const result = (await response.json().catch(() => ({}))) as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
    return result
  }

  function setPendingProposal(next: { id: string; summary: string; kind: string } | null) {
    proposalRef.current = next
    setProposal(next)
    if (next) setView('assistant')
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
    // scripts/displays.ps1 makes the window fullscreen after the other displays are off, so it also works by voice.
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

  function changeSleepBrightness(value: number) {
    setSleepBrightness(value)
    try { localStorage.setItem('aarvis.sleep.brightness', String(value)) } catch { /* ignore */ }
  }

  useEffect(() => {
    // Keeps the dimmed screen in sync when sleep or wake is triggered elsewhere, such as through Siri.
    if (!cliToken) return
    const timer = window.setInterval(() => {
      if (Date.now() - sleepChangedAt.current < 6000) return
      bridge<{ sleeping: boolean }>('/api/system/state').then(
        (state) => setSleepMode(state.sleeping),
        () => undefined,
      )
    }, 3000)
    return () => window.clearInterval(timer)
  }, [cliToken])

  useEffect(() => {
    if (!sleepMode) return
    const onKey = (event: KeyboardEvent) => {
      // Keep navigation and native keyboard controls available without waking.
      if (event.key === 'Tab') return
      const onControls = (event.target as HTMLElement | null)?.closest('.sleep-controls')
      if (onControls) return
      // The sleep script taps Alt and F11 to make the window fullscreen; those must not wake it.
      if (['Alt', 'F11', 'Control', 'Shift', 'Meta'].includes(event.key)) return
      void wakeUp()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sleepMode])

  async function connectSpotify() {
    try {
      const { url } = await bridge<{ url: string }>('/api/spotify/start', {})
      window.location.href = url
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Couldn't start Spotify sign-in.")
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
    setMapsUrl('')
    if (/^(thanks|thank you|that'?s all|that is all|nothing|no thanks|never ?mind|stop|bye|goodbye|all good)[.!, ]*(aarvis)?[.! ]*$/i.test(command)) {
      followUpRef.current = false
      setLastReply('Anytime.')
      void speak('Anytime.')
      return
    }
    try {
      const result = await memory.command(command)
      if (result) {
        setMapsUrl(result.mapsUrl ?? '')
        setLastReply(result.answer)
        if (view !== 'home') setView('assistant')
        showNotice(result.answer)
        void speak(result.answer)
        return
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Saved places request failed.')
      setView('assistant')
      return
    }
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
    if (/\b(wake up|wake the (screens?|monitors?|displays?)|(screens?|monitors?|displays?) on|turn on (the |my )?(screens?|monitors?|displays?))\b/i.test(command)) {
      void wakeUp()
      return
    }

    if (/^(good ?night|go to sleep|turn off (the |my )?(monitors?|screens?|displays?)|(monitors?|screens?|displays?) off)\b/i.test(command)) {
      void enterSleep()
      return
    }

    if (!cliToken) {
      const response = 'The Aarvis server is not connected yet. Add its session token in Settings.'
      showNotice(response)
      speak(response)
      return
    }

    // Only explicit requests about the app's own code go to the Copilot coding CLI; everything else goes to the agent.
    if (/^(copilot|code task|coding task)\b[:,]?\s+|\b(change|update|fix|add a feature to|edit)\s+(the |your )?(aarvis )?(app|code|codebase|source)\b/i.test(command)) {
      try {
        const result = await bridge<{ id?: string; message?: string }>('/api/code-tasks', { prompt: command.replace(/^(copilot|code task|coding task)\b[:,]?\s+/i, ''), location: local.location })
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

    setVoiceState('processing')
    try {
      const wantsMusic = spotify.connected && /\b(play|pause|resume|skip|next|previous|song|track|music|spotify|playlist|album)\b/i.test(command)
      const result = await bridge<{ reply: string; tools: { name: string; ok: boolean }[] }>('/api/agent/chat', {
        prompt: command,
        location: local.location,
        surface: 'pc',
        voice: true,
        spotifyDeviceId: wantsMusic ? spotifyWeb.activate() : undefined,
      })
      if (result.tools.some((tool) => tool.name.startsWith('save_place'))) void memory.refresh()
      window.dispatchEvent(new CustomEvent('aarvis:agent-updated'))
      showNotice(result.reply)
      setLastReply(result.reply)
      // Keep the conversation going: after Aarvis finishes speaking, listen for a follow-up without the wake word.
      followUpRef.current = wakeOn && !isHomeScreenApp
      speak(result.reply)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The agent request failed.'
      showNotice(message)
      setLastReply(message)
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
  const selectedDay = new Date(now)
  selectedDay.setDate(selectedDay.getDate() + calendarDay)
  const calendarPages = usePagination((week ?? []).filter((event) => dayKey(eventDate(event)) === dayKey(selectedDay)), 3)
  const views = [['home', 'Home'], ['agent', 'Command center'], ['overview', 'Overview'], ['assistant', 'Ask Aarvis'], ['tasks', 'My tasks'], ['calendar', 'Calendar'], ['music', 'Music'], ['places', 'Places & travel'], ['connections', 'Settings']]

  return (
    <main className={`app-shell desktop-views view-${view}`}>
      <aside className="sidebar">
        <a className="brand" href="#overview" onClick={(event) => { event.preventDefault(); setView('agent') }} aria-label="Aarvis AI home">
          <span className="brand-mark">A</span>
          <span className="brand-name">AARVIS<span>AI</span></span>
        </a>

        <div className="sidebar-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Main navigation">
          {views.map(([id, label]) => <button key={id} type="button" className={`nav-item${view === id ? ' active' : ''}`} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>{label}{id === 'tasks' && pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}</button>)}
        </nav>

        <div className="sidebar-spacer" />
        <div className="sidebar-note">
          <span className="live-dot" />
          <div>
            <strong>Personal workspace</strong>
            <span>{tasksSynced ? 'Memory synced with PC' : 'Memory waiting to sync'}</span>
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
          <div className="breadcrumb">Workspace <span>/</span> {views.find(([id]) => id === view)?.[1]}</div>
          <div className="topbar-right">
            <button type="button" className="system-status connection-status-button" onClick={() => setView('connections')} title={serviceError || 'Connections recover automatically'}><span className={aiReady ? 'status-dot' : 'disconnected-dot'} /> {!servicesChecked ? 'CHECKING SERVICES' : serviceError ? 'RECONNECTING' : aiReady ? 'AI ONLINE' : 'AI NOT READY'}</button>
            <div className="topbar-divider" />
            <time className="topbar-time">{formatClock(now)}</time>
          </div>
        </header>

        <div className="dashboard">
          {view === 'home' && (
            <div className="desktop-pane hud-pane">
              <JarvisHud
                token={cliToken}
                name="Aaron"
                context={local.context}
                weatherError={local.error}
                events={week}
                tasks={tasks}
                onNavigate={setView}
                voice={{
                  state: voiceState,
                  heard: wakeHeard,
                  wakeOn,
                  wakeActive,
                  supported: !isHomeScreenApp,
                  micBlocked: micState === 'denied',
                  transcript,
                  reply: lastReply,
                  following,
                  engine: voiceEngineStatus,
                  onTalk: () => { if (voiceState === 'speaking') stopSpeech(); else if (voiceState === 'listening') stopVoice(); else startVoice() },
                  onToggleWake: toggleWake,
                  onEnableMic: () => void enableMicrophone(),
                  onAsk: (text) => { setTranscript(text); void handleVoiceCommand(text) },
                }}
              />
            </div>
          )}
          {view === 'agent' && (
            <div className="desktop-pane agent-pane">
              <CommandCenter
                token={cliToken}
                location={local.location ?? undefined}
                weather={local.context?.weather ?? null}
                events={week}
                tasks={tasks}
                spotifyDeviceId={() => spotifyWeb.activate()}
                onNavigate={setView}
                voice={{
                  state: voiceState,
                  heard: wakeHeard,
                  wakeActive,
                  wakeOn,
                  supported: !isHomeScreenApp,
                  onTalk: () => { if (voiceState === 'listening') stopVoice(); else startVoice() },
                  onToggleWake: toggleWake,
                }}
                onReply={(result) => { if (result.tools.some((tool) => tool.name === 'save_place')) void memory.refresh() }}
              />
            </div>
          )}
          <section hidden={view === 'agent' || view === 'home'} className="welcome-row">
            <div>
              <p className="eyebrow">{formatDate(now).toUpperCase()}</p>
              <h1>{greeting}, <span>Master.</span></h1>
              <p className="welcome-subtitle">{serviceError || 'Your week, your day, your music. One connected workspace.'}</p>
            </div>
            <div className="welcome-actions">
              <button className="secondary-button" type="button" onClick={() => void enterSleep()} title="Dim this window and turn off your other displays until you press Wake.">
                <span aria-hidden="true">☾</span> Sleep
              </button>
              <button className="primary-button" onClick={() => { setView('tasks'); window.setTimeout(() => taskInput.current?.focus(), 0) }}>
                <span className="button-plus">+</span> Add a task
              </button>
            </div>
          </section>

          <section hidden={view !== 'overview'} className={`jarvis voice-${voiceState}`} aria-label="Aarvis voice interface">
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
                <p>{transcript ? 'Voice request received. Open Ask Aarvis to read the response.' : 'Tap the core or open Ask Aarvis to type a request.'}</p>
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
                </div>
                <form className="overview-ask" onSubmit={(event) => {
                  event.preventDefault()
                  if (assistantDraft.trim()) { setMapsUrl(''); void handleVoiceCommand(assistantDraft); setAssistantDraft(''); setView('assistant') }
                }}>
                  <input aria-label="Quick message Aarvis" placeholder="Ask about your day…" value={assistantDraft} onChange={(event) => setAssistantDraft(event.target.value)} maxLength={800} />
                  <button type="submit" disabled={!assistantDraft.trim()}>Ask</button>
                </form>
                <button type="button" className="overview-response" onClick={() => setView('assistant')}>{lastResponse ? `${lastResponse.slice(0, 110)}${lastResponse.length > 110 ? '…' : ''}` : 'Try “What is the weather this week?” or “Remember my work is at…”'}</button>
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
                <span className="jv-line">MODEL · {aiLabel.toUpperCase()}</span>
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

          <section hidden={view !== 'overview'} className="stat-grid" aria-label="Today's overview">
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
              <div className="connection-value"><span className={aiReady ? 'status-dot' : 'disconnected-dot'} /> {!servicesChecked ? 'Checking local AI…' : aiReady ? `${aiLabel} ready` : 'AI not ready'}</div>
              <div className="stat-foot">Private, replaceable model runtime</div>
              <button type="button" onClick={() => setView('connections')} className="stat-arrow" aria-label="Open settings">↗</button>
            </article>
          </section>

          {view === 'overview' && <>
            <WeatherForecast context={local.context} error={local.error} onRefresh={local.refresh} onSetup={() => { setConnectionView('maps'); setView('connections') }} />
            <section className="panel overview-agenda" aria-label="Upcoming agenda">
              <header className="widget-heading"><div><p className="eyebrow">GOOGLE CALENDAR</p><h2>Coming up</h2></div><button type="button" onClick={() => setView('calendar')}>Week</button></header>
              {!google.connected ? <button type="button" className="widget-link" onClick={() => setView('connections')}>Connect your calendar</button> : weekError ? <p className="widget-warning">{weekError}</p> : !week ? <p>Loading your agenda…</p> : <>
                <ul className="overview-list">{week.filter((event) => event.allDay ? eventDate(event) >= new Date(now.getFullYear(), now.getMonth(), now.getDate()) : new Date(event.end) > now).slice(0, 2).map((event) => <li key={event.id}><time>{eventDate(event).toLocaleDateString('en-CA', { weekday: 'short' })}<small>{event.allDay ? 'All day' : eventDate(event).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small></time><strong title={event.title}>{event.title}</strong></li>)}</ul>
                {!week.some((event) => new Date(event.end) > now) && <p className="widget-empty">No upcoming events in your loaded week.</p>}
              </>}
              <div className="briefing-actions"><button type="button" onClick={() => { runBriefing('morning'); setView('assistant') }}>Daily briefing</button><button type="button" onClick={() => { runBriefing('evening'); setView('assistant') }}>Evening debrief</button></div>
            </section>
            <section className="panel overview-tasks" aria-label="Task priorities">
              <header className="widget-heading"><div><p className="eyebrow">{pendingCount} OPEN · {completedCount} COMPLETE</p><h2>Your priorities</h2></div><button type="button" onClick={() => setView('tasks')}>All tasks</button></header>
              {storageError && <button type="button" className="widget-link widget-warning" role="status" title={storageError} onClick={() => setView('tasks')}>Task memory needs attention — details</button>}
              <ul className="overview-list">{tasks.filter((task) => !task.completed).slice(0, storageError ? 2 : 3).map((task) => <li key={task.id}><button className="overview-check" type="button" onClick={() => toggleTask(task.id)} aria-label={`Complete ${task.title}`}>✓</button><strong title={task.title}>{task.title}</strong></li>)}</ul>
              {!pendingCount && <p className="widget-empty">Nothing pending. Add what matters today.</p>}
              <button type="button" className="widget-link" onClick={() => { setView('tasks'); window.setTimeout(() => taskInput.current?.focus(), 0) }}>+ Add a priority</button>
            </section>
            <TravelWidget memory={memory} onManage={() => setView('places')} />
          </>}
          <div hidden={view !== 'music' && view !== 'overview'} className={`desktop-pane music-pane${view === 'overview' ? ' overview-music' : ''}`}>
            <DesktopPlayer api={(route, body) => bridge(route, body)} connected={spotify.connected && Boolean(cliToken)} web={spotifyWeb} visible={view === 'music' || view === 'overview'} compact={view === 'overview'} onExpand={() => setView(spotify.connected ? 'music' : 'connections')} onSetup={() => { setConnectionView(spotify.connected ? 'music' : 'services'); setView('connections') }} />
          </div>
          <div hidden={view !== 'places'} className="desktop-pane"><Places memory={memory} /></div>
          <section hidden={view !== 'assistant'} className="panel desktop-pane assistant-pane" aria-label="Ask Aarvis">
            <h2>Ask Aarvis</h2>
            <form onSubmit={(event) => { event.preventDefault(); if (assistantDraft.trim()) { setMapsUrl(''); void handleVoiceCommand(assistantDraft); setAssistantDraft('') } }}>
              <input aria-label="Message Aarvis" value={assistantDraft} onChange={(event) => setAssistantDraft(event.target.value)} maxLength={800} placeholder="Remember my work is at… or directions home" />
              <button type="submit" disabled={!assistantDraft.trim()}>Ask</button>
            </form>
            {!proposal && <PagedText key={lastResponse} text={lastResponse || 'Ask a question, explicitly save a place, or ask for directions. Example: remember my work is at [address].'} />}
            {proposal && <div className="proposal-card" role="alertdialog" aria-label="Confirm Google action">
              <PagedText text={proposal.summary} size={180} />
              <button type="button" onClick={() => void confirmProposal()}>Confirm</button>
              <button type="button" onClick={cancelProposal}>Cancel</button>
            </div>}
            {mapsUrl && <a className="maps-route" href={mapsUrl} target="_blank" rel="noopener noreferrer">Open Google Maps for current driving ETA</a>}
            <button type="button" onClick={voiceState === 'listening' ? stopVoice : startVoice}>{voiceState === 'listening' ? 'Stop listening' : 'Tap to talk'}</button>
            <button type="button" onClick={speechStatus !== 'ready' || voiceState === 'speaking' ? stopSpeech : () => void speak('I am Aarvis, your personal assistant. How may I help you?')}>{speechStatus !== 'ready' || voiceState === 'speaking' ? 'Stop voice' : 'Hear voice'}</button>
          </section>

          <section hidden={view !== 'calendar'} className="panel week-panel desktop-pane" id="week" aria-label="This week">
            <div className="panel-header">
              <div>
                <p className="eyebrow">GOOGLE CALENDAR</p>
                <h2>This week</h2>
              </div>
              <span className="panel-date">{!google.connected ? 'NOT CONNECTED' : weekError ? 'UNAVAILABLE' : week ? `${week.length} EVENT${week.length === 1 ? '' : 'S'}` : 'LOADING'}</span>
            </div>
            {!google.connected && <p className="panel-description">Connect Google once in Settings to see your week here.</p>}
            {weekError && <p className="storage-message">{weekError}</p>}
            <Pagination page={calendarDay} pages={7} setPage={(day) => { setCalendarDay(day); calendarPages.setPage(0) }} label="Calendar days" />
            {google.connected && week && (
              <div className="week-grid">
                {[calendarDay].map((index) => {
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
                      {calendarPages.items.map((event) => (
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
            <Pagination {...calendarPages} label="Calendar events pages" />
          </section>

          <div className="content-grid">
            <section hidden={view !== 'tasks'} className="panel task-panel desktop-pane" id="tasks">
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
                <button type="submit" disabled={!taskTitle.trim() || !storageReady}>Add</button>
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
                  {taskPages.items.map((task) => (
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
              <Pagination {...taskPages} label="Task pages" />
              {tasks.length > 0 && (
                <div className="task-footer">{completedCount} of {tasks.length} complete</div>
              )}
            </section>

            <section hidden={view !== 'connections'} className="panel integrations-panel desktop-pane" id="connections">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">CONNECTED ONCE · REMEMBERED</p>
                  <h2>Settings</h2>
                </div>
                <span className="connection-count">{(google.connected ? 2 : 0) + (spotify.connected ? 1 : 0) + (aiReady ? 1 : 0)} / 4</span>
              </div>
              <div className="view-tabs" role="group" aria-label="Settings sections">
                {['services', 'music', 'maps', 'local', 'ai'].map((id) => <button key={id} type="button" aria-pressed={connectionView === id} onClick={() => setConnectionView(id)}>{id === 'services' ? 'Accounts' : id === 'music' ? 'Music player' : id === 'local' ? 'Permissions' : id === 'maps' ? 'Google Maps' : 'AI setup'}</button>)}
              </div>
              <div hidden={connectionView !== 'music'}>{spotify.connected ? <WebPlaybackSetup web={spotifyWeb} compact /> : <p className="panel-description">Connect Spotify under Accounts first.</p>}</div>
              <div hidden={connectionView !== 'maps'}><GoogleMapsSetup token={cliToken} onSaved={local.refresh} /></div>
              <div hidden={connectionView !== 'local'}><LocalSetup local={local} token={cliToken} compact /></div>
              <div hidden={connectionView !== 'services'}>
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
                <div className="integration-copy"><strong>AI brain</strong><span>{aiLabel} · add a free Gemini key in Command center → Agent settings</span></div>
                <span className="connect-label">{aiReady ? 'CONNECTED' : 'NOT READY'}</span>
              </div>
              <div className="integration-row">
                <div className="integration-icon spotify-icon">♫</div>
                <div className="integration-copy"><strong>Spotify</strong><span>Plays only when you ask · never routine-triggered</span></div>
                {spotify.connected ? <span className="connect-label">CONNECTED</span> : <button className="connect-button" type="button" disabled={!spotify.configured} onClick={() => void connectSpotify()}>{spotify.configured ? 'CONNECT' : 'NEEDS .ENV'}</button>}
              </div>
              </div>
              <div hidden={connectionView !== 'ai'} className="cli-setup">
                <h3>Local AI &amp; coding assistant</h3>
                <PagedText text='Install Ollama and run: ollama pull qwen3:4b-instruct-2507-q4_K_M. Use npm start or the Aarvis shortcut: the launcher builds only when needed and reuses a running app at localhost:5173. The bridge reconnects automatically. Coding uses Copilot CLI in a separate worktree; approve requests in its terminal. Never share your token.' />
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
                {codeTaskStatus && <div className="cli-task-status" role="status"><PagedText key={codeTaskStatus} text={codeTaskStatus} size={180} /></div>}
              </div>
            </section>
          </div>

          <footer className="footer">
            <span><span className="footer-mark">A</span> AARVIS PERSONAL ASSISTANT</span>
            <button type="button" onClick={() => setView('assistant')}>{notice ? 'Read latest response' : 'Ask Aarvis'}</button>
          </footer>
        </div>
      </section>
      {sleepMode && (
        <SleepScreen now={now} brightness={sleepBrightness} onBrightness={changeSleepBrightness} onWake={() => void wakeUp()} />
      )}
    </main>
  )
}

export default App
