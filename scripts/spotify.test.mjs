import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createSpotify } from './spotify.mjs'

function fixture(t, scope) {
  const root = mkdtempSync(path.join(tmpdir(), 'aarvis-spotify-test-'))
  const previous = process.env.SPOTIFY_CLIENT_ID
  process.env.SPOTIFY_CLIENT_ID = 'test-client-id'
  mkdirSync(path.join(root, '.aarvis'))
  const tokenPath = path.join(root, '.aarvis', 'spotify-tokens.json')
  writeFileSync(tokenPath, JSON.stringify({ refresh_token: 'test-refresh-token', scope }))
  t.after(() => {
    if (previous === undefined) delete process.env.SPOTIFY_CLIENT_ID
    else process.env.SPOTIFY_CLIENT_ID = previous
    rmSync(root, { recursive: true, force: true })
  })
  return { spotify: createSpotify({ projectRoot: root, port: 4179 }), tokenPath }
}

test('authorization asks for streaming and SDK profile scopes', (t) => {
  const { spotify } = fixture(t, '')
  const url = new URL(spotify.startAuth())
  const scopes = url.searchParams.get('scope').split(' ')
  for (const scope of ['streaming', 'user-read-email', 'user-read-private', 'user-modify-playback-state']) {
    assert.ok(scopes.includes(scope))
  }
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
})

test('legacy authorization gets explicit reconnect error, not a non-streaming token', async (t) => {
  const { spotify } = fixture(t, 'user-read-playback-state user-modify-playback-state')
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    access_token: 'test-access-token', expires_in: 3600,
    scope: 'user-read-playback-state user-modify-playback-state',
  }))
  await assert.rejects(spotify.webToken(), /Reconnect Spotify/)
})

test('SDK tokens refresh and preserve refresh tokens and previously granted scopes', async (t) => {
  const scope = 'streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state'
  const { spotify, tokenPath } = fixture(t, scope)
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests += 1
    assert.equal(url, 'https://accounts.spotify.com/api/token')
    return Response.json({ access_token: 'test-access-token', expires_in: 3600 })
  })
  assert.deepEqual(await spotify.webToken(), { accessToken: 'test-access-token' })
  await spotify.webToken()
  assert.equal(requests, 1)
  const saved = JSON.parse(readFileSync(tokenPath, 'utf8'))
  assert.equal(saved.refresh_token, 'test-refresh-token')
  assert.equal(saved.scope, scope)
  assert.equal(saved.access_token, undefined)
})

test('explicit SDK device playback never resolves or launches a native player', async (t) => {
  const { spotify } = fixture(t, 'streaming user-read-email user-read-private')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(String(url))
    if (String(url).includes('accounts.spotify.com')) {
      return Response.json({ access_token: 'test-access-token', expires_in: 3600 })
    }
    assert.match(String(url), /\/me\/player\/play\?device_id=aarvis-sdk-device$/)
    assert.deepEqual(JSON.parse(options.body), { uris: ['spotify:track:0123456789012345678901'] })
    return new Response(null, { status: 204 })
  })
  await spotify.playUri('spotify:track:0123456789012345678901', 'aarvis-sdk-device', 'phone')
  assert.equal(requests.length, 2)
})
