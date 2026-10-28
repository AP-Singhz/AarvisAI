import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
]

export function createGoogle({ projectRoot, port }) {
  const envPath = path.join(projectRoot, '.env')
  if (existsSync(envPath)) process.loadEnvFile(envPath)

  const clientId = process.env.GOOGLE_CLIENT_ID ?? ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? ''
  const redirectUri = `http://localhost:${port}/auth/google/callback`
  const tokenDir = path.join(projectRoot, '.aarvis')
  const tokenFile = path.join(tokenDir, 'google-tokens.json')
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

  const configured = Boolean(clientId && clientSecret)

  function saveTokens(next) {
    tokens = next
    mkdirSync(tokenDir, { recursive: true })
    writeFileSync(tokenFile, JSON.stringify(tokens), { mode: 0o600 })
  }

  function status() {
    return { configured, connected: Boolean(tokens?.refresh_token) }
  }

  function startAuth() {
    if (!configured) {
      throw new Error('Google is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the .env file.')
    }
    const state = randomBytes(24).toString('hex')
    const verifier = randomBytes(48).toString('base64url')
    pending.set(state, { verifier, expires: Date.now() + 10 * 60_000 })
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`
  }

  async function tokenRequest(body) {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error_description ?? result.error ?? `Google token request failed (${response.status}).`)
    return result
  }

  async function finishAuth(code, state) {
    const entry = pending.get(state)
    pending.delete(state)
    if (!entry || entry.expires < Date.now()) throw new Error('This sign-in link expired. Start the connection again from Aarvis.')
    const result = await tokenRequest({
      code,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: entry.verifier,
    })
    if (!result.refresh_token) throw new Error('Google did not return a refresh token. Remove Aarvis from your Google account permissions and try again.')
    saveTokens({ refresh_token: result.refresh_token })
    accessCache = { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 }
  }

  async function accessToken() {
    if (!tokens?.refresh_token) throw new Error('Google is not connected.')
    if (accessCache && accessCache.expires > Date.now()) return accessCache.token
    const result = await tokenRequest({ refresh_token: tokens.refresh_token, grant_type: 'refresh_token' })
    accessCache = { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 }
    return accessCache.token
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error?.message ?? `Google request failed (${response.status}).`)
    return result
  }

  async function listEvents(timeMin, timeMax, maxResults = 15) {
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(maxResults),
    })
    const result = await api(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`)
    return (result.items ?? []).map((event) => ({
      id: event.id,
      title: event.summary ?? '(No title)',
      start: event.start?.dateTime ?? event.start?.date,
      end: event.end?.dateTime ?? event.end?.date,
      allDay: Boolean(event.start?.date),
    }))
  }

  async function createEvent({ title, start, end, timeZone }) {
    const result = await api('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      body: JSON.stringify({
        summary: title,
        start: { dateTime: start, timeZone },
        end: { dateTime: end, timeZone },
      }),
    })
    return { id: result.id, link: result.htmlLink }
  }

  async function inboxSummary() {
    const list = await api('https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is:unread%20in:inbox&maxResults=5')
    const total = list.resultSizeEstimate ?? 0
    const messages = await Promise.all((list.messages ?? []).map(async ({ id }) => {
      const message = await api(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`)
      const header = (name) => message.payload?.headers?.find((h) => h.name === name)?.value ?? ''
      return { id, from: header('From').replace(/<.*>/, '').trim(), subject: header('Subject') }
    }))
    return { unreadEstimate: total, messages }
  }

  async function createDraft({ to, subject, body }) {
    const clean = (value) => String(value).replace(/[\r\n]+/g, ' ').trim()
    const mime = [
      `To: ${clean(to)}`,
      `Subject: ${clean(subject)}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      body,
    ].join('\r\n')
    const result = await api('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      body: JSON.stringify({ message: { raw: Buffer.from(mime).toString('base64url') } }),
    })
    return { id: result.id }
  }

  return { status, startAuth, finishAuth, listEvents, createEvent, inboxSummary, createDraft }
}
