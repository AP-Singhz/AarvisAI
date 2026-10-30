import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AgentSettingsPanel } from './AgentSettings'
import { ago, createAgentApi, setAgentUser, toolLabels, type ChatMessage, type ChatReply, type Connections, type FeedItem, type Overview, type PendingAction, type ToolUse, type Trip } from './api'
import { ArcReactor } from '../ArcReactor'
import './agent.css'

type Weather = { temperature: number; feelsLike: number; description: string; high: number; low: number; rainChance: number } | null
type CalendarItem = { id: string; title: string; start: string; end: string; allDay: boolean }
type TaskItem = { id: string; title: string; completed: boolean }
type IgThread = { threadId: string; name: string; lastAt: string; lastText: string; lastInboundAt: string | null }

const widgetNames: Record<string, string> = {
  feed: 'Alerts & requests', trip: 'Next trip', today: 'Today', weather: 'Weather', instagram: 'Instagram DMs',
  tasks: 'Tasks', reminders: 'Reminders', memory: 'What I know', connections: 'Connections',
}
const allWidgets = Object.keys(widgetNames)
const suggestions = [
  "What's my day look like?",
  'Plan my Saturday around a 7pm date',
  'Any DJ booking requests in my email or Instagram?',
  'When do I need to leave for my next event?',
  'Remind me in 30 minutes to call mom',
  'Who is the current US president?',
]
const kindIcon: Record<string, string> = { booking: '♫', email: '✉', text: '✆', event: '◷', reminder: '⏰', briefing: '☀', alert: '!', call: '☎', sms: '✆', error: '⚠', instagram: '◎', travel: '➤', sent: '✓' }
const connectionNames: Record<keyof Connections, string> = {
  gemini: 'Gemini brain', muse: 'Muse (Meta)', google: 'Gmail + Calendar', spotify: 'Spotify', maps: 'Maps + traffic', tavily: 'Live web search',
  twilio: 'Calls + texts', instagram: 'Instagram DMs', webhooks: 'Public webhooks', location: 'Location', push: 'Phone alerts',
}

export type VoiceLink = {
  state: 'idle' | 'listening' | 'processing' | 'speaking'
  heard: boolean
  wakeActive: boolean
  wakeOn: boolean
  supported: boolean
  onTalk: () => void
  onToggleWake: () => void
}

