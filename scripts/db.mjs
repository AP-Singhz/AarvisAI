import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// One SQLite file holds everything the agent needs to remember: profiles, per-user settings, memory, chat history,
// the alert feed, reminders and watcher bookkeeping. API keys live in `secrets` and are never sent to the browser.
const migrations = [
  `CREATE TABLE users (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, role TEXT NOT NULL DEFAULT 'member',
     created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE settings (user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (user_id, key));
   CREATE TABLE secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE memories (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, fact TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE messages (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
     tools TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX messages_user ON messages (user_id, id);
   CREATE TABLE agent_state (user_id TEXT PRIMARY KEY, interaction_id TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE feed (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
     data TEXT, priority TEXT NOT NULL DEFAULT 'normal', created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT);
   CREATE INDEX feed_user ON feed (user_id, id);
   CREATE TABLE reminders (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL,
     channel TEXT NOT NULL DEFAULT 'push', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX reminders_due ON reminders (status, at);
   CREATE TABLE seen (source TEXT NOT NULL, key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (source, key));
   CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `CREATE TABLE pending_actions (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, summary TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending', result TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX pending_actions_user ON pending_actions (user_id, status);
   CREATE TABLE locations (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, accuracy REAL,
     source TEXT NOT NULL DEFAULT 'phone', created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX locations_user ON locations (user_id, id);
   CREATE TABLE ig_messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL DEFAULT '',
     direction TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX ig_messages_thread ON ig_messages (thread_id, created_at);`,
]

export const defaultSettings = {
  displayName: '',
  persona: 'Calm, witty and efficient, like a trusted chief of staff. Calls the user by name.',
  phoneNumber: '',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  widgets: ['feed', 'trip', 'today', 'weather', 'instagram', 'tasks', 'reminders', 'memory', 'connections'],
  alertRules: 'Call me when someone asks me to DJ, perform, or book me for an event. Notify me about anything urgent from a real person. Ignore newsletters, promotions and receipts.',
  watchGmail: true,
  eventAlertMinutes: 15,
  callForEvents: false,
  callForBookings: true,
  morningBriefing: '08:00',
  briefingEnabled: true,
  confirmSends: true,
  thinking: 'auto',
  museRole: 'deep',
  homeAddress: '',
  leaveAlerts: true,
  shareLocation: true,
  watchInstagram: true,
}

const parse = (text, fallback) => { try { return JSON.parse(text) } catch { return fallback } }

export function createDb(projectRoot, file = path.join(projectRoot, '.aarvis', 'aarvis.db'), vault = null) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  // Overwrite deleted content so replaced plaintext keys don't linger in free pages.
  db.pragma('secure_delete = ON')
  const version = db.pragma('user_version', { simple: true })
  for (let index = version; index < migrations.length; index += 1) {
    db.transaction(() => { db.exec(migrations[index]); db.pragma(`user_version = ${index + 1}`) })()
  }

  const users = {
    list: () => db.prepare('SELECT id, name, email, role, created_at AS createdAt FROM users ORDER BY role = \'owner\' DESC, created_at').all(),
    get: (id) => db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(id),
    owner: () => db.prepare('SELECT id, name, email, role FROM users WHERE role = \'owner\' LIMIT 1').get(),
    create(name, { email = null, role = 'member' } = {}) {
      const clean = String(name ?? '').trim().slice(0, 60)
      if (!clean) throw new Error('Give the profile a name.')
      const id = randomUUID()
      db.prepare('INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)').run(id, clean, email, role)
      return users.get(id)
    },
    update(id, { name, email }) {
      if (name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(String(name).trim().slice(0, 60), id)
      if (email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id)
      return users.get(id)
    },
    remove(id) {
      const user = users.get(id)
      if (!user) return
      if (user.role === 'owner') throw new Error('The main account cannot be removed.')
      db.transaction(() => {
        for (const table of ['settings', 'memories', 'messages', 'agent_state', 'feed', 'reminders']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id)
        db.prepare('DELETE FROM users WHERE id = ?').run(id)
      })()
    },
    ensureOwner(name = 'Aaron') {
      return users.owner() ?? users.create(name, { role: 'owner' })
    },
    resolve(id) {
      return (id && users.get(id)) || users.ensureOwner()
    },
  }

  const settings = {
    all(userId) {
      const rows = db.prepare('SELECT key, value FROM settings WHERE user_id = ?').all(userId)
      return { ...defaultSettings, ...Object.fromEntries(rows.map((row) => [row.key, parse(row.value, null)]).filter(([key, value]) => key in defaultSettings && value !== null)) }
    },
    update(userId, patch) {
      const write = db.prepare('INSERT INTO settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value')
      db.transaction(() => {
        for (const [key, value] of Object.entries(patch ?? {})) {
          if (!(key in defaultSettings)) continue
          const expected = Array.isArray(defaultSettings[key]) ? 'array' : typeof defaultSettings[key]
          const actual = Array.isArray(value) ? 'array' : typeof value
          if (expected !== actual) throw new Error(`Setting ${key} must be a ${expected}.`)
          if (typeof value === 'string' && value.length > 2000) throw new Error(`Setting ${key} is too long.`)
          write.run(userId, key, JSON.stringify(value))
        }
      })()
      return settings.all(userId)
    },
  }

  // Values are encrypted by the vault (AES-256-GCM, DPAPI-wrapped key) when one is supplied.
  const sealText = (text) => (vault ? vault.seal(text) : text)
  const secretCache = new Map()
  const secrets = {
    get(name) {
      if (secretCache.has(name)) return secretCache.get(name)
      const stored = db.prepare('SELECT value FROM secrets WHERE name = ?').get(name)?.value ?? ''
      let value = stored
      try { value = vault && stored ? vault.unseal(stored) : stored } catch { value = '' }
      secretCache.set(name, value)
      return value
    },
    set(name, value) {
      const clean = String(value ?? '').trim()
      secretCache.delete(name)
      if (!clean) db.prepare('DELETE FROM secrets WHERE name = ?').run(name)
      else db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = datetime(\'now\')').run(name, sealText(clean))
    },
    // Encrypts any rows saved in plaintext by older versions.
    migrate() {
      if (!vault) return 0
      const rows = db.prepare('SELECT name, value FROM secrets').all().filter((row) => !row.value.startsWith('aarvis-sealed:'))
      for (const row of rows) secrets.set(row.name, row.value)
      if (rows.length) db.pragma('wal_checkpoint(TRUNCATE)')
      return rows.length
    },
  }

  const memories = {
    list: (userId) => db.prepare('SELECT id, fact, created_at AS createdAt FROM memories WHERE user_id = ? ORDER BY id').all(userId),
    add(userId, fact) {
      const clean = String(fact ?? '').trim().slice(0, 500)
      if (!clean) throw new Error('Nothing to remember.')
      const existing = db.prepare('SELECT id FROM memories WHERE user_id = ? AND lower(fact) = lower(?)').get(userId, clean)
      if (existing) return existing.id
      return Number(db.prepare('INSERT INTO memories (user_id, fact) VALUES (?, ?)').run(userId, clean).lastInsertRowid)
    },
    remove: (userId, id) => db.prepare('DELETE FROM memories WHERE user_id = ? AND id = ?').run(userId, id).changes > 0,
  }

  const messages = {
    add: (userId, role, content, tools = null) => Number(db.prepare('INSERT INTO messages (user_id, role, content, tools) VALUES (?, ?, ?, ?)')
      .run(userId, role, String(content), tools ? JSON.stringify(tools) : null).lastInsertRowid),
    recent: (userId, limit = 40) => db.prepare('SELECT id, role, content, tools, created_at AS createdAt FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit).reverse().map((row) => ({ ...row, tools: row.tools ? parse(row.tools, []) : [] })),
    clear: (userId) => db.prepare('DELETE FROM messages WHERE user_id = ?').run(userId),
  }

  const agentState = {
    get: (userId) => db.prepare('SELECT interaction_id AS interactionId, updated_at AS updatedAt FROM agent_state WHERE user_id = ?').get(userId),
    set: (userId, interactionId) => db.prepare('INSERT INTO agent_state (user_id, interaction_id, updated_at) VALUES (?, ?, datetime(\'now\')) ON CONFLICT (user_id) DO UPDATE SET interaction_id = excluded.interaction_id, updated_at = excluded.updated_at').run(userId, interactionId),
    clear: (userId) => db.prepare('DELETE FROM agent_state WHERE user_id = ?').run(userId),
  }

  const feed = {
    add(userId, { kind, title, body = '', data = null, priority = 'normal' }) {
      const id = Number(db.prepare('INSERT INTO feed (user_id, kind, title, body, data, priority) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, kind, String(title).slice(0, 200), String(body).slice(0, 4000), data ? JSON.stringify(data) : null, priority).lastInsertRowid)
      db.prepare('DELETE FROM feed WHERE user_id = ? AND id NOT IN (SELECT id FROM feed WHERE user_id = ? ORDER BY id DESC LIMIT 300)').run(userId, userId)
      return id
    },
    list: (userId, limit = 50) => db.prepare('SELECT id, kind, title, body, data, priority, created_at AS createdAt, read_at AS readAt FROM feed WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit).map((row) => ({ ...row, data: row.data ? parse(row.data, null) : null })),
    markRead: (userId, ids) => {
      const mark = db.prepare('UPDATE feed SET read_at = datetime(\'now\') WHERE user_id = ? AND id = ? AND read_at IS NULL')
      db.transaction(() => { for (const id of ids) mark.run(userId, id) })()
    },
    markAllRead: (userId) => db.prepare('UPDATE feed SET read_at = datetime(\'now\') WHERE user_id = ? AND read_at IS NULL').run(userId),
    remove: (userId, id) => db.prepare('DELETE FROM feed WHERE user_id = ? AND id = ?').run(userId, id),
  }

  const reminders = {
    add(userId, at, text, channel = 'push') {
      if (!Number.isFinite(at)) throw new Error('Reminder time is invalid.')
      if (!['push', 'call', 'sms'].includes(channel)) throw new Error('Reminder channel must be push, call or sms.')
      return Number(db.prepare('INSERT INTO reminders (user_id, at, text, channel) VALUES (?, ?, ?, ?)').run(userId, Math.round(at), String(text).slice(0, 300), channel).lastInsertRowid)
    },
    pending: (userId) => db.prepare('SELECT id, at, text, channel FROM reminders WHERE user_id = ? AND status = \'pending\' ORDER BY at').all(userId),
    due: (now) => db.prepare('SELECT id, user_id AS userId, at, text, channel FROM reminders WHERE status = \'pending\' AND at <= ? ORDER BY at').all(now),
    mark: (id, status) => db.prepare('UPDATE reminders SET status = ? WHERE id = ?').run(status, id),
    cancel: (userId, id) => db.prepare('UPDATE reminders SET status = \'cancelled\' WHERE user_id = ? AND id = ? AND status = \'pending\'').run(userId, id).changes > 0,
  }

  const seen = {
    has: (source, key) => Boolean(db.prepare('SELECT 1 FROM seen WHERE source = ? AND key = ?').get(source, key)),
    add: (source, key) => db.prepare('INSERT OR IGNORE INTO seen (source, key) VALUES (?, ?)').run(source, key),
    prune: (days = 30) => db.prepare('DELETE FROM seen WHERE created_at < datetime(\'now\', ?)').run(`-${days} days`),
  }

  const kv = {
    get: (key) => { const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key); return row ? parse(row.value, null) : null },
    set: (key, value) => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value)),
  }

  // Actions that wait for a tap on "Send" (outgoing email / Instagram replies when confirmations are on).
  const actions = {
    add(userId, kind, payload, summary) {
      return Number(db.prepare('INSERT INTO pending_actions (user_id, kind, payload, summary) VALUES (?, ?, ?, ?)')
        .run(userId, kind, JSON.stringify(payload), String(summary).slice(0, 1000)).lastInsertRowid)
    },
    get: (userId, id) => {
      const row = db.prepare('SELECT id, kind, payload, summary, status, created_at AS createdAt FROM pending_actions WHERE user_id = ? AND id = ?').get(userId, id)
      return row ? { ...row, payload: parse(row.payload, {}) } : null
    },
    pending: (userId) => db.prepare('SELECT id, kind, payload, summary, created_at AS createdAt FROM pending_actions WHERE user_id = ? AND status = \'pending\' AND created_at > datetime(\'now\', \'-2 days\') ORDER BY id DESC LIMIT 20')
      .all(userId).map((row) => ({ ...row, payload: parse(row.payload, {}) })),
    // Atomically claims a pending action so a double tap can never send twice.
    claim: (userId, id) => db.prepare('UPDATE pending_actions SET status = \'running\' WHERE user_id = ? AND id = ? AND status = \'pending\'').run(userId, id).changes > 0,
    finish: (id, status, result = null) => db.prepare('UPDATE pending_actions SET status = ?, result = ? WHERE id = ?').run(status, result ? JSON.stringify(result) : null, id),
  }

  const locations = {
    add(userId, { latitude, longitude, accuracy = null, source = 'phone' }) {
      db.prepare('INSERT INTO locations (user_id, latitude, longitude, accuracy, source) VALUES (?, ?, ?, ?, ?)').run(userId, latitude, longitude, accuracy, source)
      db.prepare('DELETE FROM locations WHERE user_id = ? AND created_at < datetime(\'now\', \'-14 days\')').run(userId)
    },
    latest: (userId) => db.prepare('SELECT latitude, longitude, accuracy, source, created_at AS createdAt FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId) ?? null,
    recent: (userId, limit = 20) => db.prepare('SELECT latitude, longitude, accuracy, source, created_at AS createdAt FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit),
  }

  const instagram = {
    add({ id, threadId, senderId, senderName = '', direction, text, at = Date.now() }) {
      const stamp = new Date(Number.isFinite(at) ? at : Date.now()).toISOString().replace('T', ' ').slice(0, 19)
      return db.prepare('INSERT OR IGNORE INTO ig_messages (id, thread_id, sender_id, sender_name, direction, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(String(id), String(threadId), String(senderId), String(senderName).slice(0, 100), direction, String(text).slice(0, 4000), stamp).changes > 0
    },
    threads: () => db.prepare(`SELECT thread_id AS threadId, max(sender_name) AS name, max(created_at) AS lastAt,
        (SELECT text FROM ig_messages last WHERE last.thread_id = ig_messages.thread_id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS lastText,
        max(CASE WHEN direction = 'in' THEN created_at END) AS lastInboundAt
      FROM ig_messages GROUP BY thread_id ORDER BY lastAt DESC LIMIT 30`).all(),
    thread: (threadId, limit = 30) => db.prepare('SELECT id, sender_id AS senderId, sender_name AS senderName, direction, text, created_at AS createdAt FROM ig_messages WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(String(threadId), limit).reverse(),
  }

  return { raw: db, users, settings, secrets, memories, messages, agentState, feed, reminders, seen, kv, actions, locations, instagram, close: () => db.close() }
}
