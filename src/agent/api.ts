export type ToolUse = { name: string; ok: boolean }
export type FeedItem = {
  id: number; kind: string; title: string; body: string; priority: 'low' | 'normal' | 'high'
  data: { link?: string; from?: string; subject?: string; messageId?: string; text?: string; mapsUrl?: string; threadId?: string; instagramThreadId?: string } | null
  createdAt: string; readAt: string | null
}
export type AgentSettings = {
  displayName: string; persona: string; phoneNumber: string; timeZone: string; widgets: string[]; alertRules: string
  watchGmail: boolean; eventAlertMinutes: number; callForEvents: boolean; callForBookings: boolean
  morningBriefing: string; briefingEnabled: boolean
  confirmSends: boolean; thinking: 'auto' | 'fast' | 'deep'; museRole: 'deep' | 'primary' | 'backup' | 'off'; homeAddress: string; leaveAlerts: boolean; shareLocation: boolean; watchInstagram: boolean
}
export type KeyStatus = {
  gemini: boolean; geminiModel: string; tavily: boolean; muse?: { configured: boolean; model: string; mode: 'standard' | 'contributor' }; twilio: { configured: boolean; linked?: boolean; from: string }
  instagram: { configured: boolean; webhooks: boolean }; publicUrl: string
  webhooks: { twilioSms: string; instagram: string } | null; vault: string; ollama: string
}
export type Profile = { id: string; name: string; email: string | null; role: 'owner' | 'member' }
export type ChatMessage = { id: number; role: 'user' | 'assistant'; content: string; tools: ToolUse[]; createdAt: string; reasoning?: string }
export type Reminder = { id: number; at: number; text: string; channel: 'push' | 'sms' | 'call' }
export type PendingAction = { id: number; kind: string; summary: string; payload: Record<string, unknown>; createdAt: string }
export type Overview = {
  user: Profile; users: Profile[]; settings: AgentSettings; keys: KeyStatus; feed: FeedItem[]
  reminders: Reminder[]; memories: { id: number; fact: string }[]
  services: { google: { connected: boolean }; spotify: { connected: boolean }; maps: { configured: boolean }; instagram: { configured: boolean; webhooks: boolean } }
  pending: PendingAction[]; presence: { atHome: boolean | null; at: number } | null
}
export type ChatReply = { reply: string; tools: ToolUse[]; provider: string; model: string; reasoning?: string; thinking?: 'low' | 'high'; pending?: PendingAction[] }
export type Trip = {
  error?: string; from: string; to: string; event: { title: string; start: string } | null
  driveMinutes: number; distanceKm: number; via: string; leaveBy: string | null; leaveInMinutes: number | null; mapsUrl: string
}
export type Connection = { ready: boolean; detail?: string }
export type Connections = Record<'gemini' | 'muse' | 'google' | 'spotify' | 'maps' | 'tavily' | 'twilio' | 'instagram' | 'webhooks' | 'location' | 'push', Connection>

const userKey = 'aarvis.user.v1'

export function agentUserHeader(): Record<string, string> {
  try {
    const id = localStorage.getItem(userKey)
    return id ? { 'X-Aarvis-User': id } : {}
  } catch {
    return {}
  }
}

export function setAgentUser(id: string) {
  try { localStorage.setItem(userKey, id) } catch { /* private mode: the owner profile is used */ }
}

export function createAgentApi(token: string) {
  return async function call<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...agentUserHeader() },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(route === '/api/agent/chat' ? 180_000 : 30_000),
    })
    const result = (await response.json().catch(() => ({}))) as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
    return result
  }
}

export const sqlTime = (value: string) => new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)

export function ago(value: string) {
  const minutes = Math.round((Date.now() - sqlTime(value).getTime()) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`
  return `${Math.round(minutes / 1440)}d`
}

export const toolLabels: Record<string, string> = {
  web_search: 'Web', read_web_page: 'Read page', get_weather: 'Weather',
  calendar_list_events: 'Calendar', calendar_find_free_time: 'Free time', calendar_create_event: 'Event added',
  calendar_update_event: 'Event moved', calendar_delete_event: 'Event deleted',
  tasks_list: 'Tasks', tasks_add: 'Task added', tasks_update: 'Tasks updated',
  set_reminder: 'Reminder set', list_reminders: 'Reminders', cancel_reminder: 'Reminder cancelled',
  gmail_search: 'Gmail', gmail_read: 'Read email', gmail_draft: 'Draft saved', gmail_send: 'Email',
  instagram_list_threads: 'Instagram', instagram_read_thread: 'Instagram', instagram_reply: 'Instagram reply',
  plan_trip: 'Route', where_am_i: 'Location',
  spotify_play: 'Spotify', spotify_control: 'Spotify', spotify_now_playing: 'Spotify',
  directions: 'Directions', save_place: 'Place saved', remember: 'Remembered', forget: 'Forgot',
  contact_me: 'Contacted you', pc_screens: 'Screens',
}
