import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Pagination, PagedText, usePagination } from './Pagination'

type Place = { name: string; address: string; updatedAt: string }
type Route = { answer: string; mapsUrl?: string; routeNotice?: string; route?: { durationMinutes: number; distanceKm: number; provider: string; checkedAt: string } | null }
export type PlaceReply = Route & { placesChanged?: boolean }

export function usePlaces(token: string, location: { latitude: number; longitude: number } | null) {
  const [places, setPlaces] = useState<Place[]>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const api = useCallback(async <T,>(route: string, body?: unknown): Promise<T> => {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${tokenRef.current}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    const result = await response.json() as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Saved places request failed (${response.status}).`)
    return result
  }, [])

  const refresh = useCallback(async () => {
    try {
      const result = await api<{ places: Place[] }>('/api/places')
      setPlaces(result.places)
      setLoaded(true)
      setError('')
    } catch (failure) {
      setLoaded(false)
      setError(failure instanceof Error ? failure.message : 'Saved places are unavailable.')
    }
  }, [api])

  useEffect(() => {
    if (!token) return
    void refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(onVisible, 30_000)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [token, refresh])

  async function save(name: string, address: string) {
    const result = await api<{ places: Place[] }>('/api/places/save', { name, address })
    setPlaces(result.places)
    setLoaded(true)
    setError('')
  }
  async function remove(name: string) {
    const result = await api<{ places: Place[] }>('/api/places/remove', { name })
    setPlaces(result.places)
    setError('')
  }
  async function command(prompt: string): Promise<PlaceReply | null> {
    // Unrelated task/music commands stay local, including when the PC is unreachable.
    if (!/^(?:please\s+)?(?:remember|save|forget|delete (?:my )?(?:home|work)|remove (?:my )?(?:home|work)|directions|driving directions|navigate|drive|take me|get me|how long|where do I|where(?:'s| is) (?:my )?(?:home|work)|what(?:'s| is) my .+ address|(?:show|list|what are|tell me).*\bplaces\b)/i.test(prompt)) return null
    const { result } = await api<{ result: PlaceReply | null }>('/api/places/command', { prompt, location })
    if (result?.placesChanged) await refresh()
    return result
  }
  return { places, error, loaded, refresh, save, remove, command,
    directions: (destination: string, origin: string) => api<Route>('/api/places/directions', { destination, origin, location }) }
}

export function Places({ memory }: { memory: ReturnType<typeof usePlaces> }) {
  const [tab, setTab] = useState<'saved' | 'edit' | 'directions'>('saved')
  const [name, setName] = useState('home')
  const [address, setAddress] = useState('')
  const [origin, setOrigin] = useState('')
  const [destination, setDestination] = useState('work')
  const [route, setRoute] = useState<Route | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const pagination = usePagination(memory.places, 2)

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setNote('')
    try { await action() } catch (failure) {
      setNote(failure instanceof Error ? failure.message : 'Saved places request failed.')
    } finally { setBusy(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      await memory.save(name, address)
      setNote(`Remembered ${name}. Saved on your PC for both apps.`)
      setAddress('')
      setTab('saved')
    })
  }

  return (
    <section className="panel places-panel" aria-label="Saved places">
      <h2>Places &amp; travel</h2>
      <div className="view-tabs" role="group" aria-label="Places sections">
        {(['saved', 'edit', 'directions'] as const).map((id) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => { setTab(id); setNote('') }}>{id === 'saved' ? 'Saved places' : id === 'edit' ? 'Save / edit' : 'Directions'}</button>)}
      </div>
      {tab === 'saved' && <>
        <p className="panel-description">Only explicitly saved places are remembered. Stored on your PC, shared with both apps. No automatic location history.</p>
        {!memory.loaded && !memory.error && <p>Loading saved places...</p>}
        {memory.loaded && memory.places.length === 0 && <p>No places yet. Save home, work, or any named place.</p>}
        <ul className="saved-places">
          {pagination.items.map((place) => <li key={place.name}>
            <strong>{place.name}</strong><span className="place-address">{place.address}</span>
            <div className="local-actions">
              <button type="button" disabled={busy} onClick={() => { setName(place.name); setAddress(place.address); setTab('edit') }}>Edit</button>
              <button type="button" onClick={() => { setDestination(place.name); setRoute(null); setTab('directions') }}>Directions</button>
              <button type="button" disabled={busy} onClick={() => setDeleting(place.name)}>Forget</button>
            </div>
          </li>)}
        </ul>
        {deleting ? <div role="group" aria-label="Confirm forgetting place">
          <p>Forget {deleting} on both apps?</p>
          <button type="button" disabled={busy} onClick={() => void run(async () => { await memory.remove(deleting); setDeleting(null); setNote('Place forgotten.') })}>Confirm forget</button>
          <button type="button" onClick={() => setDeleting(null)}>Cancel</button>
        </div> : <Pagination {...pagination} label="Saved places pages" />}
        <button type="button" onClick={() => void memory.refresh()}>Refresh places</button>
      </>}
      {tab === 'edit' && <form onSubmit={submit} className="place-form">
        <label>Place name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} placeholder="home, work, gym..." required /></label>
        <label>Address or place<input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={240} placeholder="Street address, city, province" required /></label>
        <p className="panel-description">Saving replaces the same name on both apps. Google receives route endpoints only when you request an ETA or open Maps. You can also say: “Remember my work is at [address].”</p>
        <button type="submit" disabled={busy || !name.trim() || !address.trim()}>Save place</button>
      </form>}
      {tab === 'directions' && <form className="place-form" onSubmit={(event) => {
        event.preventDefault()
        setRoute(null)
        void run(async () => setRoute(await memory.directions(destination, origin)))
      }}>
        <label>From<input value={origin} onChange={(event) => { setOrigin(event.target.value); setRoute(null) }} maxLength={240} placeholder="Current location, or a saved place / address" /></label>
        <label>To<input value={destination} onChange={(event) => { setDestination(event.target.value); setRoute(null) }} maxLength={240} placeholder="work, home or any destination" required /></label>
        <p className="panel-description">Driving by default. Leave From blank for permitted device coordinates. With a Maps Platform key, Google Routes checks current traffic; otherwise use the Maps link. Endpoints are sent to Google when you request an ETA.</p>
        <button type="submit" disabled={busy || !destination.trim()}>{busy ? 'Checking Google…' : 'Check journey'}</button>
        {route && <div role="status"><PagedText key={route.answer} text={route.answer} size={180} /></div>}
        {route?.mapsUrl && <a className="maps-route" href={route.mapsUrl} target="_blank" rel="noopener noreferrer">Open Google Maps for current driving ETA</a>}
      </form>}
      {(memory.error || note) && <p className="places-note" role="status">{note || memory.error}</p>}
    </section>
  )
}
