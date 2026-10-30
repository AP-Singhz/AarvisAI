import { createHmac, timingSafeEqual } from 'node:crypto'

// Real phone calls and texts through Twilio's REST API. Credentials come from Aarvis Settings (stored in the
// local database) or .env. A Twilio trial account can only call/text phone numbers verified in the Twilio console.
const e164 = /^\+[1-9]\d{7,14}$/

const xml = (text) => String(text).replace(/[<>&'"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char])

export function normalizePhone(value) {
  const digits = String(value ?? '').replace(/[^\d+]/g, '')
  if (e164.test(digits)) return digits
  if (/^\d{10}$/.test(digits)) return `+1${digits}`
  if (/^1\d{10}$/.test(digits)) return `+${digits}`
  return ''
}

export function createTwilio(getConfig, fetcher = fetch) {
  function config() {
    const { sid, token, from } = getConfig()
    return { sid: String(sid ?? '').trim(), token: String(token ?? '').trim(), from: normalizePhone(from) }
  }

  function status() {
    const { sid, token, from } = config()
    const linked = Boolean(/^AC[0-9a-f]{32}$/i.test(sid) && token)
    return { configured: Boolean(linked && from), linked, from: from ? `…${from.slice(-4)}` : '' }
  }

  async function api(resource, form) {
    const { sid, token, from } = config()
    if (!status().configured) throw new Error('Twilio is not set up. Add your Account SID, Auth Token and Twilio phone number in Settings → Brain & keys.')
    const response = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${sid}/${resource}.json`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: from, ...form }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(`Twilio: ${result.message ?? `HTTP ${response.status}`}`)
    return result
  }

  async function call(to, message) {
    const number = normalizePhone(to)
    if (!number) throw new Error('Add your phone number (with area code) in Settings so Aarvis can call you.')
    const text = String(message).replace(/\s+/g, ' ').trim().slice(0, 900)
    const twiml = `<Response><Pause length="1"/><Say voice="Polly.Brian">Hello, this is Aarvis. ${xml(text)}</Say><Pause length="2"/><Say voice="Polly.Brian">Once more. ${xml(text)} Goodbye.</Say></Response>`
    const result = await api('Calls', { To: number, Twiml: twiml })
    return { sid: result.sid, status: result.status, to: `…${number.slice(-4)}` }
  }

  async function sms(to, body) {
    const number = normalizePhone(to)
    if (!number) throw new Error('Add your phone number (with area code) in Settings so Aarvis can text you.')
    const result = await api('Messages', { To: number, Body: String(body).trim().slice(0, 1500) })
    return { sid: result.sid, status: result.status, to: `…${number.slice(-4)}` }
  }

  // https://www.twilio.com/docs/usage/webhooks/webhooks-security
  function validSignature(url, params, signature) {
    const { token } = config()
    if (!token || typeof signature !== 'string') return false
    const data = url + Object.keys(params).sort().map((key) => key + params[key]).join('')
    const expected = Buffer.from(createHmac('sha1', token).update(data, 'utf8').digest('base64'))
    const supplied = Buffer.from(signature)
    return expected.length === supplied.length && timingSafeEqual(expected, supplied)
  }

  async function rest(resource, { method = 'GET', form, query } = {}) {
    const { sid, token } = config()
    if (!/^AC[0-9a-f]{32}$/i.test(sid) || !token) throw new Error('Add your Twilio Account SID and Auth Token first.')
    const response = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${sid}${resource}.json${query ? `?${new URLSearchParams(query)}` : ''}`, {
      method,
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form) : undefined,
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(`Twilio: ${result.message ?? `HTTP ${response.status}`}`)
    return result
  }

  // Account health for the settings screen: trial status, owned numbers and verified caller IDs.
  async function account() {
    const [info, numbers, verified] = await Promise.all([rest(''), rest('/IncomingPhoneNumbers'), rest('/OutgoingCallerIds')])
    return {
      type: info.type, status: info.status,
      numbers: (numbers.incoming_phone_numbers ?? []).map((item) => ({ sid: item.sid, number: item.phone_number, smsUrl: item.sms_url })),
      verified: (verified.outgoing_caller_ids ?? []).map((item) => item.phone_number),
    }
  }

  // Picks the first local number near the user (Toronto area codes first) and buys it. Trial accounts get one free.
  async function claimNumber({ country = 'CA', areaCodes = [416, 647, 437, 905, 289, 365], smsUrl } = {}) {
    let pick = null
    for (const code of [...areaCodes, null]) {
      const query = { SmsEnabled: 'true', VoiceEnabled: 'true', PageSize: '1', ...(code ? { AreaCode: String(code) } : {}) }
      const found = await rest(`/AvailablePhoneNumbers/${country}/Local`, { query }).catch(() => null)
      pick = found?.available_phone_numbers?.[0]?.phone_number ?? null
      if (pick) break
    }
    if (!pick) throw new Error('Twilio has no local numbers available right now. Try again later.')
    const bought = await rest('/IncomingPhoneNumbers', { method: 'POST', form: { PhoneNumber: pick, FriendlyName: 'Aarvis', ...(smsUrl ? { SmsUrl: smsUrl, SmsMethod: 'POST' } : {}) } })
    return { sid: bought.sid, number: bought.phone_number }
  }

  async function pointSmsAt(numberSid, smsUrl) {
    await rest(`/IncomingPhoneNumbers/${encodeURIComponent(numberSid)}`, { method: 'POST', form: { SmsUrl: smsUrl, SmsMethod: 'POST' } })
    return true
  }

  return { status, call, sms, validSignature, account, claimNumber, pointSmsAt }
}
