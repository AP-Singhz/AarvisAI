import { useEffect, useState } from 'react'
import './weather.css'

type Status = { configured: boolean; source: string; weather: string; routes: string }

export default function GoogleMapsSetup({ token, onSaved }: { token: string; onSaved: () => void }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [key, setKey] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  async function api<T,>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    })
    const result = await response.json() as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Google setup failed (${response.status}).`)
    return result
  }
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/platform/status', { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(async (response) => { if (!response.ok) throw new Error('Google setup status is unavailable.'); return response.json() as Promise<Status> })
      .then(setStatus, (error: unknown) => { if (!controller.signal.aborted) setNote(error instanceof Error ? error.message : 'Google setup status is unavailable.') })
    return () => controller.abort()
  }, [token])
  async function save(apiKey: string) {
    setBusy(true)
    setNote('')
    try {
      const next = await api<Status>('/api/platform/configure', { apiKey })
      setStatus(next)
      setKey('')
      setNote(!apiKey && next.configured ? 'Saved key removed. The environment key is still active; edit .env and restart to remove that key.' : next.configured ? 'Key saved on your PC. Google weather is selected. Test access below; no restart is needed.' : 'Saved key removed. Open-Meteo forecast and Google Maps links remain available.')
      onSaved()
    } catch (error) { setNote(error instanceof Error ? error.message : 'Could not save the key.') }
    finally { setBusy(false) }
  }
  async function test() {
    setBusy(true)
    setNote('')
    try {
      const result = await api<{ forecastDays: number }>('/api/platform/test', {})
      setNote(`Google Weather verified: ${result.forecastDays} forecast days. Routes access is verified when you request a journey with a starting point.`)
      onSaved()
    } catch (error) { setNote(error instanceof Error ? error.message : 'Google access test failed.') }
    finally { setBusy(false) }
  }
  return <section className="google-maps-setup" aria-label="Google Maps Platform setup">
    <h3>Google Weather &amp; driving ETAs</h3>
    <p>One server-side key, saved once for desktop and phone. Calendar/Gmail sign-in does not include Weather or Routes access.</p>
    <ol>
      <li><a href="https://console.cloud.google.com/google/maps-apis/overview" target="_blank" rel="noopener noreferrer">Open Google Maps Platform</a>. Choose a project and enable billing.</li>
      <li>Enable <strong>Weather API</strong> and <strong>Routes API</strong>. Create a server-side API key restricted to these APIs. Set quotas and billing alerts in Google Cloud.</li>
      <li>Save the key below. Forecast requests and explicit ETA checks may incur Google charges; Aarvis does not enable billing or purchase anything for you.</li>
    </ol>
    <p className="setup-state">{status?.configured ? 'Key configured · Google selected (access must be verified)' : 'No Maps key · Open-Meteo forecast + Maps links active'}</p>
    <form onSubmit={(event) => { event.preventDefault(); void save(key.trim()) }}>
      <label>Google Maps Platform API key<input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} placeholder="Paste your restricted server-side key" maxLength={200} /></label>
      <div className="local-actions"><button type="submit" disabled={busy || !key.trim()}>Save key once</button><button type="button" disabled={busy || !status?.configured} onClick={() => void test()}>Test Google Weather</button>{status?.source === 'saved' && <button type="button" disabled={busy} onClick={() => void save('')}>Remove saved key</button>}</div>
    </form>
    {note && <p role="status" className="widget-warning">{note}</p>}
  </section>
}
