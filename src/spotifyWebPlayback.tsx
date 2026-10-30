import { useEffect, useRef, useState } from 'react'
import { PagedText } from './Pagination'

type DeviceEvent = { device_id: string }
type ErrorEvent = { message: string }
type Player = {
  connect(): Promise<boolean>
  disconnect(): void
  activateElement(): Promise<void>
  addListener(event: 'ready' | 'not_ready', callback: (event: DeviceEvent) => void): boolean
  addListener(event: 'initialization_error' | 'authentication_error' | 'account_error' | 'playback_error', callback: (event: ErrorEvent) => void): boolean
  addListener(event: 'autoplay_failed' | 'player_state_changed', callback: () => void): boolean
}
type SpotifySdk = { Player: new (options: {
  name: string; getOAuthToken: (callback: (token: string) => void) => void; volume: number
}) => Player }

declare global {
  interface Window {
    Spotify?: SpotifySdk
    onSpotifyWebPlaybackSDKReady?: () => void
  }
}

let sdkPromise: Promise<SpotifySdk> | null = null
const playerChoiceKey = 'aarvis.spotify-player-choice.v1'
function loadSdk() {
  if (window.Spotify) return Promise.resolve(window.Spotify)
  if (sdkPromise) return sdkPromise
  sdkPromise = new Promise<SpotifySdk>((resolve, reject) => {
    const script = document.createElement('script')
    const previous = window.onSpotifyWebPlaybackSDKReady
    const timer = window.setTimeout(() => fail('Spotify web player took too long to load. Check your connection or content blockers.'), 20_000)
    const fail = (message: string) => {
      window.clearTimeout(timer)
      script.remove()
      sdkPromise = null
      reject(new Error(message))
    }
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timer)
      previous?.()
      if (window.Spotify) resolve(window.Spotify)
      else fail('Spotify SDK did not initialize.')
    }
    script.src = 'https://sdk.scdn.co/spotify-player.js'
    script.onerror = () => fail('Could not load Spotify web playback. Check your connection or content blockers.')
    document.head.appendChild(script)
  })
  return sdkPromise
}

