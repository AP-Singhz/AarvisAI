import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { getSessionToken } from './token.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aarvis-startup-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
test('bridge token survives restart and malformed disk data is not silently replaced', (t) => {
  if (process.env.AARVIS_CLI_TOKEN) { t.skip('An explicit environment token overrides disk storage.'); return }
  const root = fixture(t)
  const first = getSessionToken(root)
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(getSessionToken(root), first)
  const file = path.join(root, '.aarvis', 'session-token')
  writeFileSync(file, 'invalid-existing-token')
  assert.throws(() => getSessionToken(root), /has not been overwritten/)
  assert.equal(readFileSync(file, 'utf8'), 'invalid-existing-token')
})

test('production web server serves built assets, preserves proxy auth and refuses path escape', async (t) => {
  const root = fixture(t)
  mkdirSync(path.join(root, 'scripts'))
  mkdirSync(path.join(root, 'dist', 'assets'), { recursive: true })
  copyFileSync(fileURLToPath(new URL('./serve.mjs', import.meta.url)), path.join(root, 'scripts', 'serve.mjs'))
  writeFileSync(path.join(root, 'dist', 'index.html'), '<html>Aarvis test</html>')
  writeFileSync(path.join(root, 'dist', 'assets', 'app.js'), 'console.log("fixture")')
  writeFileSync(path.join(root, 'private.txt'), 'must never be served')
  const backend = createServer((request, response) => {
    response.writeHead(request.headers.authorization === 'Bearer test-auth' ? 200 : 401, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ ok: request.headers.authorization === 'Bearer test-auth' }))
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const backendPort = backend.address().port
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const webPort = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'serve.mjs')], {
    env: { ...process.env, AARVIS_WEB_PORT: String(webPort), AARVIS_CLI_PORT: String(backendPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit') }
    await new Promise((resolve) => backend.close(resolve))
  })
  let logs = ''
  child.stdout.on('data', (data) => { logs += data })
  child.stderr.on('data', (data) => { logs += data })
  const base = `http://127.0.0.1:${webPort}`
  let ready = false
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { if ((await fetch(base)).ok) { ready = true; break } } catch { /* Wait for this owned test child to bind. */ }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(ready, true, logs)
  const index = await fetch(base)
  assert.equal(index.headers.get('X-Aarvis-App'), 'production')
  assert.match(await index.text(), /Aarvis test/)
  const asset = await fetch(`${base}/assets/app.js`)
  assert.match(asset.headers.get('Content-Type'), /javascript/)
  assert.match(asset.headers.get('Cache-Control'), /immutable/)
  assert.equal((await fetch(`${base}/missing.js`)).status, 404)
  assert.equal((await fetch(`${base}/..%5cprivate.txt`)).status, 403)
  assert.equal((await fetch(`${base}/api/health`)).status, 401)
  const health = await fetch(`${base}/api/health`, { headers: { Authorization: 'Bearer test-auth' } })
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { ok: true })
  await new Promise((resolve) => backend.close(resolve))
  assert.equal((await fetch(`${base}/api/health`)).status, 502)
})
