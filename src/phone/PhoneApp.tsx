import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { describeTasks, parseLocalCommand } from './commands'
import Player from './Player'
import Reactor, { type ReactorState } from './Reactor'
import { createVoice } from './voice'
import { enableNotifications, LocalSetup, useLocalContext } from '../localContext'
import { useSpotifyWebPlayback, WebPlaybackSetup } from '../spotifyWebPlayback'
import { Places, usePlaces } from '../Places'
import WeatherForecast from '../WeatherForecast'
import GoogleMapsSetup from '../GoogleMapsSetup'
import { useSharedTasks } from '../sharedTasks'
import PhoneHome from './Home'

declare const __AARVIS_TOKEN__: string

type Tab = 'home' | 'chat' | 'tasks' | 'music' | 'plan' | 'settings'
type Link = 'checking' | 'online' | 'ai-off' | 'offline' | 'auth'
type Message = { id: string; role: 'user' | 'aarvis'; text: string; pending?: boolean; mapsUrl?: string; actions?: PhoneAction[] }
type PhoneAction = { id: number; kind: string; summary: string; payload: Record<string, unknown>; state?: 'sending' | 'sent' | 'cancelled' | 'failed' }
type WeekEvent = { id: string; title: string; start: string; end: string; allDay: boolean }
type AssistantResult = { reply?: string; addTasks?: string[]; completeTasks?: number[]; removeTasks?: number[]; mapsUrl?: string; placesChanged?: boolean; pending?: PhoneAction[] }

type RecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}
type RecognitionWindow = Window & {
  SpeechRecognition?: new () => RecognitionLike
  webkitSpeechRecognition?: new () => RecognitionLike
}

const TOKEN_KEY = 'aarvis.phone-token.v1'
const SPEAK_KEY = 'aarvis.phone-speak.v1'

class ApiError extends Error {
  constructor(message: string, readonly kind: 'offline' | 'auth' | 'server', readonly status?: number) {
    super(message)
  }
}

const isStandaloneIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) &&
  Boolean((navigator as Navigator & { standalone?: boolean }).standalone)