export function useSpotifyWebPlayback(token: string, connected: boolean, where: 'pc' | 'phone') {
  const [deviceId, setDeviceId] = useState('')
  const [status, setStatus] = useState('Enable the web player to listen directly inside Aarvis.')
  const [connecting, setConnecting] = useState(false)
  const [external, setExternal] = useState(false)
  const player = useRef<Player | null>(null)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const generation = useRef(0)
  const connectingRef = useRef(false)
  const readyTimer = useRef<number | undefined>(undefined)

  async function request<T,>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${tokenRef.current}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    })
    const result = await response.json() as T & { error?: string }
    if (!response.ok) throw new Error(result.error ?? `Spotify request failed (${response.status}).`)
    return result
  }

  useEffect(() => {
    return () => {
      generation.current += 1
      connectingRef.current = false
      window.clearTimeout(readyTimer.current)
      player.current?.disconnect()
      player.current = null
      setDeviceId('')
      setConnecting(false)
    }
  }, [token, connected])

  useEffect(() => {
    if (!token || !connected) return
    try {
      const choice = localStorage.getItem(playerChoiceKey)
      // Default to the in-app player so Spotify works without a setup step.
      if (choice === 'web' || choice === null) void enable()
      if (choice === 'external') {
        setExternal(true)
        setStatus('Remembered Spotify app fallback. Playback still starts only when you ask.')
      }
    } catch (failure) {
      console.error('Could not restore Spotify playback preference.', failure)
      setStatus('Could not restore the playback preference. Enable the web player or choose the app fallback manually.')
    }
  }, [token, connected])

  function rememberPlayer(choice: 'web' | 'external') {
    try { localStorage.setItem(playerChoiceKey, choice) }
    catch (failure) {
      console.error('Could not save Spotify playback preference.', failure)
      setStatus('The player is selected, but this browser could not save the choice for next time.')
    }
  }

  async function enable() {
    if (connectingRef.current) return
    connectingRef.current = true
    const attempt = ++generation.current
    setConnecting(true)
    setStatus('Connecting Spotify web playback...')
    setExternal(false)
    try {
      if (!window.isSecureContext || !navigator.requestMediaKeySystemAccess) {
        throw new Error('This browser does not support protected audio here. Use HTTPS and a DRM-enabled browser, or choose the Spotify app fallback.')
      }
      const { accessToken } = await request<{ accessToken: string }>('/api/spotify/web-token')
      const sdk = await loadSdk()
      if (attempt !== generation.current) return
      player.current?.disconnect()
      setDeviceId('')
      let firstToken: string | null = accessToken
      const instance = new sdk.Player({
        name: where === 'pc' ? 'Aarvis Desktop' : 'Aarvis Phone',
        volume: 0.7,
        getOAuthToken: (callback) => {
          if (firstToken) { callback(firstToken); firstToken = null; return }
          void request<{ accessToken: string }>('/api/spotify/web-token').then(
            (result) => { if (attempt === generation.current) callback(result.accessToken) },
            (failure: unknown) => {
              if (attempt === generation.current) {
                setDeviceId('')
                setStatus(failure instanceof Error ? failure.message : 'Spotify authentication failed.')
              }
            },
          )
        },
      })
      player.current = instance
      readyTimer.current = window.setTimeout(() => {
        if (attempt !== generation.current) return
        generation.current += 1
        instance.disconnect()
        player.current = null
        setDeviceId('')
        setConnecting(false)
        connectingRef.current = false
        setStatus('Spotify did not register the web player in time. Reconnect Spotify, check DRM/content blockers, or use the app fallback.')
      }, 20_000)
      instance.addListener('ready', ({ device_id }) => {
        if (attempt !== generation.current) return
        window.clearTimeout(readyTimer.current)
        setDeviceId(device_id)
        setStatus('Web player ready. Press Play or choose a song; audio stays inside Aarvis.')
        rememberPlayer('web')
        setConnecting(false)
        connectingRef.current = false
      })
      instance.addListener('not_ready', () => {
        if (attempt !== generation.current) return
        window.clearTimeout(readyTimer.current)
        setConnecting(false)
        connectingRef.current = false
        setDeviceId('')
        setStatus('Web player disconnected. Enable it again or select another device.')
      })
      for (const event of ['initialization_error', 'authentication_error', 'account_error', 'playback_error'] as const) {
        instance.addListener(event, ({ message }) => {
          if (attempt !== generation.current) return
          window.clearTimeout(readyTimer.current)
          setStatus(`Spotify web playback: ${message} Premium, DRM support and web playback authorization are required.`)
          setConnecting(false)
          connectingRef.current = false
          if (event !== 'playback_error') setDeviceId('')
        })
      }
      instance.addListener('autoplay_failed', () => {
        if (attempt === generation.current) setStatus('Browser blocked audio. Tap Play again to activate playback (required on some iPhones).')
      })
      // Creating a player never transfers playback or starts music.
      if (!await instance.connect()) throw new Error('Spotify could not connect its web player. Try reconnecting Spotify or use the app fallback.')
      if (attempt !== generation.current) instance.disconnect()
    } catch (failure) {
      if (attempt !== generation.current) return
      window.clearTimeout(readyTimer.current)
      player.current?.disconnect()
      player.current = null
      setDeviceId('')
      setStatus(failure instanceof Error ? failure.message : 'Spotify web player failed.')
      setConnecting(false)
      connectingRef.current = false
    }
  }

  function activate() {
    if (external) return undefined
    if (!deviceId || !player.current) throw new Error('Enable the Aarvis web player first, then press Play. Or explicitly select the Spotify app fallback.')
    void player.current.activateElement().catch((failure: unknown) => {
      setStatus(failure instanceof Error ? failure.message : 'Tap Play again to allow audio.')
    })
    return deviceId
  }

  async function reconnect() {
    try {
      const result = await request<{ url: string }>('/api/spotify/start', {})
      window.location.assign(result.url)
    } catch (failure) {
      setStatus(failure instanceof Error ? failure.message : 'Could not reconnect Spotify.')
    }
  }

  return { deviceId, status, connecting, external, activate, enable, reconnect,
    useExternal: () => {
      generation.current += 1
      window.clearTimeout(readyTimer.current)
      player.current?.disconnect()
      player.current = null
      connectingRef.current = false
      setConnecting(false)
      setDeviceId('')
      setExternal(true)
      setStatus('Spotify app fallback selected. Playback uses a Spotify device, not this page.')
      rememberPlayer('external')
    } }
}

export type WebPlayback = ReturnType<typeof useSpotifyWebPlayback>

export function WebPlaybackSetup({ web, compact = false }: { web: WebPlayback; compact?: boolean }) {
  const controls = <>
    <button type="button" disabled={web.connecting} onClick={() => void web.enable()}>{web.connecting ? 'Connecting...' : web.deviceId ? 'Reconnect web player' : 'Enable in-app web player'}</button>
    <button type="button" onClick={() => void web.reconnect()}>Authorize / reconnect Spotify</button>
    <button type="button" onClick={web.useExternal}>Use Spotify app instead</button>
  </>
  if (compact) return <div className="web-playback-setup">
    <PagedText key={web.status} text={web.status} size={220} />
    <div className="local-actions">{controls}</div>
    <p>Premium and browser DRM required. On iPhone, tap Play again if needed. No automatic playback.</p>
  </div>
  return (
    <div className="web-playback-setup">
      <p role="status">{web.status}</p>
      <details open={!web.deviceId}>
        <summary>{web.deviceId ? 'In-app player setup options' : 'Set up in-app Spotify playback'}</summary>
        {controls}
        <p>Spotify Premium required. iPhone may need another tap on Play. If DRM or playback is unsupported, select a device below or use the Spotify app fallback. No music starts automatically.</p>
      </details>
    </div>
  )
}
