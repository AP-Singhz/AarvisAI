import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDb } from './db.mjs'
import { seal, unseal, isSealed, createVault } from './vault.mjs'
import { createInstagram } from './instagram.mjs'
import { createTravel, distanceMeters, mapsLink } from './travel.mjs'
import { needsDeepThinking } from './agent.mjs'
import { runMuse } from './llm.mjs'

process.env.AARVIS_MASTER_KEY = randomBytes(32).toString('hex')

test('the vault encrypts with AES-GCM and rejects tampering', () => {
  const key = randomBytes(32)
  const sealed = seal(key, 'tvly-secret')
  assert.ok(isSealed(sealed))
  assert.ok(!sealed.includes('tvly-secret'))
  assert.equal(unseal(key, sealed), 'tvly-secret')
  assert.equal(unseal(key, 'legacy-plaintext'), 'legacy-plaintext')
  const tampered = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA')
  assert.throws(() => unseal(key, tampered))
  assert.throws(() => unseal(randomBytes(32), sealed))
})

test('vault files are migrated from plaintext and secrets never hit the db in the clear', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aarvis-vault-'))
  try {
    const vault = createVault(dir)
    const file = path.join(dir, '.aarvis', 'tokens.json')
    vault.writeJson(file, { refresh_token: 'abc' })
    assert.ok(isSealed(readFileSync(file, 'utf8')))
    assert.deepEqual(vault.readJson(file), { refresh_token: 'abc' })
    writeFileSync(file, JSON.stringify({ refresh_token: 'old' }))
    assert.equal(vault.migrateFile(file), true)
    assert.equal(vault.migrateFile(file), false)
    assert.deepEqual(vault.readJson(file), { refresh_token: 'old' })

    const db = createDb(dir, ':memory:', vault)
    db.raw.prepare('INSERT INTO secrets (name, value) VALUES (?, ?)').run('legacy', 'plain-key')
    db.secrets.set('gemini', 'AQ.super-secret')
    const stored = db.raw.prepare('SELECT value FROM secrets WHERE name = ?').get('gemini').value
    assert.ok(isSealed(stored) && !stored.includes('super-secret'))
    assert.equal(db.secrets.get('gemini'), 'AQ.super-secret')
    assert.equal(db.secrets.migrate(), 1)
    assert.ok(isSealed(db.raw.prepare('SELECT value FROM secrets WHERE name = ?').get('legacy').value))
    assert.equal(db.secrets.get('legacy'), 'plain-key')
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a confirmed action can only be claimed once', () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  const other = db.users.create('Guest')
  const id = db.actions.add(owner.id, 'gmail_send', { to: 'a@b.com' }, 'Send email to a@b.com')
  assert.equal(db.actions.pending(owner.id).length, 1)
  assert.equal(db.actions.claim(other.id, id), false)
  assert.equal(db.actions.claim(owner.id, id), true)
  assert.equal(db.actions.claim(owner.id, id), false)
  db.actions.finish(id, 'done', { sent: true })
  assert.equal(db.actions.pending(owner.id).length, 0)
  assert.equal(db.actions.get(owner.id, id).status, 'done')
})

test('instagram webhooks are verified and parsed', () => {
  const ig = createInstagram(() => ({ token: 't', appSecret: 'a'.repeat(32), verifyToken: 'verify-me' }))
  const raw = Buffer.from(JSON.stringify({ entry: [{ id: '17841', messaging: [
    { sender: { id: '999' }, recipient: { id: '17841' }, timestamp: 1700000000000, message: { mid: 'm1', text: 'Can you DJ Saturday?' } },
    { sender: { id: '17841' }, recipient: { id: '999' }, timestamp: 1700000001000, message: { mid: 'm2', text: 'Yes!', is_echo: true } },
    { sender: { id: '999' }, recipient: { id: '17841' }, message: { mid: 'm3', attachments: [] } },
  ] }] }))
  const signature = `sha256=${createHmac('sha256', 'a'.repeat(32)).update(raw).digest('hex')}`
  assert.equal(ig.validSignature(raw, signature), true)
  const flipped = signature.slice(0, -1) + (signature.endsWith('0') ? '1' : '0')
  assert.equal(ig.validSignature(raw, flipped), false)
  assert.equal(ig.validSignature(Buffer.from('{}'), signature), false)
  assert.equal(ig.validSignature(raw, undefined), false)
  const messages = ig.parseWebhook(JSON.parse(raw))
  assert.equal(messages.length, 2)
  assert.deepEqual(messages.map((m) => [m.threadId, m.direction]), [['999', 'in'], ['999', 'out']])
  const params = (token) => new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '42' })
  assert.equal(ig.verifyChallenge(params('verify-me')), '42')
  assert.equal(ig.verifyChallenge(params('wrong')), null)
})

