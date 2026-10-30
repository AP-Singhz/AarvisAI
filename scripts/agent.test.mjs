import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHmac } from 'node:crypto'
import { createDb } from './db.mjs'
import { createTwilio, normalizePhone } from './twilio.mjs'
import { createWatchers } from './watchers.mjs'
import { localToolAllowed, resolveDates } from './agent.mjs'

const quiet = { error() {} }

test('the local fallback only gets action tools the request asks for', () => {
  const plan = 'Plan my Saturday around a 7pm date'
  assert.equal(localToolAllowed('calendar_list_events', plan), true)
  assert.equal(localToolAllowed('tasks_update', plan), false)
  assert.equal(localToolAllowed('calendar_create_event', plan), false)
  assert.equal(localToolAllowed('calendar_create_event', 'Book dinner with Simran Saturday at 7'), true)
  assert.equal(localToolAllowed('tasks_update', 'mark the HVAC task done'), true)
  assert.equal(localToolAllowed('set_reminder', 'remind me in 30 minutes to call mom'), true)
  assert.equal(localToolAllowed('contact_me', "what's the weather"), false)
})

test('relative days in a request are resolved to real dates', () => {
  const friday = new Date(2026, 9, 30, 9, 0)
  const plan = resolveDates('Plan my Saturday around a 7pm date', friday)
  assert.equal(plan.text, 'Plan my Saturday [Saturday 2026-10-31] around a 7pm date')
  assert.deepEqual(plan.dates, ['2026-10-31'])
  assert.deepEqual(resolveDates('dinner tomorrow or next friday', friday).dates, ['2026-10-31', '2026-11-06'])
  assert.deepEqual(resolveDates('what about friday', friday).dates, ['2026-10-30'])
  assert.deepEqual(resolveDates('this weekend', friday).dates, ['2026-10-31', '2026-11-01'])
  assert.deepEqual(resolveDates('nothing relative here', friday), { text: 'nothing relative here', dates: [] })
})

test('settings are per user, validated and merged with defaults', () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  const guest = db.users.create('Guest')
  db.settings.update(owner.id, { phoneNumber: '+14165550123', eventAlertMinutes: 30 })
  assert.equal(db.settings.all(owner.id).eventAlertMinutes, 30)
  assert.equal(db.settings.all(guest.id).eventAlertMinutes, 15)
  assert.throws(() => db.settings.update(owner.id, { callForBookings: 'yes' }), /must be a boolean/)
  assert.throws(() => db.users.remove(owner.id), /cannot be removed/)
  db.users.remove(guest.id)
  assert.equal(db.users.list().length, 1)
})

test('reminders become due and can be marked', () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  db.reminders.add(owner.id, Date.now() - 1000, 'Call the venue', 'push')
  db.reminders.add(owner.id, Date.now() + 3_600_000, 'Later', 'push')
  const due = db.reminders.due(Date.now())
  assert.deepEqual(due.map((item) => item.text), ['Call the venue'])
  db.reminders.mark(due[0].id, 'sent')
  assert.equal(db.reminders.due(Date.now()).length, 0)
})

test('phone numbers normalize to E.164 and Twilio signatures verify', () => {
  assert.equal(normalizePhone('(416) 555-0123'), '+14165550123')
  assert.equal(normalizePhone('12'), '')
  const twilio = createTwilio(() => ({ sid: `AC${'a'.repeat(32)}`, token: 'secret', from: '4165550000' }))
  assert.equal(twilio.status().configured, true)
  const params = { Body: 'Can you DJ my party?', From: '+14165551111' }
  const url = 'https://pc.example.ts.net/twilio/sms'
  const signature = createHmac('sha1', 'secret').update(`${url}BodyCan you DJ my party?From+14165551111`).digest('base64')
  assert.equal(twilio.validSignature(url, params, signature), true)
  assert.equal(twilio.validSignature(url, { ...params, Body: 'changed' }, signature), false)
})

test('gmail watcher baselines the inbox, then calls about new booking requests', async () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  db.settings.update(owner.id, { phoneNumber: '+14165550123' })
  let inbox = [{ id: 'old', threadId: 'old', from: 'News <news@example.com>', subject: 'Weekly digest', snippet: 'Hello' }]
  const calls = []
  const pushes = []
  const watchers = createWatchers({
    db,
    google: { status: () => ({ connected: true }), searchMail: async () => inbox, listEvents: async () => [] },
    push: { send: async (payload) => { pushes.push(payload); return 1 } },
    twilio: { status: () => ({ configured: true }), call: async (to, message) => { calls.push({ to, message }) }, sms: async () => {} },
    agent: { chat: async () => ({ reply: '' }) },
    keys: { gemini: () => '', geminiModels: () => [] },
    ollama: null,
    log: quiet,
  })
  await watchers.runGmail()
  assert.equal(db.feed.list(owner.id).length, 0, 'existing mail must not alert')
  inbox = [...inbox, { id: 'new', threadId: 'new', from: 'Priya <priya@example.com>', subject: 'Can you DJ my wedding?', snippet: 'Looking to book a DJ for June 12, what is your rate?' }]
  await watchers.runGmail()
  const feed = db.feed.list(owner.id)
  assert.equal(feed.length, 1)
  assert.equal(feed[0].kind, 'booking')
  assert.match(feed[0].title, /Priya/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].to, '+14165550123')
  assert.equal(pushes.length, 1)
  await watchers.runGmail()
  assert.equal(db.feed.list(owner.id).length, 1, 'the same email must not alert twice')
})
