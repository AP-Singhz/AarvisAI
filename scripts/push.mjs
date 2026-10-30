import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import webpush from 'web-push'

// Push is how Aarvis "calls" the phone: a notification whose tap opens an incoming-call screen.
// Everything is stored in git-ignored .aarvis/. Subscriptions only ever point at the browsers' own push services.
const allowedPushHost = /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/i
const defaultSettings = { enabled: true, morning: '08:00', evening: '21:00' }

function readPlainJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function writePlainJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

export function createPush({ projectRoot, vault = null }) {
  const dir = path.join(projectRoot, '.aarvis')
  const files = {
    vapid: path.join(dir, 'vapid.json'),
    subs: path.join(dir, 'push-subscriptions.json'),
    reminders: path.join(dir, 'reminders.json'),
    settings: path.join(dir, 'pings.json'),
    sent: path.join(dir, 'pings-sent.json'),
  }
  // The VAPID private key and subscription auth secrets are sealed by the vault.
  const sealedFiles = new Set([files.vapid, files.subs])
  const readJson = (file, fallback) => {
    try { return vault && sealedFiles.has(file) ? vault.readJson(file, fallback) : readPlainJson(file, fallback) } catch { return fallback }
  }
  const writeJson = (file, value) => (vault && sealedFiles.has(file) ? vault.writeJson(file, value) : writePlainJson(file, value))

  let vapid = readJson(files.vapid, null)
  if (!vapid?.publicKey || !vapid?.privateKey) {
    vapid = webpush.generateVAPIDKeys()
    writeJson(files.vapid, vapid)
  }
  webpush.setVapidDetails(process.env.AARVIS_PUSH_SUBJECT ?? 'mailto:aarvis@example.com', vapid.publicKey, vapid.privateKey)

  let subscriptions = readJson(files.subs, [])
  let reminders = readJson(files.reminders, [])
  let settings = { ...defaultSettings, ...readJson(files.settings, {}) }
  let sent = readJson(files.sent, {})

  const saveSubs = () => writeJson(files.subs, subscriptions)
  const saveReminders = () => writeJson(files.reminders, reminders)

  function validSubscription(sub) {
    if (typeof sub?.endpoint !== 'string' || typeof sub?.keys?.p256dh !== 'string' || typeof sub?.keys?.auth !== 'string') return false
    try {
      const url = new URL(sub.endpoint)
      return url.protocol === 'https:' && allowedPushHost.test(url.hostname)
    } catch { return false }
  }

  function subscribe(sub) {
    if (!validSubscription(sub)) throw new Error('That is not a valid push subscription.')
    subscriptions = [{ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
      ...subscriptions.filter((existing) => existing.endpoint !== sub.endpoint)].slice(0, 5)
    saveSubs()
  }

  function unsubscribe(endpoint) {
    subscriptions = subscriptions.filter((existing) => existing.endpoint !== endpoint)
    saveSubs()
  }

  async function send(payload) {
    const body = JSON.stringify(payload)
    let delivered = 0
    for (const sub of [...subscriptions]) {
      try {
        await webpush.sendNotification(sub, body, { TTL: 3600, urgency: 'high' })
        delivered += 1
      } catch (error) {
        // A gone subscription (app removed, permission revoked) is dropped so it is not retried forever.
        if (error?.statusCode === 404 || error?.statusCode === 410) unsubscribe(sub.endpoint)
        else console.error('[push] send failed:', error?.statusCode ?? error?.message)
      }
    }
    return delivered
  }

  function remind(minutes, text) {
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 7 * 24 * 60) throw new Error('Reminders can be between 1 minute and 7 days away.')
    const at = Date.now() + Math.round(minutes) * 60_000
    reminders.push({ id: randomUUID(), at, text: String(text).trim().slice(0, 160) })
    reminders = reminders.slice(-50)
    saveReminders()
    return at
  }

  function updateSettings(next) {
    const time = (value, fallback) => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback)
    settings = {
      enabled: typeof next.enabled === 'boolean' ? next.enabled : settings.enabled,
      morning: time(next.morning, settings.morning),
      evening: time(next.evening, settings.evening),
    }
    writeJson(files.settings, settings)
    return settings
  }

  async function tick() {
    const now = Date.now()
    const due = reminders.filter((reminder) => reminder.at <= now)
    if (due.length) {
      reminders = reminders.filter((reminder) => reminder.at > now)
      saveReminders()
      for (const reminder of due) {
        // Dropped if more than an hour late (PC was off) so old reminders do not ring at odd moments.
        if (now - reminder.at < 3_600_000) {
          await send({ title: 'Aarvis', body: reminder.text, kind: 'reminder', text: reminder.text })
        }
      }
    }
    if (!settings.enabled) return
    const stamp = new Date()
    const today = `${stamp.getFullYear()}-${stamp.getMonth() + 1}-${stamp.getDate()}`
    const clock = `${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`
    for (const kind of ['morning', 'evening']) {
      if (clock >= settings[kind] && sent[kind] !== today && clock < addMinutes(settings[kind], 30)) {
        sent[kind] = today
        writeJson(files.sent, sent)
        await send({ title: 'Aarvis', body: kind === 'morning' ? 'Good morning, Master. Incoming call from Aarvis.' : 'Evening debrief. Incoming call from Aarvis.', kind })
      }
    }
  }

  function addMinutes(clock, extra) {
    const [h, m] = clock.split(':').map(Number)
    const total = Math.min(h * 60 + m + extra, 23 * 60 + 59)
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
  }

  function start() {
    const timer = setInterval(() => { tick().catch((error) => console.error('[push] tick failed:', error.message)) }, 30_000)
    timer.unref?.()
  }

  return {
    publicKey: vapid.publicKey,
    subscribe,
    unsubscribe,
    send,
    remind,
    updateSettings,
    start,
    info: () => ({ publicKey: vapid.publicKey, subscribed: subscriptions.length, settings, reminders: reminders.length }),
  }
}