export function CommandCenter({ token, location, weather, events, tasks, spotifyDeviceId, onNavigate, onReply, voice }: {
  voice?: VoiceLink
  token: string
  location?: { latitude: number; longitude: number }
  weather: Weather
  events: CalendarItem[] | null
  tasks: TaskItem[]
  spotifyDeviceId: () => string | undefined
  onNavigate: (view: string) => void
  onReply?: (result: ChatReply) => void
}) {
  const api = useMemo(() => createAgentApi(token), [token])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState('')
  const [customizing, setCustomizing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [lastProvider, setLastProvider] = useState('')
  const [deep, setDeep] = useState(false)
  const [trip, setTrip] = useState<Trip | null>(null)
  const [connections, setConnections] = useState<Connections | null>(null)
  const [igThreads, setIgThreads] = useState<IgThread[]>([])
  const [busyAction, setBusyAction] = useState(0)
  const threadRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const refreshSide = useCallback(() => {
    if (!token) return
    api<Connections>('/api/connections').then(setConnections).catch(() => undefined)
    api<Trip>('/api/trip', {}).then(setTrip).catch((reason) => setTrip({ error: reason instanceof Error ? reason.message : 'Trip unavailable' } as Trip))
    api<{ threads: IgThread[] }>('/api/instagram/threads').then(({ threads }) => setIgThreads(threads)).catch(() => undefined)
  }, [api, token])

  const refresh = useCallback(async () => {
    if (!token) return
    try {
      const [next, history] = await Promise.all([
        api<Overview>('/api/agent/overview'),
        api<{ messages: ChatMessage[] }>('/api/agent/history'),
      ])
      setOverview(next)
      setMessages((current) => history.messages.map((message) => ({ ...message, reasoning: current.find((item) => item.role === 'assistant' && item.content === message.content)?.reasoning })))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reach the Aarvis server.')
    }
  }, [api, token])

  useEffect(() => {
    void refresh()
    refreshSide()
    const timer = window.setInterval(() => {
      api<{ feed: FeedItem[] }>('/api/feed').then(({ feed }) => setOverview((current) => current && { ...current, feed })).catch(() => undefined)
      api<{ pending: PendingAction[] }>('/api/actions').then(({ pending }) => setOverview((current) => current && { ...current, pending })).catch(() => undefined)
    }, 20_000)
    const slow = window.setInterval(refreshSide, 5 * 60_000)
    const onUpdate = () => { void refresh(); refreshSide() }
    window.addEventListener('aarvis:agent-updated', onUpdate)
    return () => { window.clearInterval(timer); window.clearInterval(slow); window.removeEventListener('aarvis:agent-updated', onUpdate) }
  }, [api, refresh, refreshSide])

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, thinking])

  async function send(text: string) {
    const prompt = text.trim()
    if (!prompt || thinking) return
    setDraft('')
    setError('')
    setThinking(true)
    setMessages((current) => [...current, { id: -Date.now(), role: 'user', content: prompt, tools: [], createdAt: new Date().toISOString() }])
    try {
      const wantsMusic = overview?.services.spotify.connected && /\b(play|pause|resume|skip|next|previous|song|track|music|spotify|playlist|album)\b/i.test(prompt)
      const result = await api<ChatReply>('/api/agent/chat', { prompt, location, surface: 'pc', deep: deep || undefined, spotifyDeviceId: wantsMusic ? spotifyDeviceId() : undefined })
      setLastProvider(`${result.provider === 'gemini' ? `Gemini · ${result.model}` : result.provider === 'muse' ? `Muse · ${result.model}` : `Local · ${result.model}`}${result.thinking === 'high' ? ' · deep thinking' : ''}`)
      setMessages((current) => [...current, { id: -Date.now() - 1, role: 'assistant', content: result.reply, tools: result.tools, reasoning: result.reasoning, createdAt: new Date().toISOString() }])
      if (result.pending) setOverview((current) => current && { ...current, pending: result.pending ?? [] })
      onReply?.(result)
      void refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The agent request failed.')
    } finally {
      setThinking(false)
      inputRef.current?.focus()
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void send(draft)
  }

  async function decide(action: PendingAction, confirm: boolean) {
    setBusyAction(action.id)
    try {
      if (confirm) {
        const result = await api<{ result: { to?: string; subject?: string }; pending: PendingAction[] }>('/api/actions/confirm', { id: action.id })
        setOverview((current) => current && { ...current, pending: result.pending })
        const content = action.kind === 'email' ? `Sent ✓ "${result.result?.subject ?? ''}" to ${result.result?.to ?? 'them'}.` : 'Sent ✓ Your Instagram reply is delivered.'
        setMessages((current) => [...current, { id: -Date.now(), role: 'assistant', content, tools: [{ name: action.kind === 'email' ? 'gmail_send' : 'instagram_reply', ok: true }], createdAt: new Date().toISOString() }])
        api<{ feed: FeedItem[] }>('/api/feed').then(({ feed }) => setOverview((current) => current && { ...current, feed })).catch(() => undefined)
      } else {
        const result = await api<{ pending: PendingAction[] }>('/api/actions/cancel', { id: action.id })
        setOverview((current) => current && { ...current, pending: result.pending })
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That action failed.')
      api<{ pending: PendingAction[] }>('/api/actions').then(({ pending }) => setOverview((current) => current && { ...current, pending })).catch(() => undefined)
    } finally {
      setBusyAction(0)
    }
  }

  function replyPrompt(item: FeedItem) {
    if (item.data?.instagramThreadId) return `Read my Instagram conversation with ${item.data.from ?? 'them'} (thread ${item.data.instagramThreadId}) and write a reply for me to send. Check my calendar first if they mention a date.`
    return `Write a reply to the email from ${item.data?.from ?? 'them'} about "${item.data?.subject ?? item.title}"${item.data?.messageId ? ` (message id ${item.data.messageId})` : ''} and get it ready to send. Check my calendar for any date they mention first.`
  }

  async function update<T>(route: string, body: unknown, apply: (result: T, current: Overview) => Overview) {
    try {
      const result = await api<T>(route, body)
      setOverview((current) => current && apply(result, current))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Update failed.')
    }
  }

  const saveWidgets = (widgets: string[]) => update<{ settings: Overview['settings'] }>('/api/settings', { settings: { widgets } }, (result, current) => ({ ...current, settings: result.settings }))
  const widgets = (overview?.settings.widgets ?? allWidgets).filter((id) => id in widgetNames)
  const unread = overview?.feed.filter((item) => !item.readAt).length ?? 0

  function moveWidget(id: string, step: number) {
    const next = [...widgets]
    const from = next.indexOf(id)
    const to = from + step
    if (from < 0 || to < 0 || to >= next.length) return
    ;[next[from], next[to]] = [next[to], next[from]]
    void saveWidgets(next)
  }

  function switchProfile(id: string) {
    setAgentUser(id)
    setMessages([])
    void refresh()
  }

  const brain = overview?.keys.gemini
    ? { tone: 'good', label: `GEMINI · ${overview.keys.geminiModel}` }
    : { tone: 'warn', label: `LOCAL · ${overview?.keys.ollama ?? 'OLLAMA'}` }

  const hudState = voice && voice.state !== 'idle' ? voice.state : thinking ? 'processing' : 'idle'
  const hudLabel = voice?.heard ? 'AWAKE · GO AHEAD'
    : hudState === 'listening' ? 'RECEIVING'
      : hudState === 'speaking' ? 'TRANSMITTING'
        : hudState === 'processing' ? (deep ? 'DEEP REASONING' : 'ANALYSING')
          : voice?.wakeActive ? 'SAY “HEY AARVIS”' : 'STANDING BY'

  return (
    <section className={`cc voice-${hudState}`} aria-label="Aarvis command center">
      <div className="cc-hud-bg" aria-hidden="true">
        <span className="cc-hud-grid" />
        <span className="cc-hud-sweep" />
        <span className="cc-hud-ring cc-hud-ring-a" />
        <span className="cc-hud-ring cc-hud-ring-b" />
      </div>
      <header className="cc-head">
        <div className="cc-title-wrap">
          <button
            type="button"
            className="cc-reactor"
            onClick={() => voice?.supported ? voice.onTalk() : inputRef.current?.focus()}
            title={voice?.supported ? (hudState === 'listening' ? 'Stop listening' : 'Talk to Aarvis') : 'Type a request'}
            aria-label={hudState === 'listening' ? 'Stop listening' : 'Talk to Aarvis'}
          >
            <ArcReactor />
          </button>
          <div className="cc-title">
            <span className="cc-eyebrow">AARVIS · COMMAND CENTER</span>
            <h1>{greeting()}, {overview?.settings.displayName || overview?.user.name || 'Aaron'}.</h1>
            <span className="cc-hud-status">
              <i className={hudState !== 'idle' || voice?.heard ? 'on' : ''} />{hudLabel}
              <span className="cc-hud-bars">{Array.from({ length: 7 }, (_, index) => <b key={index} style={{ animationDelay: `${index * 0.11}s` }} />)}</span>
              {voice?.supported && (
                <button type="button" className={`cc-wake${voice.wakeOn ? ' on' : ''}`} onClick={voice.onToggleWake} aria-pressed={voice.wakeOn}>
                  WAKE WORD · {voice.wakeOn ? 'ON' : 'OFF'}
                </button>
              )}
            </span>
          </div>
        </div>
        <div className="cc-head-tools">
          <span className={`cc-brain cc-brain-${brain.tone}`} title={lastProvider || 'Which AI is answering'}><span className="cc-dot" />{brain.label}</span>
          {overview && overview.users.length > 1 && (
            <select className="cc-select" value={overview.user.id} onChange={(event) => switchProfile(event.target.value)} aria-label="Profile">
              {overview.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          )}
          <button type="button" className={`cc-button${customizing ? ' active' : ''}`} onClick={() => setCustomizing((value) => !value)}>Customize</button>
          <button type="button" className="cc-button" onClick={() => setSettingsOpen(true)}>Agent settings</button>
        </div>
      </header>

      {overview && !overview.keys.gemini && (
        <button type="button" className="cc-banner" onClick={() => setSettingsOpen(true)}>
          <strong>Upgrade the brain for free →</strong> Aarvis is running on the small local model. Add a free Gemini key (no card needed) for much smarter planning, live web answers, and reliable calendar work.
        </button>
      )}
      {error && <button type="button" className="cc-banner cc-banner-error" onClick={() => setError('')}>{error}</button>}

      <div className="cc-grid">
        <div className="cc-console">
          <div className="cc-thread" ref={threadRef} aria-live="polite">
            {messages.length === 0 && !thinking && (
              <div className="cc-empty">
                <p>Tell me what you need. I'll pick the right tool: web, calendar, Gmail, reminders, Spotify, maps, or a phone call.</p>
                <div className="cc-suggestions">
                  {suggestions.map((text) => <button key={text} type="button" onClick={() => void send(text)}>{text}</button>)}
                </div>
              </div>
            )}
            {messages.map((message) => (
              <article key={message.id} className={`cc-msg cc-msg-${message.role}`}>
                {message.reasoning && (
                  <details className="cc-reasoning">
                    <summary>How I thought about it</summary>
                    <RichText text={message.reasoning} />
                  </details>
                )}
                <RichText text={message.content} />
                {message.tools.length > 0 && <ToolChips tools={message.tools} />}
              </article>
            ))}
            {thinking && <article className="cc-msg cc-msg-assistant cc-thinking">{deep && <em>Thinking it through…</em>}<span /><span /><span /></article>}
            {overview?.pending.map((action) => (
              <article key={action.id} className="cc-confirm">
                <header><span className="cc-kind">{action.kind === 'email' ? '✉' : '◎'}</span><strong>{action.kind === 'email' ? 'Ready to send email' : 'Ready to send Instagram reply'}</strong></header>
                {action.kind === 'email' ? (
                  <dl>
                    <dt>To</dt><dd>{String(action.payload.to ?? '')}</dd>
                    <dt>Subject</dt><dd>{String(action.payload.subject ?? '')}</dd>
                  </dl>
                ) : <dl><dt>To</dt><dd>{String(action.payload.name ?? 'Instagram DM')}</dd></dl>}
                <pre>{String(action.payload.body ?? action.payload.text ?? '')}</pre>
                <footer>
                  <button type="button" className="cc-send" disabled={busyAction === action.id} onClick={() => void decide(action, true)}>{busyAction === action.id ? 'Sending…' : 'Send'}</button>
                  <button type="button" disabled={busyAction === action.id} onClick={() => { setDraft(`Change the ${action.kind === 'email' ? 'email' : 'reply'} so it `); inputRef.current?.focus() }}>Edit</button>
                  <button type="button" disabled={busyAction === action.id} onClick={() => void decide(action, false)}>Cancel</button>
                </footer>
              </article>
            ))}
          </div>
          <form className="cc-input" onSubmit={submit}>
            <textarea
              ref={inputRef}
              value={draft}
              rows={2}
              placeholder="Plan my day, check the weather, find DJ gigs in my inbox, remind me…"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft) } }}
              disabled={!token}
            />
            <button type="submit" disabled={!draft.trim() || thinking || !token}>{thinking ? 'Working…' : 'Send'}</button>
          </form>
          <div className="cc-console-foot">
            <span>{lastProvider || 'Enter to send · Shift+Enter for a new line'}</span>
            <span>
              <button type="button" className={`cc-deep${deep ? ' on' : ''}`} aria-pressed={deep} title="Reason step by step before acting (slower, smarter)" onClick={() => setDeep((value) => !value)}>◈ Think deeper</button>
              <button type="button" onClick={() => void api('/api/agent/reset', {}).then(() => { setMessages([]); setLastProvider('') })}>New conversation</button>
            </span>
          </div>
        </div>

        <div className="cc-widgets">
          {customizing && (
            <div className="cc-card cc-customize">
              <h2>Your dashboard</h2>
              {allWidgets.map((id) => {
                const on = widgets.includes(id)
                return (
                  <div key={id} className="cc-customize-row">
                    <label><input type="checkbox" checked={on} onChange={() => void saveWidgets(on ? widgets.filter((item) => item !== id) : [...widgets, id])} /> {widgetNames[id]}</label>
                    {on && <span><button type="button" onClick={() => moveWidget(id, -1)} aria-label={`Move ${widgetNames[id]} up`}>↑</button><button type="button" onClick={() => moveWidget(id, 1)} aria-label={`Move ${widgetNames[id]} down`}>↓</button></span>}
                  </div>
                )
              })}
            </div>
          )}
          {widgets.map((id) => {
            if (id === 'feed') return (
              <div key={id} className="cc-card cc-feed">
                <div className="cc-card-head">
                  <h2>{widgetNames.feed}{unread > 0 && <span className="cc-count">{unread}</span>}</h2>
                  <span>
                    <button type="button" onClick={() => void update<{ feed: FeedItem[] }>('/api/agent/check-mail', {}, (result, current) => ({ ...current, feed: result.feed }))}>Check mail</button>
                    {unread > 0 && <button type="button" onClick={() => void update<{ feed: FeedItem[] }>('/api/feed/read', {}, (result, current) => ({ ...current, feed: result.feed }))}>Mark all read</button>}
                  </span>
                </div>
                {!overview?.feed.length && <p className="cc-muted">Booking requests, important emails, texts, event alerts and reminders land here. Aarvis checks Gmail every few minutes.</p>}
                <ul>
                  {overview?.feed.slice(0, 25).map((item) => (
                    <li key={item.id} className={`cc-feed-item cc-${item.priority}${item.readAt ? ' read' : ''}`} onClick={() => !item.readAt && void update<{ feed: FeedItem[] }>('/api/feed/read', { ids: [item.id] }, (result, current) => ({ ...current, feed: result.feed }))}>
                      <span className={`cc-kind cc-kind-${item.kind}`} aria-hidden="true">{kindIcon[item.kind] ?? '•'}</span>
                      <div>
                        <strong>{item.title}</strong>
                        {item.body && item.body !== item.title && <p>{item.body}</p>}
                        <span className="cc-feed-actions">
                          <time>{ago(item.createdAt)}</time>
                          {item.data?.link && <a href={item.data.link} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>Open in Gmail</a>}
                          {item.data?.mapsUrl && <a href={item.data.mapsUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>Open route</a>}
                          {(item.data?.messageId || item.data?.instagramThreadId) && <button type="button" onClick={(event) => { event.stopPropagation(); void send(replyPrompt(item)) }}>Reply</button>}
                          <button type="button" onClick={(event) => { event.stopPropagation(); void update<{ feed: FeedItem[] }>('/api/feed/remove', { id: item.id }, (result, current) => ({ ...current, feed: result.feed })) }}>Dismiss</button>
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )
            if (id === 'today') {
              const today = (events ?? []).filter((event) => sameDay(eventStart(event), new Date())).sort((a, b) => eventStart(a).getTime() - eventStart(b).getTime())
              return (
                <div key={id} className="cc-card">
                  <div className="cc-card-head"><h2>Today</h2><button type="button" onClick={() => onNavigate('calendar')}>Week →</button></div>
                  {events === null ? <p className="cc-muted">{overview?.services.google.connected === false ? 'Connect Google in Settings to see your calendar.' : 'Loading calendar…'}</p>
                    : today.length === 0 ? <p className="cc-muted">Nothing on the calendar today.</p>
                      : <ul className="cc-list">{today.map((event) => <li key={event.id}><time>{event.allDay ? 'All day' : eventStart(event).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time><span>{event.title}</span></li>)}</ul>}
                </div>
              )
            }
            if (id === 'weather') return (
              <div key={id} className="cc-card cc-weather">
                <div className="cc-card-head"><h2>Weather</h2></div>
                {weather ? (
                  <div className="cc-weather-body">
                    <strong>{Math.round(weather.temperature)}°</strong>
                    <div><span>{weather.description}</span><small>Feels {Math.round(weather.feelsLike)}° · H {Math.round(weather.high)}° L {Math.round(weather.low)}° · {weather.rainChance}% rain</small></div>
                  </div>
                ) : <p className="cc-muted">Weather appears once location is shared.</p>}
              </div>
            )
            if (id === 'tasks') {
              const open = tasks.filter((task) => !task.completed)
              return (
                <div key={id} className="cc-card">
                  <div className="cc-card-head"><h2>Tasks{open.length > 0 && <span className="cc-count">{open.length}</span>}</h2><button type="button" onClick={() => onNavigate('tasks')}>All →</button></div>
                  {open.length === 0 ? <p className="cc-muted">All clear. Say "add buy speakers to my tasks".</p> : <ul className="cc-list">{open.slice(0, 6).map((task) => <li key={task.id}><span className="cc-bullet">▢</span><span>{task.title}</span></li>)}</ul>}
                </div>
              )
            }
            if (id === 'reminders') return (
              <div key={id} className="cc-card">
                <div className="cc-card-head"><h2>Reminders</h2></div>
                {!overview?.reminders.length ? <p className="cc-muted">No reminders. Try "call me at 6 to leave for the gig".</p>
                  : <ul className="cc-list">{overview.reminders.map((reminder) => (
                    <li key={reminder.id}>
                      <time>{formatReminder(reminder.at)}</time>
                      <span>{reminder.text} <em>{reminder.channel === 'call' ? '☎ call' : reminder.channel === 'sms' ? '✆ text' : ''}</em></span>
                      <button type="button" onClick={() => void update<{ reminders: Overview['reminders'] }>('/api/reminders/cancel', { id: reminder.id }, (result, current) => ({ ...current, reminders: result.reminders }))} aria-label="Cancel reminder">✕</button>
                    </li>
                  ))}</ul>}
              </div>
            )
            if (id === 'trip') {
              const away = overview?.presence?.atHome === false
              return (
                <div key={id} className="cc-card cc-trip">
                  <div className="cc-card-head">
                    <h2>Next trip{overview?.presence && overview.presence.atHome !== null && <span className={`cc-presence${away ? ' out' : ''}`}>{away ? 'OUT' : 'HOME'}</span>}</h2>
                    <button type="button" onClick={refreshSide}>Refresh</button>
                  </div>
                  {!trip ? <p className="cc-muted">Checking traffic…</p>
                    : trip.error ? <p className="cc-muted">{trip.error}{!overview?.settings.homeAddress && <> <button type="button" className="cc-inline" onClick={() => setSettingsOpen(true)}>Set home address</button></>}</p>
                      : (
                        <div className="cc-trip-body">
                          {trip.event && <strong>{trip.event.title} · {new Date(trip.event.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</strong>}
                          <span className="cc-trip-to">{trip.to}</span>
                          <div className="cc-trip-stats">
                            <span><b>{trip.driveMinutes}</b> min drive</span>
                            <span><b>{trip.distanceKm}</b> km</span>
                            {trip.leaveBy && <span className={trip.leaveInMinutes !== null && trip.leaveInMinutes <= 15 ? 'urgent' : ''}>Leave <b>{trip.leaveInMinutes !== null && trip.leaveInMinutes <= 0 ? 'now' : trip.leaveBy}</b></span>}
                          </div>
                          <small>{trip.via ? `via ${trip.via} · ` : ''}live traffic from {trip.from}</small>
                          <a className="cc-trip-go" href={trip.mapsUrl} target="_blank" rel="noreferrer">Open in Google Maps →</a>
                        </div>
                      )}
                </div>
              )
            }
            if (id === 'instagram') return (
              <div key={id} className="cc-card">
                <div className="cc-card-head"><h2>Instagram DMs</h2>{connections?.instagram.ready && connections.instagram.detail && <span className="cc-muted">{connections.instagram.detail}</span>}</div>
                {!overview?.services.instagram.configured ? (
                  <p className="cc-muted">Connect your Creator/Business account so Aarvis can catch booking DMs and reply for you. <button type="button" className="cc-inline" onClick={() => setSettingsOpen(true)}>Set up</button></p>
                ) : !igThreads.length ? <p className="cc-muted">No DMs yet. New messages show up here within seconds.</p>
                  : <ul className="cc-list">{igThreads.slice(0, 5).map((thread) => (
                    <li key={thread.threadId}>
                      <time>{ago(thread.lastAt)}</time>
                      <span><strong>{thread.name || 'Instagram user'}</strong> {thread.lastText.slice(0, 80)}</span>
                      <button type="button" title="Write a reply" onClick={() => void send(`Read my Instagram conversation with ${thread.name || 'them'} (thread ${thread.threadId}) and write a reply for me to send.`)}>↩</button>
                    </li>
                  ))}</ul>}
              </div>
            )
            if (id === 'connections') return (
              <div key={id} className="cc-card">
                <div className="cc-card-head"><h2>Connections</h2><button type="button" onClick={() => setSettingsOpen(true)}>Manage</button></div>
                {!connections ? <p className="cc-muted">Checking…</p> : (
                  <ul className="cc-conn">
                    {(Object.keys(connectionNames) as (keyof Connections)[]).map((key) => (
                      <li key={key} className={connections[key]?.ready ? 'on' : ''} title={connections[key]?.detail || ''}>
                        <span className="cc-dot" /><span className="cc-conn-text">{connectionNames[key]}{!connections[key]?.ready && connections[key]?.detail && <small>{connections[key]?.detail}</small>}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
            if (id === 'memory') return (
              <div key={id} className="cc-card">
                <div className="cc-card-head"><h2>What I know</h2><button type="button" onClick={() => setSettingsOpen(true)}>Manage</button></div>
                {!overview?.memories.length ? <p className="cc-muted">Tell me things like "my DJ rate is $300/hr" or "Simran's birthday is May 4" and I'll remember.</p>
                  : <ul className="cc-list">{overview.memories.slice(-5).map((memory) => <li key={memory.id}><span className="cc-bullet">◆</span><span>{memory.fact}</span></li>)}</ul>}
              </div>
            )
            return null
          })}
        </div>
      </div>

      {settingsOpen && overview && (
        <AgentSettingsPanel
          api={api}
          overview={overview}
          onChange={setOverview}
          onClose={() => setSettingsOpen(false)}
          onProfile={switchProfile}
          onReset={() => setMessages([])}
        />
      )}
    </section>
  )
}

function RichText({ text }: { text: string }) {
  const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|(https?:\/\/[^\s)]+)/g
  const lines = text.split('\n')
  return (
    <p>
      {lines.map((line, row) => {
        const parts: ReactNode[] = []
        let last = 0
        const clean = line.replace(/^\s*[-*]\s+/, '• ')
        for (const match of clean.matchAll(pattern)) {
          if (match.index > last) parts.push(clean.slice(last, match.index))
          const key = `${row}-${match.index}`
          if (match[1]) parts.push(<a key={key} href={match[2]} target="_blank" rel="noreferrer">{match[1]}</a>)
          else if (match[3]) parts.push(<strong key={key}>{match[3]}</strong>)
          else parts.push(<a key={key} href={match[4]} target="_blank" rel="noreferrer">{match[4].replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}…</a>)
          last = match.index + match[0].length
        }
        parts.push(clean.slice(last))
        return <span key={row}>{parts}{row < lines.length - 1 && '\n'}</span>
      })}
    </p>
  )
}

function ToolChips({ tools }: { tools: ToolUse[] }) {
  const unique = tools.filter((tool, index) => tools.findIndex((other) => other.name === tool.name && other.ok === tool.ok) === index)
  return <div className="cc-tools">{unique.map((tool) => <span key={`${tool.name}-${tool.ok}`} className={tool.ok ? '' : 'failed'}>{toolLabels[tool.name] ?? tool.name}</span>)}</div>
}

function greeting() {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

const eventStart = (event: CalendarItem) => (event.allDay ? new Date(`${event.start.slice(0, 10)}T00:00`) : new Date(event.start))
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

function formatReminder(at: number) {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (sameDay(date, new Date())) return time
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`
}
