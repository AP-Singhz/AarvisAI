import { useCallback, useEffect, useRef, useState } from 'react'
import './localContext.css'

type Coordinates = { latitude: number; longitude: number }
export type ForecastDay = { date: string; high: number; low: number; rainChance: number; description: string; code: number | string }
type Weather = {
  temperature: number; feelsLike: number; description: string; windKmh: number
  high: number; low: number; rainChance: number; date: string; time: string; timezone: string
  fetchedAt: string; provider: string; daily: ForecastDay[]
}
export type LocalContext = Coordinates & {
  source: 'device' | 'home' | 'default'; label: string; mapsUrl: string
  weather: Weather | null; weatherError: string
  providerNotice?: string
}

export async function enableNotifications(token: string) {
  if (!window.isSecureContext || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Notifications need a supported browser and HTTPS. On iPhone, install Aarvis with Add to Home Screen first.')
  }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Notifications were not allowed. Change Aarvis permissions in browser settings to retry.')
  const registration = await navigator.serviceWorker.register('/aarvis-sw.js')
  let timer: number | undefined
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Notifications are not ready. Reload and retry.')), 8000)
      }),
    ])
  } finally {
    window.clearTimeout(timer)
  }
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const info = await fetch('/api/push/info', { headers, signal: AbortSignal.timeout(10_000) })
  if (!info.ok) throw new Error(`Notification setup failed (${info.status}).`)
  const { publicKey }: { publicKey: string } = await info.json()
  const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(publicKey.length / 4) * 4, '='))
  const key = Uint8Array.from(raw, (character) => character.charCodeAt(0))
  const subscription = await registration.pushManager.getSubscription()
    ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  const response = await fetch('/api/push/subscribe', {
    method: 'POST', headers, body: JSON.stringify({ subscription: subscription.toJSON() }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Could not save notification subscription (${response.status}). Retry setup.`)
}

export function useLocalContext(token: string) {
  const [location, setLocation] = useState<Coordinates | null>(null)
  const [locationOn, setLocationOn] = useState(false)
  const [locationNote, setLocationNote] = useState('Not enabled; using Toronto as the GTA default.')
  const [context, setContext] = useState<LocalContext | null>(null)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [visible, setVisible] = useState(document.visibilityState === 'visible')
  const locationRef = useRef(location)
  locationRef.current = location

  useEffect(() => {
    const change = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])

  useEffect(() => {
    if (!navigator.permissions) return
    let active = true
    let permission: PermissionStatus | undefined
    navigator.permissions.query({ name: 'geolocation' }).then((result) => {
      if (!active) return
      permission = result
      const update = () => {
        setLocationOn(result.state === 'granted')
        if (result.state === 'denied') {
          setLocation(null)
          setLocationNote('Location blocked. Allow it in browser settings, or keep the Toronto default.')
        }
      }
      update()
      result.onchange = update
    }, (failure: unknown) => {
      console.info('Location permission status is unavailable; use Enable location.', failure)
    })
    return () => { active = false; if (permission) permission.onchange = null }
  }, [])

  useEffect(() => {
    if (!locationOn || !visible) return
    if (!window.isSecureContext || !navigator.geolocation) {
      setLocationNote('Location needs HTTPS or localhost and a browser with geolocation support.')
      return
    }
    const watch = navigator.geolocation.watchPosition((position) => {
      const next = {
        latitude: Number(position.coords.latitude.toFixed(2)),
        longitude: Number(position.coords.longitude.toFixed(2)),
      }
      if (next.latitude !== locationRef.current?.latitude || next.longitude !== locationRef.current?.longitude) setLocation(next)
      setLocationNote(`Location enabled; device accuracy about ${Math.round(position.coords.accuracy)} m. Shared coordinates are rounded.`)
    }, (failure) => {
      setLocation(null)
      setLocationNote(`Location unavailable: ${failure.message}. Using the Toronto default.`)
      if (failure.code === failure.PERMISSION_DENIED) setLocationOn(false)
    }, { enableHighAccuracy: false, maximumAge: 60_000, timeout: 15_000 })
    return () => navigator.geolocation.clearWatch(watch)
  }, [locationOn, visible, refreshKey])

  useEffect(() => {
    if (!visible || !token) return
    const controller = new AbortController()
    async function refresh() {
      try {
        setError('')
        const response = await fetch('/api/local-context', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ location }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        })
        if (!response.ok) throw new Error(`Location/weather request failed (${response.status}).`)
        const data: LocalContext = await response.json()
        if (!controller.signal.aborted) setContext(data)
      } catch (failure) {
        if (!controller.signal.aborted) {
          setContext(null)
          setError(failure instanceof Error ? failure.message : 'Weather could not be loaded.')
        }
      }
    }
    setContext(null)
    void refresh()
    const timer = window.setInterval(() => void refresh(), 600_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [token, location, visible, refreshKey])

  const enableLocation = useCallback(() => {
    setLocationNote('Waiting for location permission or a device position...')
    setLocationOn(true)
    setRefreshKey((key) => key + 1)
  }, [])
  const disableLocation = () => {
    setLocationOn(false)
    setLocation(null)
    setLocationNote('Location stopped for this session; using Toronto. Revoke permanent access in browser settings.')
  }
  return { location, context, error, locationOn, locationNote, enableLocation, disableLocation,
    refresh: () => setRefreshKey((key) => key + 1) }
}

export function LocalSetup({ local, token, onNotificationsEnabled, compact = false }: {
  local: ReturnType<typeof useLocalContext>; token: string; onNotificationsEnabled?: () => void; compact?: boolean
}) {
  const [microphone, setMicrophone] = useState('Not requested')
  const [notifications, setNotifications] = useState('Not requested')
  const [busy, setBusy] = useState(false)
  const [destination, setDestination] = useState('')
  const [section, setSection] = useState('weather')
  const weather = local.context?.weather

  async function requestMicrophone() {
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access needs HTTPS or localhost.')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      setMicrophone('Allowed. Speech recognition may ask separately, especially on iPhone.')
    } catch (failure) {
      setMicrophone(failure instanceof Error ? failure.message : 'Microphone permission failed.')
    }
  }

  async function requestNotifications() {
    try {
      await enableNotifications(token)
      setNotifications('Enabled for this device.')
      onNotificationsEnabled?.()
    } catch (failure) {
      setNotifications(failure instanceof Error ? failure.message : 'Notification setup failed.')
    }
  }

  async function enableAll() {
    setBusy(true)
    local.enableLocation()
    // Both calls begin in this click handler so browsers can use its user activation.
    await Promise.all([requestMicrophone(), requestNotifications()])
    setBusy(false)
  }

  const coordinates = local.location ?? local.context
  const mapsQuery = coordinates ? `${coordinates.latitude},${coordinates.longitude}` : 'Toronto Ontario Canada'
  const directions = new URLSearchParams({ api: '1', destination: destination.trim() })
  if (local.location) directions.set('origin', mapsQuery)

  return (
    <section className="local-setup" aria-label="Location, weather and permissions">
      <h3>GTA weather, Maps &amp; permissions</h3>
      {compact && <div className="view-tabs" role="group" aria-label="Local setup sections">
        {['weather', 'location', 'microphone', 'notifications', 'maps', 'privacy'].map((id) => <button key={id} type="button" aria-pressed={section === id} onClick={() => setSection(id)}>{id.charAt(0).toUpperCase() + id.slice(1)}</button>)}
      </div>}
      <div hidden={compact && section !== 'location'}>
      <p>Enable location, microphone and notifications together on this device. Each browser controls its own prompts; desktop and phone permissions are separate.</p>
      <div className="local-actions">
        <button type="button" disabled={busy || !token} onClick={() => void enableAll()}>{busy ? 'Setting up...' : 'Enable all permissions'}</button>
        <button type="button" onClick={local.enableLocation}>Enable location</button>
        {local.locationOn && <button type="button" onClick={local.disableLocation}>Stop location</button>}
      </div>
      <p role="status">{local.locationNote}</p>
      </div>
      <div hidden={compact && section !== 'privacy'}>
        <p>Location is used only while this app is visible. Rounded coordinates go to your PC and the selected weather provider (Google Weather when configured; Open-Meteo otherwise or as a labeled fallback). GPS history is not saved. Google receives route endpoints when you explicitly check a journey or open a Maps link. Explicitly saved places are separate PC memory.</p>
        <p>Revoke permissions in browser/site settings. Desktop and phone grants are separate. On iPhone, notifications require HTTPS and Add to Home Screen; speech recognition may ask each time.</p>
      </div>
      <details hidden={compact && section !== 'microphone' && section !== 'notifications'} open={compact || undefined}>
        {!compact && <summary>Microphone &amp; notification status</summary>}
        <div hidden={compact && section !== 'microphone'}>
        <p>Microphone: {microphone}</p>
        <button type="button" onClick={() => void requestMicrophone()}>Allow microphone</button>
        <p>Setup releases the microphone immediately. Speech recognition can ask for its own permission, especially on iPhone.</p>
        </div>
        <div hidden={compact && section !== 'notifications'}>
        <p>Notifications: {notifications}</p>
        <button type="button" disabled={!token} onClick={() => void requestNotifications()}>Enable notifications</button>
        <p>On iPhone, notifications require HTTPS and Add to Home Screen. Speech recognition can require additional permission. Manage or revoke permissions in browser/site settings.</p>
        </div>
      </details>
      <div hidden={compact && section !== 'weather'}>
      <p><strong>{local.context?.label ?? (local.location ? 'Your approximate device location' : 'Toronto, GTA default (not detected)')}</strong></p>
      {weather && <div className="local-weather">
        <strong>{Math.round(weather.temperature)} °C · {weather.description}</strong>
        <span>Feels like {Math.round(weather.feelsLike)} °C · Wind {weather.windKmh} km/h</span>
        <span>Today: {Math.round(weather.low)} to {Math.round(weather.high)} °C · Precipitation chance {weather.rainChance}%</span>
        <small>Weather time: {weather.time.replace('T', ' ')} ({weather.timezone}) · <a href={weather.provider === 'Google Weather' ? 'https://maps.google.com/' : 'https://open-meteo.com/'} target="_blank" rel="noopener noreferrer">{weather.provider === 'Google Weather' ? 'Google Maps' : 'Open-Meteo'}</a></small>
      </div>}
      {(local.error || local.context?.weatherError) && <p role="alert">{local.error || local.context?.weatherError}</p>}
      {local.context?.providerNotice && <p role="status">{local.context.providerNotice}</p>}
      {!local.context && !local.error && <p role="status">Loading weather...</p>}
      <div className="local-actions">
        <button type="button" disabled={!token} onClick={local.refresh}>Refresh weather</button>
        <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}`} target="_blank" rel="noopener noreferrer">{local.location ? 'Open location in Google Maps' : 'Open Toronto in Google Maps'}</a>
      </div>
      </div>
      <div hidden={compact && section !== 'maps'}>
      <form onSubmit={(event) => {
        event.preventDefault()
        if (destination.trim()) window.open(`https://www.google.com/maps/dir/?${directions}`, '_blank', 'noopener,noreferrer')
      }}>
        <label>Directions to<input value={destination} onChange={(event) => setDestination(event.target.value)} placeholder="Address or place in the GTA" maxLength={200} /></label>
        <button type="submit" disabled={!destination.trim()}>Open Google Maps directions</button>
      </form>
      </div>
    </section>
  )
}
