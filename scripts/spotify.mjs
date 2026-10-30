import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createArtistMatcher, norm } from './artists.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SCOPES = 'user-modify-playback-state user-read-playback-state streaming user-read-email user-read-private'

export function createSpotify({ projectRoot, port, vault = null }) {
  const envPath = path.join(projectRoot, '.env')
  if (existsSync(envPath)) process.loadEnvFile(envPath)

  const clientId = process.env.SPOTIFY_CLIENT_ID ?? ''
  // Spotify only accepts loopback IP literals for http redirect URIs; the phone signs in through the HTTPS tailnet address.
  const redirectUri = `http://127.0.0.1:${port}/auth/spotify/callback`
  const tokenDir = path.join(projectRoot, '.aarvis')
  const tokenFile = path.join(tokenDir, 'spotify-tokens.json')
  const pending = new Map()
  let tokens = null
  let accessCache = null

  if (existsSync(tokenFile)) {
    try {
      tokens = vault ? vault.readJson(tokenFile) : JSON.parse(readFileSync(tokenFile, 'utf8'))
    } catch {
      tokens = null
    }
  }

  const configured = Boolean(clientId)

  function saveTokens(next) {
    tokens = next
    mkdirSync(tokenDir, { recursive: true })
    if (vault) vault.writeJson(tokenFile, tokens)
    else writeFileSync(tokenFile, JSON.stringify(tokens), { mode: 0o600 })
  }

  function status() {
    return { configured, connected: Boolean(tokens?.refresh_token) }
  }

  function startAuth({ redirect = redirectUri, returnTo = 'http://localhost:5173' } = {}) {
    if (!configured) throw new Error('Spotify is not configured. Add SPOTIFY_CLIENT_ID to the .env file.')
    const state = randomBytes(24).toString('hex')
    const verifier = randomBytes(48).toString('base64url')
    pending.set(state, { verifier, redirect, returnTo, expires: Date.now() + 10 * 60_000 })
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirect,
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
    saveTokens({ refresh_token: result.refresh_token ?? tokens?.refresh_token, scope: result.scope ?? tokens?.scope ?? '' })
  }

  async function finishAuth(code, state) {
    const entry = pending.get(state)
    pending.delete(state)
    if (!entry || entry.expires < Date.now()) throw new Error('This sign-in link expired. Start the connection again from Aarvis.')
    remember(await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: entry.redirect,
      code_verifier: entry.verifier,
    }))
    return entry.returnTo
  }

  async function accessToken() {
    if (!tokens?.refresh_token) throw new Error('Spotify is not connected.')
    if (accessCache && accessCache.expires > Date.now()) return accessCache.token
    remember(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))
    return accessCache.token
  }

  async function webToken() {
    const accessTokenValue = await accessToken()
    const granted = new Set((tokens?.scope ?? '').split(' '))
    if (!['streaming', 'user-read-email', 'user-read-private'].every((scope) => granted.has(scope))) {
      throw new Error('Reconnect Spotify in Aarvis to authorize in-app web playback. Your existing connection only has remote-control permissions.')
    }
    return { accessToken: accessTokenValue }
  }

  // Every open Aarvis screen polls playback, so reads are shared for a few seconds. Spotify answers floods with a
  // multi-hour 429 that each extra request extends, so once that happens Aarvis stays quiet until it is lifted.
  const readCache = new Map()
  let blockedUntil = 0
  const readTtlMs = 3000

  async function api(route, options = {}) {
    if (blockedUntil > Date.now()) {
      const minutes = Math.ceil((blockedUntil - Date.now()) / 60_000)
      const error = new Error(`Spotify paused Aarvis for too many requests. Search and remote control come back in about ${minutes >= 90 ? `${Math.round(minutes / 60)} hours` : `${minutes} min`}; songs still play in the tile.`)
      error.status = 429
      throw error
    }
    const isRead = !options.method || options.method === 'GET'
    if (!isRead) readCache.clear()
    const cached = isRead ? readCache.get(route) : null
    if (cached && cached.at + readTtlMs > Date.now()) return cached.promise
    const promise = request(route, options)
    if (isRead) {
      readCache.set(route, { at: Date.now(), promise })
      promise.catch(() => readCache.delete(route))
    }
    return promise
  }

  async function request(route, options) {
    const response = await fetch(`https://api.spotify.com/v1${route}`, {
      ...options,
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    })
    if (response.status === 204) return {}
    if (response.status === 429) {
      blockedUntil = Date.now() + Math.max(Number(response.headers.get('retry-after')) || 30, 5) * 1000
      return api(route, options)
    }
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

  // Each surface plays on its own device: the phone app and Siri use the iPhone, the PC app uses the PC's Chrome player.
  // Speakers such as an Echo are only used when picked explicitly.
  const NO_PHONE = 'Your iPhone isn’t showing up in Spotify yet. Open the Spotify app on it, then try again.'
  const NO_PC = 'I can’t see the Spotify player on your PC yet. Ask me to play something from here and I’ll open it.'

  async function phoneDevice() {
    const list = (await devices()).filter((d) => !d.is_restricted)
    const wanted = (process.env.SPOTIFY_PHONE_DEVICE ?? '').trim().toLowerCase()
    return (wanted && list.find((d) => d.name.toLowerCase().includes(wanted)))
      || list.find((d) => /smartphone/i.test(d.type) && /iphone/i.test(d.name))
      || list.find((d) => /smartphone/i.test(d.type))
      || null
  }

  async function phoneOrThrow() {
    const phone = await phoneDevice()
    if (!phone) throw Object.assign(new Error(NO_PHONE), { code: 'NO_PHONE' })
    return phone
  }

  async function pcOrThrow() {
    const { device } = await findDevice()
    if (!device) throw Object.assign(new Error(NO_PC), { code: 'NO_PC' })
    return device
  }

  // Playing may open the PC player in Chrome; controls and shuffle never launch anything.
  async function resolveTarget(deviceId, where, launch = false) {
    if (deviceId) return deviceId
    if (where === 'pc') return (launch ? await pickDevice() : await pcOrThrow()).id
    return (await phoneOrThrow()).id
  }

  async function play(query, kind = 'track', where = 'pc', deviceId) {
    const { item, label, context } = await resolve(query, kind)
    const device = deviceId
      ? (await devices()).find((entry) => entry.id === deviceId && !entry.is_restricted)
      : where === 'phone' ? await phoneOrThrow() : await pickDevice()
    if (!device) throw new Error('The selected Spotify device is not ready. Re-enable the web player and try again.')
    const body = context ? { context_uri: item.uri } : { uris: [item.uri] }
    await startPlayback(device.id, body)
    await sleep(1500)
    const state = await api('/me/player').catch(() => ({}))
    if (!state.is_playing) {
      await startPlayback(device.id, body)
      await sleep(1500)
      const retry = await api('/me/player').catch(() => ({}))
      if (!retry.is_playing) {
        throw new Error(`Spotify accepted ${label}, but playback on ${device.name} was not confirmed. For the Aarvis web player, tap Play to allow browser audio; otherwise check the selected Spotify device.`)
      }
    }
    return `Playing ${label} on ${device.name}.`
  }

  async function control(action, options = {}) {
    const routes = {
      pause: ['PUT', '/me/player/pause', 'Paused.'],
      resume: ['PUT', '/me/player/play', 'Resuming.'],
      next: ['POST', '/me/player/next', 'Skipping.'],
      previous: ['POST', '/me/player/previous', 'Going back.'],
    }
    const entry = routes[action]
    if (!entry) throw new Error('Unknown Spotify control.')
    let query = ''
    const where = options.where ?? (options.phone ? 'phone' : undefined)
    if (options.deviceId || where) {
      let target = options.deviceId
      if (!target) {
        try {
          target = await resolveTarget(undefined, where)
        } catch (error) {
          // Pausing must always work, so it falls back to whatever is playing; everything else stays on this surface's device.
          if (action !== 'pause') throw error
        }
      }
      if (target) query = `?device_id=${encodeURIComponent(target)}`
    }
    await api(`${entry[1]}${query}`, { method: entry[0] })
    return entry[2]
  }

  // Remote-control helpers for the phone player. They act on the device the user picked (or the active one) and
  // never launch anything on the PC.
  async function nowPlaying() {
    const state = await api('/me/player')
    const item = state.item
    if (!item) return { active: Boolean(state.device), isPlaying: false, device: state.device ? { id: state.device.id, name: state.device.name, type: state.device.type } : null }
    const images = item.album?.images ?? item.images ?? []
    return {
      active: true,
      isPlaying: Boolean(state.is_playing),
      track: {
        name: item.name,
        artists: (item.artists ?? [{ name: item.show?.publisher ?? '' }]).map((artist) => artist.name).join(', '),
        album: item.album?.name ?? item.show?.name ?? '',
        image: images[1]?.url ?? images[0]?.url ?? '',
        durationMs: item.duration_ms ?? 0,
        uri: item.uri ?? '',
      },
      progressMs: state.progress_ms ?? 0,
      shuffle: Boolean(state.shuffle_state),
      device: state.device ? { id: state.device.id, name: state.device.name, type: state.device.type } : null,
    }
  }

  async function deviceList() {
    return (await devices()).filter((d) => !d.is_restricted).map((d) => ({
      id: d.id, name: d.name, type: d.type, active: Boolean(d.is_active), volume: d.volume_percent ?? null,
    }))
  }

  async function transfer(deviceId, shouldPlay = true) {
    await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [deviceId], play: shouldPlay }) })
  }

  async function searchTracks(q) {
    const items = await search(q, 'track', 8)
    return items.filter((track) => !isCover(track)).map((track) => ({
      uri: track.uri,
      name: track.name,
      artists: track.artists.map((artist) => artist.name).join(', '),
      image: track.album?.images?.[2]?.url ?? track.album?.images?.[0]?.url ?? '',
    }))
  }

  async function playUri(uri, deviceId, where = 'phone') {
    const target = await resolveTarget(deviceId, where, true)
    const body = /^spotify:track:/.test(uri) ? { uris: [uri] } : { context_uri: uri }
    await startPlayback(target, body)
  }

  async function setShuffle(on, deviceId, where = 'phone') {
    const query = new URLSearchParams({ state: on ? 'true' : 'false' })
    query.set('device_id', await resolveTarget(deviceId, where))
    await api(`/me/player/shuffle?${query}`, { method: 'PUT' })
  }

  return { status, startAuth, finishAuth, webToken, devices, search, resolve, play, control, nowPlaying, deviceList, transfer, searchTracks, playUri, setShuffle }
}
