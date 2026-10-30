import { useState } from 'react'
import type { usePlaces } from './Places'

export default function TravelWidget({ memory, onManage }: { memory: ReturnType<typeof usePlaces>; onManage: () => void }) {
  const [origin, setOrigin] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('Choose Home or Work to check your journey. No automatic route requests.')
  const [url, setUrl] = useState('')
  async function check(destination: string) {
    setBusy(true)
    setUrl('')
    try {
      const result = await memory.directions(destination, origin)
      setMessage(result.route ? `${result.route.durationMinutes} min · ${result.route.distanceKm} km · Google Maps traffic · checked ${new Date(result.route.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : result.routeNotice || result.answer)
      setUrl(result.mapsUrl ?? '')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Journey check failed.') }
    finally { setBusy(false) }
  }
  return <section className="panel travel-widget" aria-label="Home and work travel">
    <header className="widget-heading"><div><p className="eyebrow">GOOGLE MAPS · DRIVE</p><h2>Before you leave</h2></div><button type="button" onClick={onManage}>Places</button></header>
    <div className="travel-controls">
      <select aria-label="Travel starting point" value={origin} onChange={(event) => { setOrigin(event.target.value); setUrl('') }}>
        <option value="">Device location</option>
        {memory.places.map((place) => <option key={place.name} value={place.name}>From {place.name}</option>)}
      </select>
      {['home', 'work'].map((name) => <button key={name} type="button" disabled={busy || !memory.places.some((place) => place.name === name)} onClick={() => void check(name)}>{busy ? '…' : `To ${name}`}</button>)}
    </div>
    <p className="travel-result" role="status">{message}</p>
    {url && <a className="maps-route" href={url} target="_blank" rel="noopener noreferrer">Open Google Maps</a>}
    {(!memory.places.some((place) => place.name === 'home') || !memory.places.some((place) => place.name === 'work')) && <button type="button" className="widget-link" onClick={onManage}>Save home &amp; work once</button>}
  </section>
}
