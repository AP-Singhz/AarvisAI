import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArcReactor } from './ArcReactor'
import { ago, createAgentApi, type Connections, type Overview, type Trip } from './agent/api'
import type { LocalContext } from './localContext'
import type { Task } from './sharedTasks'
import { weatherIcon } from './WeatherForecast'
import './JarvisHud.css'

type WeekEvent = { id: string; title: string; start: string; end: string; allDay: boolean }
type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking'

export type HudVoice = {
  state: VoiceState
  heard: boolean
  wakeOn: boolean
  wakeActive: boolean
  supported: boolean
  micBlocked: boolean
  transcript: string
  reply: string
  following: boolean
  engine: string
  onTalk: () => void
  onToggleWake: () => void
  onEnableMic: () => void
  onAsk: (text: string) => void
}

const ring: [string, string][] = [
  ['agent', 'COMMAND'], ['calendar', 'CALENDAR'], ['tasks', 'TASKS'], ['music', 'MUSIC'],
  ['places', 'TRAVEL'], ['assistant', 'ASK'], ['overview', 'OVERVIEW'], ['connections', 'SYSTEMS'],
]

const systemNames: [keyof Connections, string][] = [
  ['gemini', 'GEMINI'], ['google', 'GMAIL · CAL'], ['spotify', 'SPOTIFY'],
  ['maps', 'TRAFFIC'], ['tavily', 'WEB'], ['twilio', 'CALLS · SMS'], ['instagram', 'INSTAGRAM'],
  ['location', 'LOCATION'], ['push', 'PHONE ALERTS'],
]

const eventStart = (event: WeekEvent) => new Date(event.allDay ? `${event.start}T00:00:00` : event.start)
const eventEnd = (event: WeekEvent) => new Date(event.allDay ? `${event.end}T00:00:00` : event.end)
const pad = (value: number) => String(value).padStart(2, '0')

