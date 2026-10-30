import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AgentSettings, KeyStatus, Overview, Profile } from './api'

type Api = <T>(route: string, body?: unknown) => Promise<T>
type IgSetup = { callbackUrl: string | null; verifyToken: string | null; status: { configured: boolean; webhooks: boolean } }
const emptyKeys = { gemini: '', tavily: '', metaApiKey: '', twilioSid: '', twilioToken: '', twilioFrom: '', instagramToken: '', metaAppSecret: '' }

export function AgentSettingsPanel({ api, overview, onChange, onClose, onProfile, onReset }: {
  api: Api
  overview: Overview
  onChange: (next: Overview) => void
  onClose: () => void
  onProfile: (id: string) => void
  onReset: () => void
}) {
  const [form, setForm] = useState<AgentSettings>(overview.settings)
  const [keys, setKeys] = useState({ ...emptyKeys, publicUrl: overview.keys.publicUrl })
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState('')
  const [newProfile, setNewProfile] = useState('')
  const [igSetup, setIgSetup] = useState<IgSetup | null>(null)
  const isOwner = overview.user.role === 'owner'

  useEffect(() => {
    if (isOwner) api<IgSetup>('/api/instagram/setup').then(setIgSetup).catch(() => undefined)
  }, [api, isOwner, overview.keys])

  async function run(label: string, action: () => Promise<string | void>) {
    setBusy(label)
    setStatus('')
    try {
      const message = await action()
      setStatus(message || 'Saved.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Something went wrong.')
    } finally {
      setBusy('')
    }
  }

  const saveSettings = (event: FormEvent) => {
    event.preventDefault()
    void run('settings', async () => {
      const result = await api<{ settings: AgentSettings }>('/api/settings', { settings: form })
      setForm(result.settings)
      onChange({ ...overview, settings: result.settings })
      return 'Preferences saved.'
    })
  }

  const saveKeys = (event: FormEvent) => {
    event.preventDefault()
    const changed = Object.fromEntries(Object.entries(keys).filter(([name, value]) => value.trim() || (name === 'publicUrl' && value !== overview.keys.publicUrl)))
    if (!Object.keys(changed).length) { setStatus('Nothing to save. Paste a key first.'); return }
    void run('keys', async () => {
      const result = await api<KeyStatus>('/api/keys', changed)
      setKeys({ ...emptyKeys, publicUrl: result.publicUrl })
      onChange({ ...overview, keys: result })
      return 'Keys encrypted and saved on this PC.'
    })
  }

  const saveMuseMode = (mode: string) => void run('muse', async () => {
    const result = await api<KeyStatus>('/api/keys', { museMode: mode })
    onChange({ ...overview, keys: result })
    return mode === 'contributor' ? 'Muse Contributor mode: much cheaper, and Meta may train on what Aarvis sends it.' : 'Muse Standard mode: your data is not used for training.'
  })

  const claimTwilio = () => void run('claim', async () => {
    const result = await api<{ number: string; keys: KeyStatus }>('/api/twilio/claim', {})
    onChange({ ...overview, keys: result.keys })
    return `Your Aarvis number is ${result.number}. Calls and texts are ready. Text it anything and Aarvis will answer.`
  })

  const testInstagram = () => void run('instagram', async () => {
    const result = await api<{ username: string; synced: number; threads: number }>('/api/instagram/test', {})
    return `Connected as @${result.username}. ${result.threads} conversation(s) loaded.`
  })

  const copy = (text: string) => { void navigator.clipboard?.writeText(text); setStatus('Copied.') }

  const clearKey = (...names: string[]) => void run(`clear-${names[0]}`, async () => {
    const result = await api<KeyStatus>('/api/keys', Object.fromEntries(names.map((name) => [name, ''])))
    onChange({ ...overview, keys: result })
    return 'Key removed.'
  })

  const testContact = (channel: 'push' | 'sms' | 'call') => void run(`test-${channel}`, async () => {
    const { result } = await api<{ result: { note?: string; status?: string; to?: string } }>('/api/agent/test-contact', { channel })
    return result.note ?? `${channel === 'call' ? 'Calling' : 'Texting'} ${result.to ?? 'you'} (${result.status ?? 'queued'}).`
  })

  const profileAction = (body: Record<string, string>) => void run('profile', async () => {
    const { users } = await api<{ users: Profile[] }>('/api/users', body)
    onChange({ ...overview, users })
    setNewProfile('')
    return 'Profiles updated.'
  })

  const set = <K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) => setForm((current) => ({ ...current, [key]: value }))
  const k = overview.keys

  return (
    <div className="cc-drawer-backdrop" onClick={onClose}>
      <aside className="cc-drawer" onClick={(event) => event.stopPropagation()} aria-label="Agent settings">
        <header className="cc-drawer-head">
          <h2>Agent settings</h2>
          <button type="button" className="cc-button" onClick={onClose}>Close</button>
        </header>
        {status && <p className="cc-status" role="status">{status}</p>}

        {isOwner && (
          <form className="cc-section" onSubmit={saveKeys}>
            <h3>Brain & keys <small>encrypted on this PC (AES-256 + Windows DPAPI)</small></h3>
            <KeyRow label="Gemini API key (free)" ok={k.gemini} detail={k.gemini ? k.geminiModel : 'Not set: using local ' + k.ollama} onClear={() => clearKey('gemini')}>
              <input type="password" value={keys.gemini} onChange={(event) => setKeys({ ...keys, gemini: event.target.value })} placeholder="AIza… or AQ.…" autoComplete="off" />
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Get a free key →</a>
            </KeyRow>
            <KeyRow label="Tavily search key (optional, 1,000 free/mo)" ok={k.tavily} detail={k.tavily ? 'Better web answers' : 'Using free news + Wikipedia search'} onClear={() => clearKey('tavily')}>
              <input type="password" value={keys.tavily} onChange={(event) => setKeys({ ...keys, tavily: event.target.value })} placeholder="tvly-…" autoComplete="off" />
              <a href="https://app.tavily.com" target="_blank" rel="noreferrer">Get a key →</a>
            </KeyRow>
            <KeyRow label="Muse by Meta (optional, pay-as-you-go)" ok={Boolean(k.muse?.configured)} detail={k.muse?.configured ? `${k.muse.model}` : 'Stronger planner for deep thinking'} onClear={() => clearKey('metaApiKey')}>
              <input type="password" value={keys.metaApiKey} onChange={(event) => setKeys({ ...keys, metaApiKey: event.target.value })} placeholder="LLM_…" autoComplete="off" />
              <select className="cc-select" value={k.muse?.mode ?? 'standard'} disabled={Boolean(busy)} onChange={(event) => saveMuseMode(event.target.value)}>
                <option value="standard">Standard: private, ~1–2¢ per request</option>
                <option value="contributor">Contributor: ~12× cheaper, Meta may train on your data</option>
              </select>
              <a href="https://dev.meta.ai" target="_blank" rel="noreferrer">Get a key →</a>
            </KeyRow>
            <KeyRow label="Twilio (calls & texts)" ok={k.twilio.configured} detail={k.twilio.configured ? `Calling from ${k.twilio.from}` : k.twilio.linked ? 'Account linked. Verify your cell, then press Claim' : 'Needed for phone calls and SMS'} onClear={() => clearKey('twilioSid', 'twilioToken', 'twilioFrom')}>
              <input value={keys.twilioSid} onChange={(event) => setKeys({ ...keys, twilioSid: event.target.value })} placeholder="Account SID (AC…)" autoComplete="off" />
              <input type="password" value={keys.twilioToken} onChange={(event) => setKeys({ ...keys, twilioToken: event.target.value })} placeholder="Auth token" autoComplete="off" />
              <input value={keys.twilioFrom} onChange={(event) => setKeys({ ...keys, twilioFrom: event.target.value })} placeholder="Twilio number (or leave blank and press Claim)" autoComplete="off" />
              <div className="cc-row">
                <button type="button" className="cc-button" disabled={Boolean(busy)} onClick={claimTwilio}>{busy === 'claim' ? 'Claiming…' : k.twilio.configured ? 'Re-link number' : 'Claim my Twilio number'}</button>
                <a href="https://console.twilio.com/us1/develop/phone-numbers/manage/verified" target="_blank" rel="noreferrer">Verify your cell (trial) →</a>
              </div>
            </KeyRow>
            <KeyRow label="Instagram DMs (Creator/Business)" ok={k.instagram.configured} detail={k.instagram.configured ? (k.instagram.webhooks ? 'Live: DMs arrive instantly' : 'Checking every 5 min (add app secret for instant)') : 'Read & reply to DMs, catch bookings'} onClear={() => clearKey('instagramToken', 'metaAppSecret')}>
              <input type="password" value={keys.instagramToken} onChange={(event) => setKeys({ ...keys, instagramToken: event.target.value })} placeholder="Instagram access token (IGAA…)" autoComplete="off" />
              <input type="password" value={keys.metaAppSecret} onChange={(event) => setKeys({ ...keys, metaAppSecret: event.target.value })} placeholder="Meta app secret (32 characters)" autoComplete="off" />
              {igSetup?.callbackUrl && igSetup.verifyToken && (
                <div className="cc-copy">
                  <span>Webhook callback URL</span><button type="button" onClick={() => copy(igSetup.callbackUrl ?? '')}>{igSetup.callbackUrl}</button>
                  <span>Verify token</span><button type="button" onClick={() => copy(igSetup.verifyToken ?? '')}>{igSetup.verifyToken}</button>
                </div>
              )}
              <div className="cc-row">
                {k.instagram.configured && <button type="button" className="cc-button" disabled={Boolean(busy)} onClick={testInstagram}>{busy === 'instagram' ? 'Testing…' : 'Test connection'}</button>}
                <a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noreferrer">Create Meta app →</a>
              </div>
            </KeyRow>
            <KeyRow label="Public webhooks (Tailscale Funnel)" ok={Boolean(k.publicUrl)} detail={k.publicUrl ? 'Only /hooks is public, every request is signature-checked' : 'Needed for texting Aarvis and instant Instagram DMs'}>
              <input value={keys.publicUrl} onChange={(event) => setKeys({ ...keys, publicUrl: event.target.value })} placeholder="https://your-pc.tailnet.ts.net:8443" autoComplete="off" />
            </KeyRow>
            <button type="submit" className="cc-button primary" disabled={busy === 'keys'}>{busy === 'keys' ? 'Saving…' : 'Save keys'}</button>
          </form>
        )}

        <form className="cc-section" onSubmit={saveSettings}>
          <h3>You</h3>
          <label>Name Aarvis calls you<input value={form.displayName} onChange={(event) => set('displayName', event.target.value)} /></label>
          <label>Your phone number (for calls & texts)<input value={form.phoneNumber} onChange={(event) => set('phoneNumber', event.target.value)} placeholder="+1 416 555 0123" /></label>
          <label>Personality<textarea rows={2} value={form.persona} onChange={(event) => set('persona', event.target.value)} placeholder="e.g. Witty British butler. Keep it short." /></label>

          <h3>Thinking</h3>
          <label>How hard should Aarvis think?
            <select className="cc-select" value={form.thinking} onChange={(event) => set('thinking', event.target.value as AgentSettings['thinking'])}>
              <option value="auto">Auto: reason step by step for plans, fast for quick questions</option>
              <option value="deep">Always deep: plan before acting (slower)</option>
              <option value="fast">Always fast</option>
            </select>
          </label>
          <label className="cc-check"><input type="checkbox" checked={form.confirmSends} onChange={(event) => set('confirmSends', event.target.checked)} /> Show me a Send button before any email or DM goes out</label>
          {overview.keys.muse?.configured && (
            <label>When should Aarvis use Muse (Meta)?
              <select className="cc-select" value={form.museRole} onChange={(event) => set('museRole', event.target.value as AgentSettings['museRole'])}>
                <option value="deep">Deep planning only: Gemini for quick stuff (cheapest)</option>
                <option value="primary">Always: Muse first, Gemini as backup</option>
                <option value="backup">Only when Gemini is busy or down</option>
                <option value="off">Never</option>
              </select>
            </label>
          )}

          <h3>Location</h3>
          <label>Home address<input value={form.homeAddress} onChange={(event) => set('homeAddress', event.target.value)} placeholder="25 Example St, Toronto, ON" /></label>
          <label className="cc-check"><input type="checkbox" checked={form.leaveAlerts} onChange={(event) => set('leaveAlerts', event.target.checked)} /> Tell me when to leave for events (live traffic) and send the route when I head out</label>
          <label className="cc-check"><input type="checkbox" checked={form.shareLocation} onChange={(event) => set('shareLocation', event.target.checked)} /> Use my phone's location while Aarvis is open</label>

          <h3>Alerts</h3>
          <label className="cc-check"><input type="checkbox" checked={form.watchGmail} onChange={(event) => set('watchGmail', event.target.checked)} /> Watch Gmail for booking requests and important email</label>
          <label className="cc-check"><input type="checkbox" checked={form.watchInstagram} onChange={(event) => set('watchInstagram', event.target.checked)} /> Watch Instagram DMs for booking requests</label>
          <label className="cc-check"><input type="checkbox" checked={form.callForBookings} onChange={(event) => set('callForBookings', event.target.checked)} /> Phone-call me for DJ / booking requests</label>
          <label className="cc-check"><input type="checkbox" checked={form.callForEvents} onChange={(event) => set('callForEvents', event.target.checked)} /> Phone-call me before calendar events</label>
          <label>Alert me this many minutes before events (0 = off)<input type="number" min={0} max={240} value={form.eventAlertMinutes} onChange={(event) => set('eventAlertMinutes', Number(event.target.value))} /></label>
          <label>What counts as important? (plain English)<textarea rows={3} value={form.alertRules} onChange={(event) => set('alertRules', event.target.value)} placeholder="e.g. Anyone asking me to DJ, venue owners, anything from Simran. Ignore newsletters." /></label>

          <h3>Morning briefing</h3>
          <label className="cc-check"><input type="checkbox" checked={form.briefingEnabled} onChange={(event) => set('briefingEnabled', event.target.checked)} /> Send me a daily briefing (weather, calendar, tasks, requests)</label>
          <label>Time<input type="time" value={form.morningBriefing} onChange={(event) => set('morningBriefing', event.target.value)} /></label>

          <button type="submit" className="cc-button primary" disabled={busy === 'settings'}>{busy === 'settings' ? 'Saving…' : 'Save preferences'}</button>
        </form>

        <section className="cc-section">
          <h3>Test it</h3>
          <div className="cc-row">
            <button type="button" className="cc-button" disabled={Boolean(busy)} onClick={() => testContact('push')}>Test notification</button>
            <button type="button" className="cc-button" disabled={Boolean(busy) || !k.twilio.configured} onClick={() => testContact('sms')}>Test text</button>
            <button type="button" className="cc-button" disabled={Boolean(busy) || !k.twilio.configured} onClick={() => testContact('call')}>Test call</button>
          </div>
          {!k.twilio.configured && <p className="cc-muted">Add Twilio above and your phone number to enable calls and texts. Trial accounts can only call numbers you verify in Twilio.</p>}
        </section>

        <section className="cc-section">
          <h3>Memories <small>{overview.memories.length}</small></h3>
          {!overview.memories.length && <p className="cc-muted">Nothing yet. Aarvis saves facts when you tell it things worth remembering.</p>}
          <ul className="cc-list">
            {overview.memories.map((memory) => (
              <li key={memory.id}>
                <span>{memory.fact}</span>
                <button type="button" aria-label="Forget" onClick={() => void run('memory', async () => {
                  const { memories } = await api<{ memories: Overview['memories'] }>('/api/memories/remove', { id: memory.id })
                  onChange({ ...overview, memories })
                  return 'Forgotten.'
                })}>✕</button>
              </li>
            ))}
          </ul>
          <button type="button" className="cc-button" onClick={() => void run('reset', async () => { await api('/api/agent/reset', {}); onReset(); return 'Conversation cleared. Memories are kept.' })}>Clear conversation</button>
        </section>

        <section className="cc-section">
          <h3>Profiles</h3>
          <p className="cc-muted">Each profile has its own chat, memories, reminders, alerts and dashboard. Google, Spotify and keys are shared from the main account.</p>
          <ul className="cc-list">
            {overview.users.map((user) => (
              <li key={user.id}>
                <span>{user.name}{user.role === 'owner' ? ' · main' : ''}{user.id === overview.user.id ? ' · active' : ''}</span>
                {user.id !== overview.user.id && <button type="button" onClick={() => onProfile(user.id)}>Switch</button>}
                {user.role !== 'owner' && isOwner && <button type="button" aria-label={`Remove ${user.name}`} onClick={() => { if (window.confirm(`Remove ${user.name} and all their data?`)) profileAction({ action: 'remove', id: user.id }) }}>✕</button>}
              </li>
            ))}
          </ul>
          <form className="cc-row" onSubmit={(event) => { event.preventDefault(); if (newProfile.trim()) profileAction({ action: 'create', name: newProfile.trim() }) }}>
            <input value={newProfile} onChange={(event) => setNewProfile(event.target.value)} placeholder="New profile name" />
            <button type="submit" className="cc-button" disabled={!newProfile.trim()}>Add</button>
          </form>
        </section>
      </aside>
    </div>
  )
}

function KeyRow({ label, ok, detail, onClear, children }: { label: string; ok: boolean; detail: string; onClear?: () => void; children: ReactNode }) {
  return (
    <div className="cc-key">
      <div className="cc-key-head">
        <span className={`cc-dot ${ok ? 'on' : 'off'}`} />
        <strong>{label}</strong>
        <small>{detail}</small>
        {ok && onClear && <button type="button" onClick={onClear}>Remove</button>}
      </div>
      <div className="cc-key-inputs">{children}</div>
    </div>
  )
}
