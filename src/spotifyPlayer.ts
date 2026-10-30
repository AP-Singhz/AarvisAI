import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { WebPlayback } from './spotifyWebPlayback'

export type Api = <T>(route: string, body?: unknown, timeoutMs?: number) => Promise<T>
export type Where = 'phone' | 'pc'

export type Now = {
  active: boolean
  isPlaying: boolean
  track?: { name: string; artists: string; album: string; image: string; durationMs: number; uri?: string }
  progressMs?: number
  shuffle?: boolean
  device?: { id: string; name: string; type: string } | null
}
export type Device = { id: string; name: string; type: string; active: boolean }
export type Track = { uri: string; name: string; artists: string; image: string }

export const clock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const isPhoneDevice = (device: Device) => /smartphone/i.test(device.type)
const isPcDevice = (device: Device) => !/^Aarvis /i.test(device.name) && (/computer/i.test(device.type) || /web player/i.test(device.name))

// One player brain for both surfaces. `where` is the device Jarvis is being used on: the phone app plays on the
// iPhone and the PC app plays on the PC, unless a different device is picked on purpose.
export function useSpotifyPlayer({ api, where, connected, visible, web }: { api: Api; where: Where; connected: boolean; visible: boolean; web: WebPlayback }) {
  const [now, setNow] = useState<Now | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [actionError, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const error = actionError || refreshError
  const [progress, setProgress] = useState(0)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Track[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [working, setWorking] = useState(false)
  // null means "this surface's own device"; a device id is only set when another device is picked on purpose.
  const [target, setTarget] = useState<string | null>(null)
  const [pending, setPending] = useState<Track | null>(null)
  const syncedAt = useRef(0)

  const own = web.deviceId
    ? devices.find((device) => device.id === web.deviceId) ?? { id: web.deviceId, name: where === 'pc' ? 'Aarvis Desktop' : 'Aarvis Phone', type: 'Computer', active: false }
    : web.external ? devices.find(where === 'phone' ? isPhoneDevice : isPcDevice) ?? null : null
  const source = target ? devices.find((device) => device.id === target) ?? null : own
  const apiRef = useRef(api)
  apiRef.current = api

  useEffect(() => { setTarget(null); setPending(null) }, [web.deviceId, web.external])

  const refresh = useCallback(async () => {
    try {
      const [state, list] = await Promise.all([
        apiRef.current<Now>('/api/spotify/now', undefined, 8000),
        apiRef.current<{ devices: Device[] }>('/api/spotify/devices', undefined, 8000),
      ])
      setNow(state)
      setDevices(list.devices)
      setProgress(state.progressMs ?? 0)
      syncedAt.current = Date.now()
      setRefreshError('')
    } catch (failure) {
      setRefreshError(failure instanceof Error ? failure.message : 'Could not reach Spotify.')
    }
  }, [])

  useEffect(() => {
    if (!connected || !visible) return
    void refresh()
    // Spotify bans apps that poll too fast, so check gently and back way off while it reports a problem.
    const poll = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, refreshError ? 60_000 : 8000)
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connected, visible, refresh, Boolean(refreshError)])

  useEffect(() => {
    if (!now?.isPlaying) return
    const tick = window.setInterval(() => {
      setProgress((now.progressMs ?? 0) + (Date.now() - syncedAt.current))
    }, 500)
    return () => window.clearInterval(tick)
  }, [now])

  async function run(action: () => Promise<unknown>) {
    setWorking(true)
    try {
      await action()
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Spotify request failed.')
    } finally {
      setWorking(false)
    }
    window.setTimeout(() => void refresh(), 600)
  }

  const playbackOptions = () => ({ where, deviceId: target && target !== web.deviceId ? target : web.activate() })

  const control = (action: 'pause' | 'resume' | 'next' | 'previous') =>
    run(() => api('/api/spotify/control', { action, ...playbackOptions() }))

  const shuffle = () => run(() => api('/api/spotify/shuffle', { on: !now?.shuffle, ...playbackOptions() }))

  const chooseDevice = (device: Device) => run(async () => {
    if (device.id === web.deviceId) web.activate()
    await api('/api/spotify/transfer', { deviceId: device.id, play: Boolean(now?.isPlaying) })
    setTarget(device.id === own?.id ? null : device.id)
  })

  async function search(event: FormEvent) {
    event.preventDefault()
    const q = query.trim()
    if (!q) return
    setSearching(true)
    try {
      const found = await api<{ tracks: Track[] }>(`/api/spotify/search?q=${encodeURIComponent(q)}`, undefined, 15_000)
      setResults(found.tracks)
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Search failed.')
    } finally {
      setSearching(false)
    }
  }

  async function playTrack(track: Track) {
    setWorking(true)
    try {
      await api('/api/spotify/play-uri', { uri: track.uri, ...playbackOptions() }, 60_000)
      setResults(null)
      setQuery('')
      setPending(null)
      setError('')
    } catch (failure) {
      // The iPhone is only listed while its Spotify app is running, so the song waits and starts once it appears.
      if (web.external && where === 'phone' && (failure as { status?: number }).status === 409) {
        setPending(track)
        setResults(null)
        setError('')
      } else {
        setError(failure instanceof Error ? failure.message : 'Spotify request failed.')
      }
    } finally {
      setWorking(false)
    }
    window.setTimeout(() => void refresh(), 800)
  }

  useEffect(() => {
    if (!pending || (!own && !target)) return
    const track = pending
    setPending(null)
    void run(() => api('/api/spotify/play-uri', { uri: track.uri, ...playbackOptions() }))
  }, [pending, own, target])

  return {
    now: source && now?.device?.id === source.id ? now : null,
    heard: now?.track,
    devices, error, progress, query, setQuery, results, searching, working, target, pending, own, source,
    refresh, control, shuffle, chooseDevice, search, playTrack, clearResults: () => setResults(null),
  }
}
