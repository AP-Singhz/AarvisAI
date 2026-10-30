import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGooglePlatform } from './google-platform.mjs'

const fakeKey = 'test-key-not-a-real-credential-123'
const location = { latitude: 43.65, longitude: -79.38 }
const current = {
  currentTime: '2026-10-28T15:00:00Z', timeZone: { id: 'America/Toronto' },
  temperature: { degrees: 12, unit: 'CELSIUS' }, feelsLikeTemperature: { degrees: 10, unit: 'CELSIUS' },
  weatherCondition: { description: { text: 'Sunny' } }, wind: { speed: { value: 14, unit: 'KILOMETERS_PER_HOUR' } },
}
const forecast = {
  forecastDays: Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 9, 28 + index))
    return {
      displayDate: { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() },
      maxTemperature: { degrees: 15 - index, unit: 'CELSIUS' }, minTemperature: { degrees: 7 - index, unit: 'CELSIUS' },
      daytimeForecast: { weatherCondition: { type: 'CLEAR', description: { text: 'Sunny' } }, precipitation: { probability: { percent: 5 } } },
      nighttimeForecast: { precipitation: { probability: { percent: 25 } } },
    }
  }),
}
function setup(t, fetcher) {
  const root = mkdtempSync(path.join(tmpdir(), 'aarvis-platform-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, platform: createGooglePlatform(root, fetcher) }
}

test('key persists once, status never exposes it, invalid updates preserve prior settings', (t) => {
  const { root, platform } = setup(t)
  platform.configure(fakeKey)
  assert.equal(createGooglePlatform(root).status().configured, true)
  assert.equal(JSON.stringify(platform.status()).includes(fakeKey), false)
  assert.throws(() => platform.configure('bad key'), /valid.*key/)
  assert.equal(platform.status().configured, true)
  platform.configure('')
  assert.equal(platform.status().source, process.env.GOOGLE_MAPS_API_KEY ? 'environment' : 'none')
})

test('Google weather requests seven daily entries with pageSize 7 and normalizes metric units', async (t) => {
  const calls = []
  const { platform } = setup(t, async (url, options) => {
    calls.push(url)
    assert.equal(options.headers['X-Goog-Api-Key'], fakeKey)
    assert.equal(url.includes(fakeKey), false)
    const parsed = new URL(url)
    assert.equal(parsed.searchParams.get('location.latitude'), '43.65')
    assert.equal(parsed.searchParams.get('unitsSystem'), 'METRIC')
    if (parsed.pathname.includes('forecast')) {
      assert.equal(parsed.searchParams.get('days'), '7')
      assert.equal(parsed.searchParams.get('pageSize'), '7')
      return Response.json(forecast)
    }
    return Response.json(current)
  })
  platform.configure(fakeKey)
  const result = await platform.weather(location)
  assert.equal(calls.length, 2)
  assert.equal(result.daily.length, 7)
  assert.equal(result.daily[6].date, '2026-11-03')
  assert.equal(result.daily[0].rainChance, 25)
  assert.equal(result.provider, 'Google Weather')
  assert.equal(result.temperature, 12)
})

test('Google weather rejects five days, missing temperatures and incorrect units', async (t) => {
  for (const bad of [{ ...forecast, forecastDays: forecast.forecastDays.slice(0, 5) },
    { ...forecast, forecastDays: [{ ...forecast.forecastDays[0], maxTemperature: {} }, ...forecast.forecastDays.slice(1)] }]) {
    const { platform } = setup(t, async (url) => Response.json(url.includes('currentConditions') ? current : bad))
    platform.configure(fakeKey)
    await assert.rejects(platform.weather(location), /forecast/)
  }
  const { platform } = setup(t, async (url) => Response.json(url.includes('currentConditions') ? { ...current, temperature: { degrees: 70, unit: 'FAHRENHEIT' } } : forecast))
  platform.configure(fakeKey)
  await assert.rejects(platform.weather(location), /current conditions/)
})

test('Routes uses traffic-aware DRIVE with exact address or GPS origins and bounded field mask', async (t) => {
  let calls = 0
  const { platform } = setup(t, async (url, options) => {
    calls += 1
    assert.equal(url, 'https://routes.googleapis.com/directions/v2:computeRoutes')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['X-Goog-FieldMask'], 'routes.duration,routes.staticDuration,routes.distanceMeters,routes.description')
    const body = JSON.parse(options.body)
    assert.equal(body.travelMode, 'DRIVE')
    assert.equal(body.routingPreference, 'TRAFFIC_AWARE')
    assert.deepEqual(body.destination, { address: 'Toronto Union Station' })
    assert.deepEqual(body.origin, calls === 1 ? { address: 'Mississauga City Hall' } :     { location: { latLng: { latitude: location.latitude, longitude: location.longitude } } })
    return Response.json({ routes: [{ duration: '1301s', distanceMeters: 25230 }] })
  })
  platform.configure(fakeKey)
  const result = await platform.route('Mississauga City Hall', 'Toronto Union Station')
      // Device locations carry accuracy; Google rejects unknown latLng fields with HTTP 400.
      await platform.route({ ...location, accuracy: 35 }, 'Toronto Union Station')
  assert.equal(result.durationMinutes, 22)
  assert.equal(result.distanceKm, 25.2)
  assert.equal(result.trafficAware, true)
  assert.equal(result.provider, 'Google Maps')
})

test('missing origin never triggers a billable request; no-route data is explicitly rejected', async (t) => {
  let calls = 0
  const { platform } = setup(t, async () => { calls += 1; return Response.json({ routes: [] }) })
  platform.configure(fakeKey)
  await assert.rejects(platform.route(null, 'Work'), /starting place/)
  assert.equal(calls, 0)
  await assert.rejects(platform.route('Home', 'Work'), /usable driving route/)
})

test('a provider-confirmed zero-duration route is not changed into an invented one-minute trip', async (t) => {
  const { platform } = setup(t, async () => Response.json({ routes: [{ duration: '0s', distanceMeters: 0 }] }))
  platform.configure(fakeKey)
  const result = await platform.route('Same place', 'Same place')
  assert.equal(result.durationMinutes, 0)
  assert.equal(result.distanceKm, 0)
})

test('Google auth, quota and network errors are explicit and never echo a credential', async (t) => {
  for (const code of [403, 429, 503]) {
    const { platform } = setup(t, async () => new Response(fakeKey, { status: code }))
    platform.configure(fakeKey)
    await assert.rejects(platform.route('Home', 'Work'), (error) => !error.message.includes(fakeKey) && /Google/.test(error.message))
  }
  const { platform } = setup(t, async () => { throw new Error(`Sensitive URL ${fakeKey}`) })
  platform.configure(fakeKey)
  await assert.rejects(platform.route('Home', 'Work'), /could not be reached/)
})

test('corrupt persisted settings fail explicitly without overwriting the file', (t) => {
  const { root } = setup(t)
  mkdirSync(path.join(root, '.aarvis'))
  writeFileSync(path.join(root, '.aarvis', 'google-platform.json'), '{broken')
  assert.throws(() => createGooglePlatform(root), /has not been overwritten/)
})
