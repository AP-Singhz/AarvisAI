import { useEffect, useState, type FormEvent } from 'react'
import type { FeedItem, Trip } from '../agent/api'
import Reactor from './Reactor'
import type { LocalContext } from '../localContext'
import type { usePlaces } from '../Places'
import type { Task } from '../sharedTasks'
import { weatherIcon } from '../WeatherForecast'

type WeekEvent = { id: string; title: string; start: string; end: string; allDay: boolean }
type Go = (tab: 'chat' | 'tasks' | 'music' | 'plan' | 'settings') => void

const startOf = (event: WeekEvent) => new Date(event.allDay ? `${event.start}T00:00:00` : event.start)
const endOf = (event: WeekEvent) => new Date(event.allDay ? `${event.end}T00:00:00` : event.end)

function whenLabel(event: WeekEvent, now: Date) {
  const start = startOf(event)
  const today = start.toDateString() === now.toDateString()
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const day = today ? 'Today' : start.toDateString() === tomorrow.toDateString() ? 'Tomorrow' : start.toLocaleDateString([], { weekday: 'short' })
  return event.allDay ? `${day} · all day` : `${day} · ${start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

export default function PhoneHome({ now, greeting, context, weatherError, week, googleOn, tasks, onToggleTask, memory, onAsk, go, api, onTalk }: {
  api: <T>(route: string, body?: unknown) => Promise<T>
  onTalk: () => void
  now: Date
  greeting: string
  context: LocalContext | null
  weatherError: string
  week: WeekEvent[] | null
  googleOn: boolean
  tasks: Task[]
  onToggleTask: (id: string) => void
  memory: ReturnType<typeof usePlaces>
  onAsk: (text: string) => void
  go: Go
}) {
  const [ask, setAsk] = useState('')
  const [trip, setTrip] = useState<{ busy: string; text: string; url: string }>({ busy: '', text: '', url: '' })
  const weather = context?.weather
  const today = weather?.daily[0]
  const open = tasks.filter((task) => !task.completed)
  const upcoming = (week ?? []).filter((event) => endOf(event) > now).slice(0, 3)
  const saved = (name: string) => memory.places.some((place) => place.name === name)
  const [alerts, setAlerts] = useState<FeedItem[]>([])
  const [waiting, setWaiting] = useState(0)
  const [next, setNext] = useState<Trip | null>(null)

  useEffect(() => {
    let live = true
    const load = () => {
      api<{ feed: FeedItem[] }>('/api/feed').then(({ feed }) => { if (live) setAlerts(feed.filter((item) => !item.readAt).slice(0, 3)) }).catch(() => undefined)
      api<{ pending: unknown[] }>('/api/actions').then(({ pending }) => { if (live) setWaiting(pending.length) }).catch(() => undefined)
      api<Trip>('/api/trip', {}).then((result) => { if (live) setNext(result) }).catch(() => undefined)
    }
    load()
    const timer = window.setInterval(load, 60_000)
    return () => { live = false; window.clearInterval(timer) }
  }, [api])

  async function checkTrip(destination: string) {
    setTrip({ busy: destination, text: '', url: '' })
    try {
      const result = await memory.directions(destination, '')
      setTrip({
        busy: '',
        text: result.route
          ? `${result.route.durationMinutes} min to ${destination} · ${result.route.distanceKm} km · live traffic`
          : result.routeNotice || result.answer,
        url: result.mapsUrl ?? '',
      })
    } catch (error) {
      setTrip({ busy: '', text: error instanceof Error ? error.message : 'Journey check failed.', url: '' })
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const text = ask.trim()
    if (!text) return
    setAsk('')
    onAsk(text)
  }

  return (
    <div className="ph-home">
      <section className="ph-hud" aria-label="Aarvis">
        <span className="ph-hud-orbit" aria-hidden="true" />
        <button type="button" className="ph-hud-core" onClick={onTalk} aria-label="Talk to Aarvis hands-free">
          <Reactor state="idle" />
        </button>
        <div className="ph-hud-copy">
          <span className="ph-hud-tag">● SYSTEMS ONLINE</span>
          <strong>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</strong>
          <span>TAP THE CORE TO TALK</span>
          {next && !next.error && (
            <a className="ph-hud-next" href={next.mapsUrl} target="_blank" rel="noopener noreferrer">
              {next.leaveBy ? `LEAVE BY ${new Date(next.leaveBy).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : `NEXT `} · {next.event?.title ?? next.to} · {next.driveMinutes} MIN
            </a>
          )}
        </div>
      </section>

      {(alerts.length > 0 || waiting > 0) && (
        <section className="ph-tile ph-alerts" aria-label="Alerts">
          <header><span>Alerts</span><button type="button" onClick={() => go('chat')}>Open</button></header>
          {waiting > 0 && <button type="button" className="ph-hud-wait" onClick={() => go('chat')}>{waiting} message{waiting > 1 ? 's' : ''} waiting for your OK</button>}
          {alerts.map((item) => <div key={item.id} className={`ph-next${item.priority === 'high' ? ' is-hot' : ''}`}><time>{item.kind.toUpperCase()}</time><span>{item.title}</span></div>)}
        </section>
      )}
      <section className="ph-hello" aria-label="Today at a glance">
        <div className="ph-hello-copy">
          <p>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          <h1>{greeting}, Aaron</h1>
        </div>
        {weather ? (
          <button type="button" className="ph-now-weather" onClick={() => go('plan')} aria-label="Open the seven-day forecast">
            <span className="ph-now-icon" aria-hidden="true">{weatherIcon(weather.description)}</span>
            <strong>{Math.round(weather.temperature)}°</strong>
            <span>{weather.description}{today ? ` · H ${Math.round(today.high)}° L ${Math.round(today.low)}°` : ''}</span>
          </button>
        ) : <p className="ph-muted" role="status">{weatherError || context?.weatherError || 'Loading weather…'}</p>}
        {weather && weather.daily.length > 1 && (
          <div className="ph-week-strip" aria-label="Seven-day forecast">
            {weather.daily.map((day, index) => (
              <div key={day.date}>
                <span>{index === 0 ? 'Today' : new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: 'short' }).slice(0, 3)}</span>
                <i aria-hidden="true">{weatherIcon(day.description)}</i>
                <b>{Math.round(day.high)}°</b>
              </div>
            ))}
          </div>
        )}
      </section>

      <form className="ph-quick-ask" onSubmit={submit}>
        <span aria-hidden="true">✦</span>
        <input value={ask} onChange={(event) => setAsk(event.target.value)} placeholder="Ask Aarvis anything" enterKeyHint="send" maxLength={800} aria-label="Ask Aarvis" />
        <button type="submit" disabled={!ask.trim()} aria-label="Ask">↑</button>
      </form>

      <section className="ph-tile" aria-label="Before you leave">
        <header><span>Before you leave</span><button type="button" onClick={() => go('plan')}>Places</button></header>
        <div className="ph-trip-buttons">
          {['home', 'work'].map((name) => (
            <button key={name} type="button" disabled={Boolean(trip.busy) || !saved(name)} onClick={() => void checkTrip(name)}>
              {trip.busy === name ? 'Checking…' : `To ${name}`}
            </button>
          ))}
        </div>
        {trip.text && <p className="ph-trip-result" role="status">{trip.text}</p>}
        {trip.url && <a className="ph-link" href={trip.url} target="_blank" rel="noopener noreferrer">Open in Google Maps</a>}
        {!trip.text && (!saved('home') || !saved('work')) && <p className="ph-muted">Save home and work in Plan → Places to check live drive times.</p>}
        {!trip.text && saved('home') && saved('work') && <p className="ph-muted">Live Google traffic from where you are now.</p>}
      </section>

      <section className="ph-tile" aria-label="Up next">
        <header><span>Up next</span><button type="button" onClick={() => go('plan')}>Week</button></header>
        {!googleOn && <p className="ph-muted">Connect Google on your PC to see your calendar.</p>}
        {googleOn && !week && <p className="ph-muted">Loading your calendar…</p>}
        {googleOn && week && upcoming.length === 0 && <p className="ph-muted">Nothing else scheduled this week.</p>}
        {upcoming.map((event) => (
          <div key={event.id} className="ph-next">
            <time>{whenLabel(event, now)}</time>
            <span>{event.title}</span>
          </div>
        ))}
      </section>

      <section className="ph-tile" aria-label="Open tasks">
        <header><span>Tasks · {open.length} open</span><button type="button" onClick={() => go('tasks')}>All</button></header>
        {open.length === 0 && <p className="ph-muted">All clear. Ask Aarvis to add something.</p>}
        <ul className="ph-mini-tasks">
          {open.slice(0, 4).map((task) => (
            <li key={task.id}>
              <button type="button" className="ph-check" aria-label={`Complete ${task.title}`} onClick={() => onToggleTask(task.id)} />
              <span>{task.title}</span>
            </li>
          ))}
        </ul>
        {open.length > 4 && <button type="button" className="ph-link" onClick={() => go('tasks')}>+{open.length - 4} more</button>}
      </section>

      <div className="ph-shortcuts">
        <button type="button" onClick={() => go('music')}><span aria-hidden="true">♫</span>Music</button>
        <button type="button" onClick={() => go('chat')}><span aria-hidden="true">◉</span>Talk</button>
        <button type="button" onClick={() => go('settings')}><span aria-hidden="true">⚙</span>Setup</button>
      </div>
    </div>
  )
}
