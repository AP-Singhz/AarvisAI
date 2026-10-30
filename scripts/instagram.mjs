import { createHmac, timingSafeEqual } from 'node:crypto'

// Instagram DMs through Meta's official Instagram API with Instagram Login (Creator/Business accounts only).
// Incoming DMs arrive by webhook (signed with the Meta app secret); replies are allowed for 24 hours after the
// person's last message. The long-lived token is refreshed automatically before its 60-day expiry.
const base = 'https://graph.instagram.com'

export function createInstagram(getConfig, { fetcher = fetch, saveToken } = {}) {
  const config = () => getConfig() ?? {}
  const status = () => {
    const { token, appSecret, verifyToken } = config()
    return { configured: Boolean(token), webhooks: Boolean(appSecret && verifyToken) }
  }

  async function api(pathname, { method = 'GET', body, params = {} } = {}) {
    const { token } = config()
    if (!token) throw new Error('Instagram is not connected. Add your Instagram access token in Agent settings → Instagram.')
    const url = new URL(pathname, base)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    let response
    try {
      response = await fetcher(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new Error('Instagram could not be reached.')
    }
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = result.error ?? {}
      if (error.code === 10 || /window|24 hours|outside of allowed/i.test(error.message ?? '')) throw new Error('Instagram only allows replies within 24 hours of their last message. Reply in the Instagram app instead.')
      if (error.code === 190) throw new Error('The Instagram token expired or was revoked. Paste a new one in Agent settings → Instagram.')
      throw new Error(`Instagram: ${error.message ?? `HTTP ${response.status}`}`)
    }
    return result
  }

  const me = () => api('/me', { params: { fields: 'user_id,username,name' } })

  async function profile(igsid) {
    try {
      const result = await api(`/${encodeURIComponent(igsid)}`, { params: { fields: 'name,username' } })
      return result.username ? `@${result.username}${result.name ? ` (${result.name})` : ''}` : result.name ?? ''
    } catch {
      return ''
    }
  }

  async function send(igsid, text) {
    const clean = String(text ?? '').trim()
    if (!clean) throw new Error('The message is empty.')
    if (Buffer.byteLength(clean) > 1000) throw new Error('Instagram messages must be under 1000 bytes. Shorten the reply.')
    const result = await api('/me/messages', { method: 'POST', body: { recipient: { id: String(igsid) }, message: { text: clean } } })
    return { sent: true, messageId: result.message_id ?? null }
  }

  // Recent conversations, used to backfill messages that arrived while the webhook was not set up.
  async function conversations(limit = 10) {
    const result = await api('/me/conversations', { params: { platform: 'instagram', fields: 'participants,updated_time,messages.limit(5){id,message,from,created_time}', limit: String(Math.min(limit, 25)) } })
    return result.data ?? []
  }

  async function refreshToken() {
    const { token } = config()
    const url = new URL('/refresh_access_token', base)
    url.searchParams.set('grant_type', 'ig_refresh_token')
    url.searchParams.set('access_token', token)
    const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) })
    const result = await response.json().catch(() => ({}))
    if (!response.ok || !result.access_token) throw new Error(result.error?.message ?? 'Instagram token refresh failed.')
    saveToken?.(result.access_token, Date.now() + Number(result.expires_in ?? 5_184_000) * 1000)
    return true
  }

  function validSignature(rawBody, header) {
    const { appSecret } = config()
    if (!appSecret || typeof header !== 'string' || !header.startsWith('sha256=')) return false
    const expected = Buffer.from(`sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`)
    const actual = Buffer.from(header)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }

  function verifyChallenge(params) {
    const { verifyToken } = config()
    if (!verifyToken || params.get('hub.mode') !== 'subscribe') return null
    const given = Buffer.from(params.get('hub.verify_token') ?? '')
    const expected = Buffer.from(verifyToken)
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    return params.get('hub.challenge')
  }

  // Flattens a webhook payload into plain messages. Echoes are the account's own replies.
  function parseWebhook(payload) {
    const messages = []
    for (const entry of payload?.entry ?? []) {
      for (const event of entry.messaging ?? []) {
        const text = event.message?.text
        if (!event.message?.mid || typeof text !== 'string' || event.message.is_deleted) continue
        const echo = event.message.is_echo === true
        messages.push({
          id: event.message.mid, accountId: String(entry.id), text,
          senderId: String(event.sender?.id ?? ''), recipientId: String(event.recipient?.id ?? ''),
          threadId: String(echo ? event.recipient?.id : event.sender?.id), direction: echo ? 'out' : 'in',
          at: Number(event.timestamp) || Date.now(),
        })
      }
    }
    return messages
  }

  return { status, me, profile, send, conversations, refreshToken, validSignature, verifyChallenge, parseWebhook }
}
