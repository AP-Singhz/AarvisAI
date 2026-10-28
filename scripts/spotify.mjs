import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createArtistMatcher, norm } from './artists.mjs'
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

  async function devices() {
    const { devices: list = [] } = await api('/me/player/devices')
    return list
  }

  const sleep = (ms) => new Promise((resolveTimer) => setTimeout(resolveTimer, ms))

  function launchSpotify() {
    if (process.platform !== 'win32') return
    // Opens the Spotify web player in Chrome; it registers as a "Web Player" device once loaded.
    spawn('cmd.exe', ['/c', 'start', '', 'chrome', 'https://open.spotify.com'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  }

  async function findDevice() {
    const list = (await devices()).filter((d) => !d.is_restricted)
    const wanted = (process.env.SPOTIFY_DEVICE ?? 'web player').trim().toLowerCase()
    // Only the Chrome web player on this PC is used by default, never a speaker or another app.
    return { device: list.find((d) => d.name.toLowerCase().includes(wanted)), list }
  }

  async function pickDevice() {
    let { device, list } = await findDevice()
    if (device) return device
    launchSpotify()
    for (let attempt = 0; attempt < 15 && !device; attempt += 1) {
      await sleep(2000)
      ;({ device, list } = await findDevice())
    }
    if (!device) {
      const seen = list.length ? ` I can only see ${list.map((d) => d.name).join(' and ')}.` : ''
      throw new Error(`I opened Spotify in Chrome but it is not ready yet.${seen} Make sure you are signed in at open.spotify.com in Chrome, then try again.`)
    }
    return device
  }

  const artists = createArtistMatcher(projectRoot)
  const isCover = (track) => /made popular|originally performed|karaoke|tribute|in the style of|backing (?:track|version)|instrumental version/i.test(track.name)
    || track.artists.some((artist) => /karaoke|tribute|party tyme|cover|sing[- ]?along/i.test(artist.name))

  async function search(q, type, limit) {
    const result = await api(`/search?${new URLSearchParams({ q, type, limit: String(limit) })}`)
    return result[`${type}s`]?.items?.filter(Boolean) ?? []
  }

  // A limit of 1 sometimes returns the wrong artist, so fetch a few and prefer an exact name match.
  async function findArtist(name) {
    const items = await search(name, 'artist', 5)
    return items.find((item) => norm(item.name) === norm(name)) ?? items[0]
  }

  function pickTrack(items, artist) {
    const real = items.filter((track) => !isCover(track))
    const pool = real.length ? real : items
    if (artist) {
      const wanted = norm(artist)
      const matching = pool.filter((track) => track.artists.some((a) => {
        const name = norm(a.name)
        return name === wanted || name.includes(wanted) || wanted.includes(name)
      }))
      if (matching.length) return matching.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0]
    }
    return pool[0]
  }

  // Turns a spoken request into a Spotify item to play.
  async function resolve(spoken, kind) {
    let text = spoken.trim().replace(/[.?!]+$/, '').replace(/\s+on spotify$/i, '')
    if (kind === 'playlist' || kind === 'album') {
      const item = (await search(text, kind, 1))[0]
      if (!item) throw new Error(`I couldn't find that ${kind} on Spotify.`)
      return { item, label: item.name, context: true }
    }
    text = text.replace(/^(?:some|a|an|any)\s+(?=(?:songs?|tracks?|music|something|anything|stuff|hits)\b)/i, '')

    const artistOnly = /^(?:songs?|tracks?|music|something|anything|stuff|hits)\s+(?:by|from)\s+(.+)$/i.exec(text)
    if (artistOnly) {
      const name = artists.correct(artistOnly[1]) ?? artistOnly[1]
      const item = await findArtist(name)
      if (!item) throw new Error(`I couldn't find the artist ${name} on Spotify.`)
      return { item, label: item.name, context: true }
    }

    const byArtist = /^(.+?)\s+by\s+(.+)$/i.exec(text)
    if (byArtist) {
      const title = byArtist[1]
      const artist = artists.correct(byArtist[2]) ?? byArtist[2]
      let tracks = await search(`track:"${title}" artist:"${artist}"`, 'track', 10)
      if (!tracks.length) tracks = await search(`${title} ${artist}`, 'track', 10)
      const track = pickTrack(tracks, artist)
      if (!track) throw new Error(`I couldn't find ${title} by ${artist} on Spotify.`)
      return { item: track, label: `${track.name} by ${track.artists[0]?.name}`, context: false }
    }

    const known = artists.correct(text, 0.75)
    if (known) {
      const item = await findArtist(known)
      if (item) return { item, label: item.name, context: true }
    }

    const [artist, tracks] = await Promise.all([findArtist(text), search(text, 'track', 10)])
    const track = pickTrack(tracks)
    if (artist && norm(artist.name) === norm(text) && (!track || norm(track.name) !== norm(text))) {
      return { item: artist, label: artist.name, context: true }
    }
    if (!track) throw new Error(`I couldn't find "${text}" on Spotify.`)
    return { item: track, label: `${track.name} by ${track.artists[0]?.name}`, context: false }
  }

  async function startPlayback(deviceId, body) {
    const put = () => api(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, { method: 'PUT', body: JSON.stringify(body) })
    try {
      await put()
    } catch (error) {
      // A sleeping device needs to be woken by a transfer before it accepts a play command.
      await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [deviceId], play: false }) })
      await sleep(800)
      await put()
    }
  }

  async function play(query, kind = 'track') {
    const { item, label, context } = await resolve(query, kind)
    const device = await pickDevice()
    const body = context ? { context_uri: item.uri } : { uris: [item.uri] }
    await startPlayback(device.id, body)
    await sleep(1500)
    const state = await api('/me/player').catch(() => ({}))
    if (!state.is_playing) {
      await startPlayback(device.id, body)
      await sleep(1500)
      const retry = await api('/me/player').catch(() => ({}))
      if (!retry.is_playing) {
        throw new Error(`Spotify accepted ${label} but ${device.name} is not playing. Open Spotify on ${device.name} and try again.`)
      }
    }
    return `Playing ${label} on ${device.name}.`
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

  return { status, startAuth, finishAuth, devices, search, resolve, play, control }
}
