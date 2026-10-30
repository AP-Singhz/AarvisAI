import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
]

export function createGoogle({ projectRoot, port, vault = null }) {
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
      tokens = vault ? vault.readJson(tokenFile) : JSON.parse(readFileSync(tokenFile, 'utf8'))
    } catch {
      tokens = null
    }
  }

  const configured = Boolean(clientId && clientSecret)

  function saveTokens(next) {
    tokens = next
    mkdirSync(tokenDir, { recursive: true })
    if (vault) vault.writeJson(tokenFile, tokens)
    else writeFileSync(tokenFile, JSON.stringify(tokens), { mode: 0o600 })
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
      signal: AbortSignal.timeout(12_000),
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
      signal: AbortSignal.timeout(15_000),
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

  async function listEvents(timeMin, timeMax, maxResults = 15, query = '') {
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(maxResults),
      ...(query ? { q: query } : {}),
    })
    const result = await api(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`)
    return (result.items ?? []).map((event) => ({
      id: event.id,
      title: event.summary ?? '(No title)',
      start: event.start?.dateTime ?? event.start?.date,
      end: event.end?.dateTime ?? event.end?.date,
      allDay: Boolean(event.start?.date),
      ...(event.location ? { location: event.location } : {}),
      ...(event.description ? { description: String(event.description).slice(0, 300) } : {}),
    }))
  }

  const eventTime = (value, timeZone) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? { date: value } : { dateTime: value, timeZone }

  async function createEvent({ title, start, end, timeZone, location, description }) {
    const result = await api('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      body: JSON.stringify({
        summary: title,
        start: eventTime(start, timeZone),
        end: eventTime(end, timeZone),
        ...(location ? { location } : {}),
        ...(description ? { description } : {}),
      }),
    })
    return { id: result.id, link: result.htmlLink }
  }

  async function updateEvent(id, { title, start, end, timeZone, location, description }) {
    const patch = {
      ...(title ? { summary: title } : {}),
      ...(start ? { start: eventTime(start, timeZone) } : {}),
      ...(end ? { end: eventTime(end, timeZone) } : {}),
      ...(location !== undefined ? { location } : {}),
      ...(description !== undefined ? { description } : {}),
    }
    const result = await api(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
    return { id: result.id, title: result.summary, start: result.start?.dateTime ?? result.start?.date, end: result.end?.dateTime ?? result.end?.date, link: result.htmlLink }
  }

  async function deleteEvent(id) {
    const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${await accessToken()}` },
    })
    if (!response.ok && response.status !== 410) {
      const result = await response.json().catch(() => ({}))
      throw new Error(result.error?.message ?? `Google request failed (${response.status}).`)
    }
  }

  async function profile() {
    const result = await api('https://gmail.googleapis.com/gmail/v1/users/me/profile')
    return { email: result.emailAddress }
  }

  const header = (message, name) => message.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''

  async function searchMail(query, maxResults = 8) {
    const params = new URLSearchParams({ q: query || 'in:inbox', maxResults: String(Math.min(Math.max(maxResults, 1), 20)) })
    const list = await api(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`)
    return Promise.all((list.messages ?? []).map(async ({ id }) => {
      const message = await api(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)
      return {
        id,
        threadId: message.threadId,
        from: header(message, 'From'),
        subject: header(message, 'Subject'),
        date: header(message, 'Date'),
        snippet: (message.snippet ?? '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
        unread: (message.labelIds ?? []).includes('UNREAD'),
        labels: message.labelIds ?? [],
      }
    }))
  }

  function bodyText(part) {
    if (!part) return ''
    if (part.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8')
    for (const child of part.parts ?? []) {
      const text = bodyText(child)
      if (text) return text
    }
    if (part.mimeType === 'text/html' && part.body?.data) {
      return Buffer.from(part.body.data, 'base64url').toString('utf8').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    }
    return ''
  }

  async function readMessage(id) {
    const message = await api(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`)
    return {
      id,
      threadId: message.threadId,
      from: header(message, 'From'),
      to: header(message, 'To'),
      subject: header(message, 'Subject'),
      date: header(message, 'Date'),
      body: bodyText(message.payload).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 6000),
    }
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

  function buildMime({ to, subject, body, headers = [] }) {
    const clean = (value) => String(value).replace(/[\r\n]+/g, ' ').trim()
    // RFC 2047 so names, emoji and accents survive in the subject line.
    const encodedSubject = /^[\x20-\x7e]*$/.test(clean(subject)) ? clean(subject) : `=?UTF-8?B?${Buffer.from(clean(subject)).toString('base64')}?=`
    return Buffer.from([
      `To: ${clean(to)}`,
      `Subject: ${encodedSubject}`,
      ...headers.map(clean),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      String(body),
    ].join('\r\n')).toString('base64url')
  }

  // Reply context for a received message: who to answer, the subject and the threading headers.
  async function replyContext(messageId) {
    const message = await api(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References`)
    const subject = header(message, 'Subject')
    const id = header(message, 'Message-ID')
    return {
      threadId: message.threadId,
      to: header(message, 'Reply-To') || header(message, 'From'),
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
      headers: id ? [`In-Reply-To: ${id}`, `References: ${[header(message, 'References'), id].filter(Boolean).join(' ')}`] : [],
    }
  }

  async function createDraft({ to, subject, body, replyToId }) {
    const reply = replyToId ? await replyContext(replyToId) : null
    const result = await api('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      body: JSON.stringify({ message: { raw: buildMime({ to: to || reply?.to, subject: subject || reply?.subject, body, headers: reply?.headers }), ...(reply ? { threadId: reply.threadId } : {}) } }),
    })
    return { id: result.id }
  }

  async function sendMail({ to, subject, body, replyToId }) {
    const reply = replyToId ? await replyContext(replyToId) : null
    const result = await api('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      body: JSON.stringify({ raw: buildMime({ to: to || reply?.to, subject: subject || reply?.subject, body, headers: reply?.headers }), ...(reply ? { threadId: reply.threadId } : {}) }),
    })
    return { id: result.id, threadId: result.threadId, to: to || reply?.to, subject: subject || reply?.subject }
  }

  return { status, startAuth, finishAuth, listEvents, createEvent, updateEvent, deleteEvent, profile, searchMail, readMessage, inboxSummary, createDraft, sendMail, replyContext }
}