test('instagram replies are capped at 1000 bytes', async () => {
  let sent = null
  const ig = createInstagram(() => ({ token: 't' }), { fetcher: async (url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ message_id: 'x' })) } })
  await assert.rejects(ig.send('1', 'é'.repeat(600)), /1000 bytes/)
  assert.deepEqual(await ig.send('1', ' hey '), { sent: true, messageId: 'x' })
  assert.deepEqual(sent, { recipient: { id: '1' }, message: { text: 'hey' } })
})

test('travel detects leaving home and sends the route for the next event', async () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  db.settings.update(owner.id, { homeAddress: '1 Example Street, Brampton' })
  const home = { latitude: 43.7996725, longitude: -79.733283 }
  db.kv.set('geo:1 example street, brampton', { ...home, label: 'home' })
  const pushed = []
  const now = Date.parse('2026-10-31T20:00:00Z')
  const travel = createTravel({
    db, now: () => now,
    google: { status: () => ({ connected: true }), listEvents: async () => [{ id: 'e1', title: 'DJ set', start: '2026-10-31T21:00:00Z', location: 'CN Tower, Toronto' }] },
    googlePlatform: { status: () => ({ configured: true }), route: async () => ({ durationMinutes: 35, distanceKm: 44, summary: 'Hwy 427' }) },
    push: { send: async (message) => { pushed.push(message); return true } },
  })
  assert.deepEqual(await travel.onLocation(owner, { ...home, accuracy: 10 }), { atHome: true })
  assert.deepEqual(await travel.onLocation(owner, { latitude: home.latitude + 0.002, longitude: home.longitude }), { atHome: true })
  const left = await travel.onLocation(owner, { latitude: home.latitude + 0.01, longitude: home.longitude })
  assert.equal(left.left, true)
  assert.equal(left.trip.driveMinutes, 35)
  assert.equal(left.trip.leaveInMinutes, 15)
  assert.match(pushed[0].title, /DJ set/)
  assert.match(pushed[0].url, /google\.com\/maps\/dir/)
  assert.equal(db.feed.list(owner.id, 5)[0].kind, 'travel')
})

test('a Shortcuts leave event alerts even without earlier location history', async () => {
  const db = createDb('', ':memory:')
  const owner = db.users.ensureOwner()
  const pushed = []
  const travel = createTravel({
    db, google: { status: () => ({ connected: false }) }, googlePlatform: { status: () => ({ configured: false }) },
    push: { send: async (message) => { pushed.push(message); return true } },
  })
  assert.equal((await travel.onLocation(owner, {}, { event: 'leave' })).left, true)
  assert.equal((await travel.onLocation(owner, {}, { event: 'leave' })).left, undefined)
  assert.equal(pushed.length, 1)
})

test('distances, map links and thinking depth', () => {
  assert.ok(Math.abs(distanceMeters({ latitude: 43.7997, longitude: -79.7333 }, { latitude: 43.6426, longitude: -79.3871 }) - 32_500) < 1500)
  assert.match(mapsLink('CN Tower', { latitude: 1, longitude: 2 }), /origin=1%2C2/)
  assert.equal(needsDeepThinking('Plan my Saturday around a 7pm date'), true)
  assert.equal(needsDeepThinking("what's the weather"), false)
})

test('Muse runs the OpenAI-style tool loop and replays tool calls correctly', async () => {
  const bodies = []
  const fetcher = async (url, init) => {
    assert.equal(url, 'https://api.meta.ai/v1/chat/completions')
    assert.equal(init.headers.Authorization, 'Bearer LLM_test')
    const body = JSON.parse(init.body)
    bodies.push(body)
    const message = bodies.length === 1
      ? { role: 'assistant', content: null, reasoning_content: 'Check the calendar first.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'calendar_list_events', arguments: '{"day":"2026-11-06"}' } }] }
      : { role: 'assistant', content: 'You are free.' }
    return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 })
  }
  const executed = []
  const result = await runMuse({ apiKey: 'LLM_test', model: 'muse-spark-1.3', system: 'sys', input: 'free friday?', tools: [{ name: 'calendar_list_events', description: 'x', parameters: { type: 'object', properties: {} } }], execute: async (name, args) => { executed.push([name, args]); return { events: [] } }, fetcher })
  assert.equal(result.text, 'You are free.')
  assert.equal(result.provider, 'muse')
  assert.deepEqual(result.reasoning, ['Check the calendar first.'])
  assert.deepEqual(executed, [['calendar_list_events', { day: '2026-11-06' }]])
  assert.equal(bodies[0].reasoning_effort, 'high')
  assert.equal(bodies[0].messages[0].role, 'developer')
  const replay = bodies[1].messages
  assert.equal(replay.at(-2).tool_calls[0].id, 'c1')
  assert.deepEqual(replay.at(-1), { role: 'tool', tool_call_id: 'c1', content: '{"events":[]}' })
  await assert.rejects(runMuse({ apiKey: 'k', model: 'm', system: 's', input: 'i', tools: [], execute: async () => ({}), fetcher: async () => new Response('{"error":{"message":"busy"}}', { status: 503 }) }), (error) => error.retryable === true && error.status === 503)
})