const newId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`)

function loadToken() {
  if (__AARVIS_TOKEN__) return __AARVIS_TOKEN__
  try { return localStorage.getItem(TOKEN_KEY) ?? '' } catch { return '' }
}

const timeOf = (event: WeekEvent) =>
  event.allDay ? 'All day' : new Date(event.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const dayOf = (event: WeekEvent) => new Date(event.allDay ? `${event.start}T00:00:00` : event.start)

function greeting(now: Date) {
  const hour = now.getHours()
  return hour < 5 ? 'Late night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

export default function PhoneApp() {
  const [tab, setTab] = useState<Tab>('home')
  const [messages, setMessages] = useState<Message[]>(() => [{
    id: 'welcome',
    role: 'aarvis',
    text: 'Hi Aaron. Ask me anything, or tell me what to add to your tasks.',
  }])
  const [draft, setDraft] = useState('')
  const [taskDraft, setTaskDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [link, setLink] = useState<Link>('checking')
  const [token, setToken] = useState(loadToken)
  const { tasks, setTasks, error: taskSyncError, ready: tasksReady } = useSharedTasks(token)
  const environment = useLocalContext(token)
  const memory = usePlaces(token, environment.location)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const voice = useMemo(() => createVoice(() => tokenRef.current), [])
  const [call, setCall] = useState<{ kind: string; text: string } | null>(null)
  const [callActive, setCallActive] = useState(false)
  const callActiveRef = useRef(false)
  callActiveRef.current = callActive
  const emptyListens = useRef(0)
  const [alerts, setAlerts] = useState<{ subscribed: number; morning: string; evening: string; enabled: boolean } | null>(null)
  const [alertNote, setAlertNote] = useState('')
  const [deviceOn, setDeviceOn] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [speakOn, setSpeakOn] = useState(() => {
    try { return localStorage.getItem(SPEAK_KEY) !== '0' } catch { return true }
  })
  const [googleOn, setGoogleOn] = useState(() => localStorage.getItem('aarvis.google-on') === '1')
  const [spotifyOn, setSpotifyOn] = useState(() => localStorage.getItem('aarvis.spotify-on') === '1')
  const spotifyWeb = useSpotifyWebPlayback(token, spotifyOn, 'phone')
  const [week, setWeek] = useState<WeekEvent[] | null>(null)
  const [weekError, setWeekError] = useState('')
  const [keyboard, setKeyboard] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const endRef = useRef<HTMLDivElement>(null)
  const recognitionRef = useRef<RecognitionLike | null>(null)
  const heardRef = useRef('')
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks

  const recognitionCtor = useMemo(() => {
    const speechWindow = window as RecognitionWindow
    return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
  }, [])
  // iOS home-screen apps still allow tap-to-talk (they just re-ask for the mic each time), so only the
  // hands-free auto-listen loop is held back there to avoid a permission prompt after every reply.
  const canDictate = Boolean(recognitionCtor)
  const canAutoListen = canDictate && !isStandaloneIOS

  const api = useCallback(async <T,>(route: string, body?: unknown, timeoutMs = 60_000): Promise<T> => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const result = (await response.json().catch(() => ({}))) as T & { error?: string }
      if (response.status === 401) throw new ApiError('Aarvis needs its key again.', 'auth')
      if (!response.ok) throw new ApiError(result.error ?? `Aarvis returned an error (${response.status}).`, 'server', response.status)
      return result
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw new ApiError(
        controller.signal.aborted ? 'Aarvis took too long to answer.' : 'I can’t reach your PC right now.',
        'offline',
      )
    } finally {
      window.clearTimeout(timer)
    }
  }, [token])

  // Precise position for leave-home detection and live routes. Only sent while Aarvis is open on the phone,
  // and only when you've moved ~100 m or every 3 minutes.
  const locationGranted = Boolean(environment.location)
  useEffect(() => {
    if (!locationGranted || !token || !navigator.geolocation) return
    let last: { latitude: number; longitude: number; at: number } | null = null
    const watch = navigator.geolocation.watchPosition((position) => {
      const point = { latitude: Number(position.coords.latitude.toFixed(5)), longitude: Number(position.coords.longitude.toFixed(5)) }
      const moved = last ? Math.hypot((point.latitude - last.latitude) * 111_000, (point.longitude - last.longitude) * 80_000) : Infinity
      if (last && moved < 100 && Date.now() - last.at < 180_000) return
      last = { ...point, at: Date.now() }
      void api('/api/location', { ...point, accuracy: Math.round(position.coords.accuracy), source: 'phone' }).catch(() => undefined)
    }, () => undefined, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 })
    return () => navigator.geolocation.clearWatch(watch)
  }, [api, locationGranted, token])

  const checkLink = useCallback(async () => {
    try {
      const health = await api<{ ai?: { ready?: boolean } }>('/api/health', undefined, 6000)
      setLink(health.ai?.ready ? 'online' : 'ai-off')
      return true
    } catch (error) {
      setLink(error instanceof ApiError && error.kind === 'auth' ? 'auth' : 'offline')
      return false
    }
  }, [api])

  useEffect(() => {
    void checkLink()
    const timer = window.setInterval(() => void checkLink(), 20_000)
    const onVisible = () => { if (document.visibilityState === 'visible') void checkLink() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [checkLink])

  useEffect(() => {
    if (link !== 'online' && link !== 'ai-off') return
    api<{ connected: boolean }>('/api/google/status', undefined, 6000).then(
      (status) => { setGoogleOn(status.connected); localStorage.setItem('aarvis.google-on', status.connected ? '1' : '0') },
      () => undefined,
    )
    api<{ connected: boolean }>('/api/spotify/status', undefined, 6000).then(
      (status) => { setSpotifyOn(status.connected); localStorage.setItem('aarvis.spotify-on', status.connected ? '1' : '0') },
      () => undefined,
    )
  }, [link === 'online' || link === 'ai-off', api])

  const agendaVisible = tab === 'home' || tab === 'plan'
  useEffect(() => {
    if (!googleOn || !agendaVisible) return
    let cancelled = false
    api<{ events: WeekEvent[] }>('/api/google/week', undefined, 15_000).then(
      (result) => { if (!cancelled) { setWeek(result.events); setWeekError('') } },
      (error: unknown) => { if (!cancelled) setWeekError(error instanceof Error ? error.message : 'Could not load your calendar.') },
    )
    return () => { cancelled = true }
  }, [googleOn, agendaVisible, api])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    // iOS does not shrink the layout for the keyboard, so track the visible area ourselves.
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      document.documentElement.style.setProperty('--ph-vh', `${viewport.height}px`)
      setKeyboard(window.innerHeight - viewport.height > 150)
      if (viewport.offsetTop) window.scrollTo(0, 0)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [messages, tab])

  // iOS only allows audio after a tap, so every tap that can lead to speech unlocks it first.
  function unlockSpeech() {
    voice.unlock()
  }

  function speak(text: string): Promise<void> {
    if (!speakOn && !callActiveRef.current) return Promise.resolve()
    return voice.speak(text, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
    })
  }

  function stopSpeaking() {
    voice.stop()
    setSpeaking(false)
  }

  function toggleSpeak() {
    const next = !speakOn
    setSpeakOn(next)
    if (!next) stopSpeaking()
    try { localStorage.setItem(SPEAK_KEY, next ? '1' : '0') } catch { /* ignore */ }
  }

  function addTask(title: string) {
    setTasks((current) => [{ id: newId(), title, completed: false, createdAt: new Date().toISOString() }, ...current])
  }

  function reply(text: string, pendingId?: string, mapsUrl?: string) {
    setMessages((current) => pendingId
      ? current.map((message) => message.id === pendingId ? { ...message, text, mapsUrl, pending: false } : message)
      : [...current, { id: newId(), role: 'aarvis', text, mapsUrl }])
    return speak(text)
  }

  async function decideAction(messageId: string, action: PhoneAction, confirm: boolean) {
    const mark = (state: PhoneAction['state']) => setMessages((current) => current.map((message) => message.id === messageId
      ? { ...message, actions: message.actions?.map((item) => item.id === action.id ? { ...item, state } : item) }
      : message))
    mark(confirm ? 'sending' : 'cancelled')
    try {
      await api(confirm ? '/api/actions/confirm' : '/api/actions/cancel', { id: action.id })
      mark(confirm ? 'sent' : 'cancelled')
    } catch (error) {
      mark('failed')
      void reply(error instanceof Error ? error.message : 'That did not send.')
    }
  }

  async function send(raw: string) {
    const text = raw.trim()
    if (!text || busy) return
    unlockSpeech()
    stopSpeaking()
    setDraft('')
    setTab('chat')
    setMessages((current) => [...current, { id: newId(), role: 'user', text }])
    setBusy(true)
    try {
      const placeResult = await memory.command(text)
      if (placeResult) {
        void reply(placeResult.answer, undefined, placeResult.mapsUrl)
        return
      }
    } catch (error) {
      void reply(error instanceof Error ? error.message : 'Saved places request failed.')
      return
    } finally { setBusy(false) }

    const local = parseLocalCommand(text, tasksRef.current, spotifyOn)
    if (local && (local.type === 'music' || local.type === 'play')) {
      const pendingId = newId()
      setMessages((current) => [...current, { id: pendingId, role: 'aarvis', text: '', pending: true }])
      setBusy(true)
      try {
        if (local.type === 'music') {
          const result = await api<{ message: string }>('/api/spotify/control', { action: local.action, where: 'phone', deviceId: spotifyWeb.activate() })
          reply(result.message, pendingId)
        } else {
          // Same artist matching as the PC app, but aimed at the iPhone.
          const kind = /\bplaylist\b/i.test(local.query) ? 'playlist' : /\balbum\b/i.test(local.query) ? 'album' : 'track'
          const result = await api<{ message: string }>('/api/spotify/play', {
            query: local.query.replace(/\b(playlist|album)\b/gi, '').trim() || local.query,
            kind,
            where: 'phone',
            deviceId: spotifyWeb.activate(),
          })
          reply(result.message, pendingId)
        }
      } catch (error) {
        reply(error instanceof Error ? error.message : 'Spotify request failed.', pendingId)
      } finally {
        setBusy(false)
      }
      return
    }
    if (local) {
      if (local.type === 'remind') {
        try {
          await api('/api/push/remind', { minutes: local.minutes, text: local.text })
          void reply(deviceOn
            ? `Understood. I’ll call you ${local.label}: ${local.text}.`
            : `Noted ${local.label}, but alerts aren’t on for this phone yet. Turn them on in the Today tab so I can reach you.`)
        } catch (error) {
          void reply(error instanceof Error ? error.message : 'I couldn’t set that reminder.')
        }
        return
      }
      if (local.type === 'add') {
        addTask(local.title)
        reply(`Added “${local.title}” to your tasks.`)
      } else if (local.type === 'complete') {
        setTasks((current) => current.map((task) => task.id === local.id ? { ...task, completed: true } : task))
        reply(`Marked “${local.title}” as done.`)
      } else {
        reply(describeTasks(tasksRef.current))
      }
      return
    }

    const pendingId = newId()
    setMessages((current) => [...current, { id: pendingId, role: 'aarvis', text: '', pending: true }])
    setBusy(true)
    const open = tasksRef.current.filter((task) => !task.completed)
    try {
      const result = await api<AssistantResult>('/api/phone/assistant', { prompt: text, tasks: open.map((task) => task.title), location: environment.location })
      const added = (result.addTasks ?? []).filter((title) => typeof title === 'string' && title.trim())
      const done = new Set((result.completeTasks ?? []).map((n) => open[n - 1]?.id).filter(Boolean))
      const removed = new Set((result.removeTasks ?? []).map((n) => open[n - 1]?.id).filter(Boolean))
      if (added.length || done.size || removed.size) {
        setTasks((current) => [
          ...added.map((title) => ({ id: newId(), title, completed: false, createdAt: new Date().toISOString() })),
          ...current
            .filter((task) => !removed.has(task.id))
            .map((task) => done.has(task.id) ? { ...task, completed: true } : task),
        ])
      }
      reply(result.reply?.trim() || (added.length ? `Added ${added.join(', ')}.` : 'Done.'), pendingId, result.mapsUrl)
      if (result.pending?.length) setMessages((current) => current.map((message) => message.id === pendingId ? { ...message, actions: result.pending } : message))
      if (result.placesChanged) void memory.refresh()
      setLink((current) => (current === 'checking' || current === 'offline' || current === 'ai-off' ? 'online' : current))
    } catch (error) {
      const detail = error instanceof ApiError ? error.message : 'Something went wrong.'
      if (error instanceof ApiError && error.kind === 'auth') setLink('auth')
      else if (error instanceof ApiError && error.kind === 'offline') setLink('offline')
      reply(error instanceof ApiError && error.kind === 'offline'
        ? `${detail} Your tasks still work here, and I’ll answer again once it’s back.`
        : detail, pendingId)
    } finally {
      setBusy(false)
    }
  }

  function toggleDictation() {
    unlockSpeech()
    if (listening) {
      recognitionRef.current?.stop()
      return
    }
    if (!recognitionCtor) return
    stopSpeaking()
    const recognition = new recognitionCtor()
    recognition.lang = navigator.language || 'en-US'
    recognition.continuous = false
    recognition.interimResults = true
    heardRef.current = ''
    recognition.onresult = (event) => {
      let heard = ''
      for (let i = 0; i < event.results.length; i += 1) heard += `${event.results[i]?.[0]?.transcript ?? ''} `
      heardRef.current = heard.trim()
      setDraft(heardRef.current)
    }
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        emptyListens.current = 99
        void reply('Microphone access is blocked for this page. Allow it in your phone’s settings, or use the keyboard’s microphone key to dictate instead.')
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        // Surfaced so a failed mic never looks like Aarvis simply ignoring you.
        emptyListens.current = 99
        void reply(`Voice input stopped (${event.error}). Tap the core to try again, or type instead.`)
      }
    }
    recognition.onend = () => {
      recognitionRef.current = null
      setListening(false)
      if (heardRef.current) {
        emptyListens.current = 0
        void send(heardRef.current)
      } else if (callActiveRef.current) {
        // On a call, two silent listens in a row hang up so the mic is never left open.
        emptyListens.current += 1
        if (emptyListens.current >= 2) setCallActive(false)
      }
    }
    recognitionRef.current = recognition
    try {
      recognition.start()
      setListening(true)
    } catch {
      recognitionRef.current = null
    }
  }

  function submitDraft(event: FormEvent) {
    event.preventDefault()
    void send(draft)
  }

  function submitTask(event: FormEvent) {
    event.preventDefault()
    const title = taskDraft.trim()
    if (!title) return
    addTask(title.slice(0, 120))
    setTaskDraft('')
  }

  function saveToken(event: FormEvent) {
    event.preventDefault()
    const value = tokenDraft.trim()
    if (!value) return
    try { localStorage.setItem(TOKEN_KEY, value) } catch { /* ignore */ }
    setToken(value)
    setTokenDraft('')
    setLink('checking')
  }

  async function buildBriefing(kind: string, text: string) {
    if (kind === 'reminder') return `Reminder, Master: ${text}. Shall I do anything about it?`
    if (kind === 'test') return 'This is a test call, Master. Everything is working. How can I help?'
    const evening = kind === 'evening'
    const openTasks = tasksRef.current.filter((task) => !task.completed)
    const taskLine = openTasks.length
      ? `You have ${openTasks.length} open task${openTasks.length === 1 ? '' : 's'}: ${openTasks.slice(0, 4).map((task) => task.title).join(', ')}${openTasks.length > 4 ? ', and more' : ''}.`
      : 'Your task list is clear.'
    let calendarLine = ''
    try {
      const result = await api<{ events: WeekEvent[] }>('/api/google/week', undefined, 8000)
      const day = new Date()
      if (evening) day.setDate(day.getDate() + 1)
      const events = result.events.filter((event) => dayOf(event).toDateString() === day.toDateString())
      calendarLine = events.length
        ? `${evening ? 'Tomorrow' : 'Today'} you have ${events.map((event) => (event.allDay ? `${event.title} all day` : `${event.title} at ${timeOf(event)}`)).join(', ')}.`
        : evening ? 'Nothing is scheduled tomorrow.' : 'Your calendar is clear today.'
    } catch { /* Google not connected or PC unreachable: skip the calendar */ }
    return `${evening ? 'Evening debrief, Master.' : `${greeting(new Date())}, Master.`} ${taskLine} ${calendarLine} How can I help?`.replace(/\s+/g, ' ')
  }

  function receiveCall(kind: string, text: string) {
    if (callActiveRef.current) return
    setTab('chat')
    setCall({ kind: kind || 'call', text })
  }

  // Answering is a tap, which is what lets iOS play the spoken briefing.
  function answerCall() {
    const current = call
    if (!current) return
    unlockSpeech()
    callActiveRef.current = true
    emptyListens.current = 0
    setCall(null)
    setCallActive(true)
    void buildBriefing(current.kind, current.text).then((line) => reply(line))
  }

  function startCall() {
    unlockSpeech()
    callActiveRef.current = true
    emptyListens.current = 0
    setCallActive(true)
    void reply('Yes, Master?')
  }

  function endCall() {
    callActiveRef.current = false
    setCallActive(false)
    recognitionRef.current?.stop()
    stopSpeaking()
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const kind = params.get('call')
    if (kind) {
      window.history.replaceState(null, '', window.location.pathname)
      receiveCall(kind, params.get('text') ?? '')
    }
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'call') receiveCall(String(event.data.kind ?? 'call'), String(event.data.text ?? ''))
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage)
  }, [])

  // Hands-free: during a call, listen again whenever Aarvis finishes speaking.
  useEffect(() => {
    if (!callActive || !canAutoListen || speaking || listening || busy || call) return
    const timer = window.setTimeout(() => { if (callActiveRef.current) toggleDictation() }, 450)
    return () => window.clearTimeout(timer)
  }, [callActive, speaking, listening, busy, call])

  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined'

  useEffect(() => {
    if (!pushSupported) return
    navigator.serviceWorker.getRegistration().then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => setDeviceOn(Boolean(subscription)), () => undefined)
  }, [pushSupported])

  const loadAlerts = useCallback(async () => {
    try {
      const info = await api<{ subscribed: number; settings: { enabled: boolean; morning: string; evening: string } }>('/api/push/info', undefined, 6000)
      setAlerts({ subscribed: info.subscribed, ...info.settings })
    } catch { /* shown as unavailable */ }
  }, [api])

  useEffect(() => {
    if (link === 'online' || link === 'ai-off') void loadAlerts()
  }, [link === 'online' || link === 'ai-off', loadAlerts])

  async function enableAlerts() {
    setAlertNote('')
    if (!pushSupported) {
      setAlertNote(isStandaloneIOS || !/iPhone|iPad|iPod/.test(navigator.userAgent)
        ? 'This browser does not support notifications.'
        : 'On iPhone, tap Share, then Add to Home Screen, open Aarvis from the home screen, and enable alerts there.')
      return
    }
    try {
      await enableNotifications(token)
      setDeviceOn(true)
      setAlertNote('Alerts are on. Aarvis will call you at your check-in times.')
      void loadAlerts()
    } catch (error) {
      setAlertNote(error instanceof Error ? error.message : 'Could not turn on alerts.')
    }
  }

  async function disableAlerts() {
    try {
      const registration = await navigator.serviceWorker.getRegistration()
      const subscription = await registration?.pushManager.getSubscription()
      if (subscription) {
        await api('/api/push/unsubscribe', { endpoint: subscription.endpoint })
        await subscription.unsubscribe()
      }
      setDeviceOn(false)
      setAlertNote('Alerts are off for this phone.')
      void loadAlerts()
    } catch (error) {
      setAlertNote(error instanceof Error ? error.message : 'Could not turn off alerts.')
    }
  }

  async function saveAlertSettings(next: Partial<{ enabled: boolean; morning: string; evening: string }>) {
    try {
      await api('/api/push/settings', next)
      void loadAlerts()
    } catch (error) {
      setAlertNote(error instanceof Error ? error.message : 'Could not save that.')
    }
  }

  async function testCall() {
    try {
      const result = await api<{ delivered: number }>('/api/push/test', {})
      setAlertNote(result.delivered ? 'Test call sent. It should ring in a few seconds.' : 'No phone is subscribed yet. Turn on alerts first.')
    } catch (error) {
      setAlertNote(error instanceof Error ? error.message : 'Could not send the test call.')
    }
  }

  const open = tasks.filter((task) => !task.completed)
  const finished = tasks.filter((task) => task.completed)
  const upcoming = useMemo(() => {
    const groups = new Map<string, { label: string; events: WeekEvent[] }>()
    for (const event of week ?? []) {
      const day = dayOf(event)
      const key = day.toDateString()
      const label = day.toDateString() === now.toDateString()
        ? 'Today'
        : day.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
      groups.set(key, { label, events: [...(groups.get(key)?.events ?? []), event] })
    }
    return [...groups.values()]
  }, [week, now])

  const reactorState: ReactorState = listening ? 'listening' : busy ? 'thinking' : speaking ? 'speaking' : 'idle'
  const headline = {
    idle: link === 'offline' ? 'Standing by, Master.' : 'At your command.',
    listening: 'I’m listening.',
    thinking: 'On it, Master.',
    speaking: 'At your service.',
  }[reactorState]
  const sectionLabel = { home: 'COMMAND CENTER', chat: 'ASSISTANT', tasks: 'TASK MATRIX', music: 'AUDIO SYSTEMS', plan: 'WEEK & PLACES', settings: 'SETUP' }[tab]

  const status = {
    checking: { text: 'LINKING', tone: 'wait' },
    online: { text: 'ONLINE', tone: 'ok' },
    'ai-off': { text: 'AI WARMING', tone: 'wait' },
    offline: { text: 'PC OFFLINE', tone: 'bad' },
    auth: { text: 'KEY NEEDED', tone: 'bad' },
  }[link]

  return (
    <div className={`ph-app${keyboard ? ' ph-kb' : ''}`}>
      <div className="ph-scan" aria-hidden="true" />
      <header className="ph-header">
        <button type="button" className={`ph-status ph-${status.tone}`} onClick={() => { setLink('checking'); void checkLink() }} aria-label={`Connection: ${status.text}. Tap to retry.`}>
          <i />{status.text}
        </button>
        <div className="ph-title">
          <span className="ph-wordmark">A A R V I S</span>
          <span className="ph-sub">{sectionLabel} · {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toUpperCase()}</span>
        </div>
        <div className="ph-header-actions">
          {tab === 'chat' ? (
            <>
              <button type="button" className={`ph-icon-btn${callActive ? ' is-live' : ''}`} onClick={callActive ? endCall : startCall} aria-pressed={callActive} aria-label={callActive ? 'End call' : 'Start a voice call'}>
                {callActive ? 'END' : 'CALL'}
              </button>
              <button type="button" className={`ph-icon-btn${speakOn ? ' is-on' : ''}`} onClick={toggleSpeak} aria-pressed={speakOn} aria-label="Speak replies aloud">
                {speakOn ? '◖)))' : '◖ ×'}
              </button>
            </>
          ) : tab === 'settings' ? (
            <button type="button" className="ph-icon-btn" onClick={() => setTab('home')} aria-label="Close setup">DONE</button>
          ) : (
            <button type="button" className="ph-icon-btn" onClick={() => setTab('settings')} aria-label="Setup and permissions">⚙</button>
          )}
        </div>
      </header>

      {callActive && (
        <div className="ph-callbar" role="status">
          <i /> LIVE CALL · {canAutoListen ? 'LISTENING HANDS-FREE' : canDictate ? 'TAP THE CORE TO REPLY' : 'TYPE YOUR REPLIES'}
        </div>
      )}

      {tab === 'chat' && (
        <section className={`ph-hero${messages.length > 3 || keyboard ? ' is-compact' : ''}`} aria-label="Aarvis voice interface">
          <span className="ph-corner ph-tl" /><span className="ph-corner ph-tr" /><span className="ph-corner ph-bl" /><span className="ph-corner ph-br" />
          <button
            type="button"
            className="ph-core"
            onClick={speaking ? stopSpeaking : canDictate ? toggleDictation : undefined}
            aria-label={speaking ? 'Stop speaking' : canDictate ? (listening ? 'Stop listening' : 'Talk to Aarvis') : 'Aarvis'}
          >
            <Reactor state={reactorState} />
          </button>
          <div className="ph-hero-copy">
            <h1>{headline}</h1>
            <p>{greeting(now).toUpperCase()}, AARON · {reactorState === 'idle' ? (canDictate ? 'TAP THE CORE TO TALK' : 'TYPE BELOW') : reactorState === 'thinking' ? 'ANALYSING' : reactorState === 'listening' ? 'RECEIVING' : 'TRANSMITTING'}</p>
          </div>
        </section>
      )}

      <main className="ph-main">
        {taskSyncError && <p className="ph-empty" role="status">{taskSyncError}</p>}
        {(link === 'auth' || !token) && (
          <form className="ph-card ph-key" onSubmit={saveToken}>
            <strong>Aarvis needs its key</strong>
            <p>Paste the session key from your PC (<code>.aarvis/session-token</code>). You only do this once.</p>
            <div>
              <input value={tokenDraft} onChange={(event) => setTokenDraft(event.target.value)} placeholder="Session key" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              <button type="submit" disabled={!tokenDraft.trim()}>Save</button>
            </div>
          </form>
        )}
        {link === 'offline' && token && (
          <div className="ph-card ph-note" role="status">
            Your PC isn’t reachable, so AI replies are paused. Check that Tailscale is on. Tasks keep working.
          </div>
        )}

        {tab === 'chat' && (
          <div className="ph-chat" aria-live="polite">
            {messages.map((message) => (
              <div key={message.id} className={`ph-bubble ph-${message.role}`}>
                <span className="ph-who">{message.role === 'user' ? 'YOU' : 'AARVIS'}</span>
                {message.pending ? <span className="ph-typing"><i /><i /><i /></span> : message.text}
                {message.mapsUrl && <a className="maps-route" href={message.mapsUrl} target="_blank" rel="noopener noreferrer">Open Google Maps for current driving ETA</a>}
                {message.actions?.map((action) => (
                  <div key={action.id} className="ph-action">
                    <strong>{action.kind === 'email' ? `Email to ${String(action.payload.to ?? '')}` : `Instagram reply to ${String(action.payload.name ?? 'DM')}`}</strong>
                    {action.kind === 'email' && <em>{String(action.payload.subject ?? '')}</em>}
                    <p>{String(action.payload.body ?? action.payload.text ?? '')}</p>
                    {action.state === 'sent' ? <span className="ph-action-done">Sent ✓</span>
                      : action.state === 'cancelled' ? <span className="ph-action-done">Cancelled</span>
                        : (
                          <span className="ph-action-buttons">
                            <button type="button" disabled={action.state === 'sending'} onClick={() => void decideAction(message.id, action, true)}>{action.state === 'sending' ? 'Sending…' : 'Send'}</button>
                            <button type="button" disabled={action.state === 'sending'} onClick={() => void decideAction(message.id, action, false)}>Cancel</button>
                          </span>
                        )}
                  </div>
                ))}
              </div>
            ))}
            {messages.length < 3 && (
              <div className="ph-chips">
                {['What’s on my plate?', 'Add buy groceries to my tasks', 'Give me a motivating quote'].map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => void send(suggestion)}>{suggestion}</button>
                ))}
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}

        {tab === 'tasks' && (
          <div className="ph-tasks">
            <div className="ph-matrix">
              <div><strong>{String(open.length).padStart(2, '0')}</strong><span>OPEN</span></div>
              <div><strong className="ph-amber">{String(finished.length).padStart(2, '0')}</strong><span>DONE</span></div>
              <div className="ph-gauge"><i style={{ width: `${tasks.length ? Math.round((finished.length / tasks.length) * 100) : 0}%` }} /></div>
            </div>
            <form className="ph-task-add" onSubmit={submitTask}>
              <input value={taskDraft} onChange={(event) => setTaskDraft(event.target.value)} placeholder="New task" maxLength={120} enterKeyHint="done" />
              <button type="submit" disabled={!taskDraft.trim() || !tasksReady} aria-label="Add task">+</button>
            </form>
            {tasks.length === 0 && <p className="ph-empty">Nothing here yet. Add a task above, or ask Aarvis in chat.</p>}
            {open.length > 0 && (
              <ul className="ph-list">
                {open.map((task) => (
                  <li key={task.id}>
                    <button type="button" className="ph-check" aria-label={`Complete ${task.title}`} onClick={() => setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: true } : item))} />
                    <span>{task.title}</span>
                    <button type="button" className="ph-remove" aria-label={`Delete ${task.title}`} onClick={() => setTasks((current) => current.filter((item) => item.id !== task.id))}>×</button>
                  </li>
                ))}
              </ul>
            )}
            {finished.length > 0 && (
              <>
                <div className="ph-section">
                  <span>Completed · {finished.length}</span>
                  <button type="button" onClick={() => setTasks((current) => current.filter((task) => !task.completed))}>Clear</button>
                </div>
                <ul className="ph-list ph-done">
                  {finished.map((task) => (
                    <li key={task.id}>
                      <button type="button" className="ph-check is-checked" aria-label={`Mark ${task.title} not done`} onClick={() => setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: false } : item))}>✓</button>
                      <span>{task.title}</span>
                      <button type="button" className="ph-remove" aria-label={`Delete ${task.title}`} onClick={() => setTasks((current) => current.filter((item) => item.id !== task.id))}>×</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        {tab === 'music' && <Player api={api} connected={spotifyOn} visible web={spotifyWeb} onSetup={() => setTab('settings')} />}

        {tab === 'home' && (
          <PhoneHome
            now={now}
            greeting={greeting(now)}
            context={environment.context}
            weatherError={environment.error}
            week={week}
            googleOn={googleOn}
            tasks={tasks}
            onToggleTask={(id) => setTasks((current) => current.map((item) => item.id === id ? { ...item, completed: !item.completed } : item))}
            memory={memory}
            onAsk={(text) => void send(text)}
            go={setTab}
            api={api}
            onTalk={() => { setTab('chat'); if (!callActive) startCall() }}
          />
        )}

        {tab === 'plan' && (
          <div className="ph-today">
            <WeatherForecast context={environment.context} error={environment.error} onRefresh={environment.refresh} />
            <div className="ph-section"><span>This week</span></div>
            {!googleOn && <p className="ph-empty">Connect Google on your PC to see your calendar here.</p>}
            {googleOn && weekError && <p className="ph-empty">{weekError}</p>}
            {googleOn && !weekError && !week && <p className="ph-empty">Loading your calendar…</p>}
            {googleOn && week && upcoming.length === 0 && <p className="ph-empty">Your week is clear.</p>}
            {upcoming.map((group) => (
              <section key={group.label} className="ph-day">
                <h2>{group.label}</h2>
                {group.events.map((event) => (
                  <div key={event.id} className="ph-event">
                    <time>{timeOf(event)}</time>
                    <span>{event.title}</span>
                  </div>
                ))}
              </section>
            ))}
            <Places memory={memory} />
          </div>
        )}

        {tab === 'settings' && (
          <div className="ph-today">
            <section className="ph-card ph-connections" aria-label="Connections">
              <div className="ph-section"><span>Connected · remembered on your PC</span></div>
              <ul>
                <li><i className={link === 'online' ? 'on' : ''} />Local AI<b>{link === 'online' ? 'Ready' : link === 'ai-off' ? 'Starting' : 'Offline'}</b></li>
                <li><i className={googleOn ? 'on' : ''} />Google Calendar &amp; Gmail<b>{googleOn ? 'Connected' : 'Connect on PC'}</b></li>
                <li><i className={spotifyOn ? 'on' : ''} />Spotify<b>{spotifyOn ? 'Connected' : <button type="button" className="ph-pill" onClick={() => void spotifyWeb.reconnect()}>Connect</button>}</b></li>
                <li><i className={spotifyOn ? 'on' : ''} />In-app music player<b>{spotifyWeb.deviceId ? 'Full player' : spotifyWeb.connecting ? 'Starting' : spotifyOn ? 'Spotify embed' : 'Offline'}</b></li>
                <li><i className={environment.context?.weather?.provider === 'Google Weather' ? 'on' : ''} />Google Weather &amp; Maps<b>{environment.context?.weather?.provider === 'Google Weather' ? 'Connected' : 'Not set'}</b></li>
                <li><i className={environment.context?.source === 'device' ? 'on' : ''} />Location<b>{environment.context?.source === 'device' ? 'This phone' : environment.context?.source === 'home' ? 'Home address' : 'Toronto default'}</b></li>
              </ul>
            </section>
            {spotifyOn && <details className="ph-card"><summary>Music player options</summary><WebPlaybackSetup web={spotifyWeb} /></details>}
            <LocalSetup local={environment} token={token} onNotificationsEnabled={() => { setDeviceOn(true); void loadAlerts() }} />
            <details><summary>Google Weather &amp; driving ETA</summary><GoogleMapsSetup token={token} onSaved={environment.refresh} /></details>

            <section className="ph-card ph-alerts" aria-label="Alerts and calls">
              <div className="ph-section"><span>Alerts · Aarvis calls you</span></div>
              <p className="ph-note">Get a notification that rings like a call. Tap it and Aarvis briefs you and talks. Say “remind me in 10 minutes to stretch” in chat to set a one-off call.</p>
              <div className="ph-alert-row">
                <button type="button" className="ph-pill" onClick={() => void (deviceOn ? disableAlerts() : enableAlerts())}>
                  {deviceOn ? 'Alerts on · turn off' : 'Turn on alerts'}
                </button>
                <button type="button" className="ph-pill" onClick={() => void testCall()} disabled={!deviceOn}>Test call</button>
              </div>
              {alerts && (
                <div className="ph-times-grid">
                  <label>
                    <span>MORNING</span>
                    <input type="time" value={alerts.morning} onChange={(event) => event.target.value && void saveAlertSettings({ morning: event.target.value })} />
                  </label>
                  <label>
                    <span>EVENING</span>
                    <input type="time" value={alerts.evening} onChange={(event) => event.target.value && void saveAlertSettings({ evening: event.target.value })} />
                  </label>
                  <label className="ph-toggle">
                    <input type="checkbox" checked={alerts.enabled} onChange={(event) => void saveAlertSettings({ enabled: event.target.checked })} />
                    <span>DAILY CHECK-INS</span>
                  </label>
                </div>
              )}
              {alertNote && <p className="ph-note" role="status">{alertNote}</p>}
            </section>
          </div>
        )}
      </main>

      {tab === 'chat' && (
        <form className="ph-composer" onSubmit={submitDraft}>
          <span className="ph-prompt" aria-hidden="true">&gt;</span>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={listening ? 'Listening…' : 'Ask Aarvis or add a task'}
            enterKeyHint="send"
            autoComplete="off"
            aria-label="Message Aarvis"
          />
          {canDictate && (
            <button type="button" className={`ph-mic${listening ? ' is-live' : ''}`} onClick={toggleDictation} aria-label={listening ? 'Stop listening' : 'Dictate'} aria-pressed={listening}>
              {listening ? '■' : '◖'}
            </button>
          )}
          <button type="submit" className="ph-send" disabled={!draft.trim() || busy} aria-label="Send">↑</button>
        </form>
      )}

      <nav className="ph-tabs" aria-label="Sections">
        {([['home', 'Home', '⌂'], ['chat', 'Ask', '✦'], ['tasks', 'Tasks', '✓'], ['music', 'Music', '♫'], ['plan', 'Plan', '◷']] as const).map(([id, label, icon]) => (
          <button key={id} type="button" className={tab === id ? 'is-active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
            <span aria-hidden="true">{icon}</span>{label}
            {id === 'tasks' && open.length > 0 && <b>{open.length}</b>}
          </button>
        ))}
      </nav>

      {call && (
        <div className="ph-call" role="alertdialog" aria-label="Incoming call from Aarvis">
          <span className="ph-call-label">INCOMING CALL</span>
          <div className="ph-call-core"><Reactor state="speaking" /></div>
          <h2>Aarvis</h2>
          <p>{call.kind === 'morning' ? 'MORNING BRIEFING' : call.kind === 'evening' ? 'EVENING DEBRIEF' : call.kind === 'reminder' ? 'REMINDER' : call.kind === 'test' ? 'TEST CALL' : 'PERSONAL INTELLIGENCE'}</p>
          <div className="ph-call-actions">
            <button type="button" className="ph-decline" onClick={() => setCall(null)} aria-label="Decline"><span>✕</span>Decline</button>
            <button type="button" className="ph-answer" onClick={answerCall} aria-label="Answer"><span>✓</span>Answer</button>
          </div>
        </div>
      )}
    </div>
  )
}