export function JarvisHud({ token, name, context, weatherError, events, tasks, voice, onNavigate }: {
  token: string
  weatherError?: string
  name: string
  context: LocalContext | null
  events: WeekEvent[] | null
  tasks: Task[]
  voice: HudVoice
  onNavigate: (view: string) => void
}) {
  const api = useMemo(() => createAgentApi(token), [token])
  const [now, setNow] = useState(() => new Date())
  const [overview, setOverview] = useState<Overview | null>(null)
  const [connections, setConnections] = useState<Connections | null>(null)
  const [trip, setTrip] = useState<Trip | null>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const loadFast = useCallback(() => {
    if (!token) return
    api<Overview>('/api/agent/overview').then(setOverview).catch(() => undefined)
  }, [api, token])
  const loadSlow = useCallback(() => {
    if (!token) return
    api<Connections>('/api/connections').then(setConnections).catch(() => undefined)
    api<Trip>('/api/trip', {}).then(setTrip).catch((reason) => setTrip({ error: reason instanceof Error ? reason.message : 'Trip unavailable' } as Trip))
  }, [api, token])

  useEffect(() => {
    loadFast()
    loadSlow()
    const fast = window.setInterval(loadFast, 30_000)
    const slow = window.setInterval(loadSlow, 5 * 60_000)
    const onUpdate = () => { loadFast(); loadSlow() }
    window.addEventListener('aarvis:agent-updated', onUpdate)
    return () => { window.clearInterval(fast); window.clearInterval(slow); window.removeEventListener('aarvis:agent-updated', onUpdate) }
  }, [loadFast, loadSlow])

  const weather = context?.weather ?? null
  const upcoming = (events ?? []).filter((event) => eventEnd(event) > now).slice(0, 4)
  const open = tasks.filter((task) => !task.completed)
  const done = tasks.length - open.length
  const feed = overview?.feed.filter((item) => !item.readAt).slice(0, 4) ?? []
  const pending = overview?.pending.length ?? 0
  const reminders = overview?.reminders.slice(0, 3) ?? []
  const online = connections ? systemNames.filter(([key]) => connections[key]?.ready).length : 0
  const presence = overview?.presence?.atHome === true ? 'HOME' : overview?.presence?.atHome === false ? 'OUT' : '—'
  const who = overview?.settings.displayName || overview?.user.name || name
  const hour = now.getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  const status = voice.heard ? 'AWAKE · GO AHEAD'
    : voice.state === 'listening' ? (voice.following ? 'LISTENING FOR YOUR REPLY' : 'RECEIVING')
      : voice.state === 'processing' ? 'ANALYSING'
        : voice.state === 'speaking' ? 'TRANSMITTING'
          : voice.micBlocked ? 'MICROPHONE BLOCKED'
            : voice.wakeActive ? 'ALWAYS LISTENING · SAY “HEY AARVIS”'
              : voice.supported ? (voice.wakeOn ? 'TAP ENABLE MIC TO LISTEN' : 'WAKE WORD OFF') : 'TAP THE CORE OR TYPE'

  function submit(event: FormEvent) {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    setDraft('')
    voice.onAsk(text)
  }

  return (
    <section className={`hud voice-${voice.state}${voice.heard ? ' hud-awake' : ''}`} aria-label="Aarvis home">
      <div className="hud-bg" aria-hidden="true"><span className="hud-grid" /><span className="hud-sweep" /></div>
      <span className="hud-corner tl" /><span className="hud-corner tr" /><span className="hud-corner bl" /><span className="hud-corner br" />

      <header className="hud-top">
        <div className="hud-brand">
          <span className="hud-wordmark">A A R V I S</span>
          <span className="hud-tag">PERSONAL INTELLIGENCE · v2</span>
        </div>
        <div className="hud-strip">
          <span>BRAIN <b>{overview?.keys.gemini ? overview.keys.geminiModel.toUpperCase() : 'LOCAL'}</b></span>
          <span>SYSTEMS <b>{connections ? `${online}/${systemNames.length}` : '··'}</b></span>
          <span>PRESENCE <b>{presence}</b></span>
          <span>ALERTS <b className={feed.length ? 'hot' : ''}>{pad(feed.length)}</b></span>
        </div>
      </header>

      <div className="hud-body">
        <div className="hud-col">
          <article className="hud-panel">
            <span className="hud-label">LOCAL TIME</span>
            <strong className="hud-clock">{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M/i, '')}<small>:{pad(now.getSeconds())} {hour < 12 ? 'AM' : 'PM'}</small></strong>
            <span className="hud-sub">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase()}</span>
          </article>

          <article className="hud-panel">
            <span className="hud-label">NEXT MOVE <button type="button" onClick={loadSlow}>↻</button></span>
            {!trip ? <span className="hud-sub">CALCULATING ROUTE…</span>
              : trip.error ? <span className="hud-sub">{trip.error.toUpperCase()}</span>
                : (
                  <>
                    <span className="hud-line hud-bright">{trip.event?.title ?? trip.to}</span>
                    <div className="hud-split">
                      <div><strong className="hud-num">{trip.driveMinutes}</strong><span>MIN DRIVE</span></div>
                      <div><strong className="hud-num hud-amber">{trip.leaveBy ? new Date(trip.leaveBy).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}</strong><span>LEAVE BY</span></div>
                    </div>
                    {trip.mapsUrl && <a className="hud-link" href={trip.mapsUrl} target="_blank" rel="noreferrer">OPEN ROUTE →</a>}
                  </>
                )}
          </article>

          <article className="hud-panel">
            <span className="hud-label">SCHEDULE <button type="button" onClick={() => onNavigate('calendar')}>WEEK →</button></span>
            {events === null ? <span className="hud-sub">{overview?.services.google.connected === false ? 'CONNECT GOOGLE IN SYSTEMS' : 'SYNCING CALENDAR…'}</span>
              : upcoming.length === 0 ? <span className="hud-sub">NOTHING ELSE THIS WEEK</span>
                : (
                  <ul className="hud-list">
                    {upcoming.map((event) => {
                      const start = eventStart(event)
                      const isToday = start.toDateString() === now.toDateString()
                      return (
                        <li key={event.id}>
                          <time>{isToday ? '' : `${start.toLocaleDateString([], { weekday: 'short' }).toUpperCase()} `}{event.allDay ? 'ALL DAY' : start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                          <span>{event.title}</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
          </article>

          <article className="hud-panel">
            <span className="hud-label">TASK MATRIX <button type="button" onClick={() => onNavigate('tasks')}>ALL →</button></span>
            <div className="hud-split">
              <div><strong className="hud-num">{pad(open.length)}</strong><span>OPEN</span></div>
              <div><strong className="hud-num hud-amber">{pad(done)}</strong><span>DONE</span></div>
            </div>
            <div className="hud-gauge"><span style={{ width: `${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%` }} /></div>
            {open.slice(0, 3).map((task) => <span key={task.id} className="hud-line">▢ {task.title}</span>)}
          </article>
        </div>

        <div className="hud-center">
          <div className="hud-core-wrap">
            <span className="hud-orbit hud-orbit-a" aria-hidden="true" />
            <span className="hud-orbit hud-orbit-b" aria-hidden="true" />
            <span className="hud-orbit hud-orbit-c" aria-hidden="true" />
            <nav className="hud-ring" aria-label="Sections">
              {ring.map(([id, label], index) => (
                <button key={id} type="button" style={{ ['--a' as string]: `${(index * 360) / ring.length - 90}deg` }} onClick={() => onNavigate(id)}>
                  <span>{label}</span>
                </button>
              ))}
            </nav>
            <button
              type="button"
              className="hud-core"
              onClick={voice.onTalk}
              aria-label={voice.state === 'listening' ? 'Stop listening' : 'Talk to Aarvis'}
              title={voice.state === 'listening' ? 'Stop listening' : 'Talk to Aarvis'}
            >
              <ArcReactor />
            </button>
          </div>

          <div className="hud-voice">
            <span className="hud-status"><i className={voice.state !== 'idle' || voice.heard || voice.wakeActive ? 'on' : ''} />{status}</span>
            <div className="hud-wave" aria-hidden="true">{Array.from({ length: 28 }, (_, index) => <b key={index} style={{ animationDelay: `${(index % 7) * 0.09}s` }} />)}</div>
            <h2>{voice.heard ? `Yes, ${who}?` : voice.state === 'processing' ? 'On it.' : `${greeting}, ${who}.`}</h2>
            {voice.transcript && <p className="hud-heard">“{voice.transcript}”</p>}
            {voice.reply && <p className="hud-reply">{voice.reply}</p>}
            <form className="hud-ask" onSubmit={submit}>
              <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Type a command, or just say “Hey Aarvis…”" aria-label="Command" />
              <button type="submit" disabled={!draft.trim()}>SEND</button>
            </form>
            <div className="hud-voice-tools">
              {voice.supported && (
                <button type="button" className={voice.wakeOn ? 'on' : ''} aria-pressed={voice.wakeOn} onClick={voice.onToggleWake}>WAKE WORD · {voice.wakeOn ? 'ON' : 'OFF'}</button>
              )}
              {voice.supported && voice.wakeOn && !voice.wakeActive && (
                <button type="button" className="warn" onClick={voice.onEnableMic}>{voice.micBlocked ? 'MIC BLOCKED · RETRY' : 'ENABLE MIC'}</button>
              )}
              <span>{voice.engine}</span>
            </div>
          </div>
        </div>

        <div className="hud-col">
          <article className="hud-panel">
            <span className="hud-label">ATMOSPHERICS {context?.label ? `· ${context.label.toUpperCase()}` : ''}</span>
            {weather ? (
              <>
                <div className="hud-weather">
                  <i aria-hidden="true">{weatherIcon(weather.description)}</i>
                  <strong className="hud-temp">{Math.round(weather.temperature)}°C</strong>
                  <span>{weather.description}<br />FEELS {Math.round(weather.feelsLike)}° · WIND {Math.round(weather.windKmh)} KM/H</span>
                </div>
                <div className="hud-days">
                  {weather.daily.slice(0, 4).map((day, index) => (
                    <div key={day.date}>
                      <span>{index === 0 ? 'TODAY' : new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: 'short' }).toUpperCase()}</span>
                      <i aria-hidden="true">{weatherIcon(day.description)}</i>
                      <b>{Math.round(day.high)}° / {Math.round(day.low)}°</b>
                      <small>{day.rainChance}% RAIN</small>
                    </div>
                  ))}
                </div>
              </>
            ) : <span className="hud-sub">{(context?.weatherError || weatherError || 'ACQUIRING WEATHER…').toUpperCase()}</span>}
          </article>

          <article className="hud-panel">
            <span className="hud-label">ALERTS & REQUESTS <button type="button" onClick={() => onNavigate('agent')}>OPEN →</button></span>
            {pending > 0 && <button type="button" className="hud-pending" onClick={() => onNavigate('agent')}>{pending} MESSAGE{pending > 1 ? 'S' : ''} WAITING FOR YOUR OK →</button>}
            {feed.length === 0 && !pending && <span className="hud-sub">ALL QUIET. WATCHING GMAIL, TEXTS & DMS.</span>}
            <ul className="hud-list">
              {feed.map((item) => (
                <li key={item.id} className={item.priority === 'high' ? 'hot' : ''}>
                  <time>{ago(item.createdAt).toUpperCase()}</time>
                  <span>{item.title}</span>
                </li>
              ))}
            </ul>
          </article>

          <article className="hud-panel">
            <span className="hud-label">REMINDERS</span>
            {reminders.length === 0 ? <span className="hud-sub">SAY “REMIND ME AT 6 TO LEAVE FOR THE GIG”</span> : (
              <ul className="hud-list">
                {reminders.map((reminder) => (
                  <li key={reminder.id}>
                    <time>{new Date(reminder.at).toDateString() === now.toDateString() ? '' : `${new Date(reminder.at).toLocaleDateString([], { weekday: 'short' }).toUpperCase()} `}{new Date(reminder.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                    <span>{reminder.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </article>

          <article className="hud-panel">
            <span className="hud-label">SYSTEMS <button type="button" onClick={() => onNavigate('agent')}>MANAGE →</button></span>
            <ul className="hud-systems">
              {systemNames.map(([key, label]) => (
                <li key={key} title={connections?.[key]?.detail || ''}>
                  <i className={connections?.[key]?.ready ? 'on' : ''} />{label}
                  <b className={connections?.[key]?.off ? 'off' : ''}>{!connections ? '··' : connections[key]?.ready ? 'ONLINE' : connections[key]?.off ? 'OFF' : 'SETUP'}</b>
                </li>
              ))}
            </ul>
          </article>
        </div>
      </div>
    </section>
  )
}
