import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SCOPES = 'user-modify-playback-state user-read-playback-state'

export function createSpotify({ projectRoot, port }) {
  const envPath = path.join(projectRoot, '.env')
  if (existsSync(envPath)) process.loadEnvFile(envPath)

  const clientId = process.env.SPOTIFY_CLIENT_ID ?? ''
  // Spotify only accepts loopback IP literals for http redirect URIs.
  const redirectUri = `http://127.0.0.1:${port}/auth/spotify/callback`
  const tokenDir = path.join(projectRoot, '.aarvis')
  const tokenFile = path.join(tokenDir, 'spotify-tokens.json')
  const pending = new Map()
  let tokens = null
  let accessCache = null

  if (existsSync(tokenFile)) {
    try {
      tokens = JSON.parse(readFileSync(tokenFile, 'utf8'))
    } catch {
      tokens = null
    }
  }

  const configured = Boolean(clientId)

  function saveTokens(next) {
    tokens = next
    mkdirSync(tokenDir, { recursive: true })
    writeFileSync(tokenFile, JSON.stringify(tokens), { mode: 0o600 })
  }

  function status() {
    return { configured, connected: Boolean(tokens?.refresh_token) }
  }

  function startAuth() {
    if (!configured) throw new Error('Spotify is not configured. Add SPOTIFY_CLIENT_ID to the .env file.')
    const state = randomBytes(24).toString('hex')
    const verifier = randomBytes(48).toString('base64url')
    pending.set(state, { verifier, expires: Date.now() + 10 * 60_000 })
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    return `https://accounts.spotify.com/authorize?${params}`
  }

  async function tokenRequest(body) {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...body }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error_description ?? result.error ?? `Spotify token request failed (${response.status}).`)
    return result
  }

  function remember(result) {
    accessCache = { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 }
    if (result.refresh_token) saveTokens({ refresh_token: result.refresh_token })
  }

  async function finishAuth(code, state) {
    const entry = pending.get(state)
    pending.delete(state)
    if (!entry || entry.expires < Date.now()) throw new Error('This sign-in link expired. Start the connection again from Aarvis.')
    remember(await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: entry.verifier,
    }))
  }

  async function accessToken() {
    if (!tokens?.refresh_token) throw new Error('Spotify is not connected.')
    if (accessCache && accessCache.expires > Date.now()) return accessCache.token
    remember(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))
    return accessCache.token
  }

  async function api(route, options = {}) {
    const response = await fetch(`https://api.spotify.com/v1${route}`, {
      ...options,
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    })
    if (response.status === 204) return {}
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      const message = result.error?.message ?? `Spotify request failed (${response.status}).`
      if (response.status === 403 && /premium/i.test(message)) throw new Error('Spotify Premium is required to control playback.')
      throw new Error(message)
    }
    return result
  }

  async function pickDevice() {
    const { devices = [] } = await api('/me/player/devices')
    const device = devices.find((d) => d.is_active) ?? devices.find((d) => d.type === 'Computer') ?? devices[0]
    if (!device) throw new Error('No Spotify device is available. Open Spotify on your PC or phone first.')
    return device.id
  }

  async function play(query, kind = 'track') {
    const type = ['track', 'artist', 'playlist', 'album'].includes(kind) ? kind : 'track'
    const found = await api(`/search?${new URLSearchParams({ q: query, type, limit: '1' })}`)
    const item = found[`${type}s`]?.items?.[0]
    if (!item) throw new Error(`I couldn't find "${query}" on Spotify.`)
    const deviceId = await pickDevice()
    const body = type === 'track' ? { uris: [item.uri] } : { context_uri: item.uri }
    await api(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, { method: 'PUT', body: JSON.stringify(body) })
    const by = item.artists?.[0]?.name
    return `Playing ${item.name}${by ? ` by ${by}` : ''}.`
  }

  async function control(action) {
    const routes = {
      pause: ['PUT', '/me/player/pause', 'Paused.'],
      resume: ['PUT', '/me/player/play', 'Resuming.'],
      next: ['POST', '/me/player/next', 'Skipping.'],
      previous: ['POST', '/me/player/previous', 'Going back.'],
    }
    const entry = routes[action]
    if (!entry) throw new Error('Unknown Spotify control.')
    await api(entry[1], { method: entry[0] })
    return entry[2]
  }

  return { status, startAuth, finishAuth, play, control }
}
