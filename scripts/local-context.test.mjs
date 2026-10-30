import test from 'node:test'
import assert from 'node:assert/strict'
import { getLocalContext, localContextText, validLocation, weatherDescription } from './local-context.mjs'

const weatherData = {
  current: { temperature_2m: 12, apparent_temperature: 10, weather_code: 61, wind_speed_10m: 14, time: '2026-10-28T15:00' },
  daily: {
    time: Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2026, 9, 28 + index)).toISOString().slice(0, 10)),
    temperature_2m_max: [15, 14, 13, 12, 11, 10, 9], temperature_2m_min: [7, 6, 5, 4, 3, 2, 1],
    precipitation_probability_max: [70, 60, 50, 40, 30, 20, 10], weather_code: [61, 3, 0, 1, 2, 71, 95],
  },
}

test('location validation rejects malformed, non-finite and out-of-range coordinates', () => {
  for (const value of [undefined, null, { latitude: 0, longitude: 0 }, { latitude: -90, longitude: 180 }]) {
    assert.equal(validLocation(value), true)
  }
  for (const value of ['Toronto', {}, [], { latitude: '43', longitude: -79 }, { latitude: NaN, longitude: 0 },
    { latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: Infinity, longitude: 0 }]) {
    assert.equal(validLocation(value), false)
  }
})

test('Toronto default is explicit and weather contains exactly seven metric forecast days', async () => {
  const result = await getLocalContext(null, async (url) => {
    assert.equal(url.origin, 'https://api.open-meteo.com')
    assert.equal(url.searchParams.get('timezone'), 'America/Toronto')
    assert.equal(url.searchParams.get('forecast_days'), '7')
    return Response.json(weatherData)
  })
  assert.equal(result.source, 'default')
  assert.match(result.label, /not your detected location/)
  assert.equal(result.weather.temperature, 12)
  assert.equal(result.weather.rainChance, 70)
  assert.equal(result.weather.daily.length, 7)
  assert.equal(result.weather.daily[6].date, '2026-11-03')
  assert.equal(result.weather.daily[5].description, 'Snow')
  assert.equal(result.weather.provider, 'Open-Meteo')
  assert.match(localContextText(result), /seven daily forecasts/)
  assert.match(localContextText(result), /do NOT establish the user is in Toronto/)
})

test('device coordinates are rounded before sharing, and successful weather is cached', async () => {
  let calls = 0
  const fetcher = async (url) => {
    calls += 1
    assert.equal(url.searchParams.get('latitude'), '43.78')
    assert.equal(url.searchParams.get('longitude'), '-79.42')
    return Response.json(weatherData)
  }
  const location = { latitude: 43.78231, longitude: -79.42349 }
  const first = await getLocalContext(location, fetcher)
  const second = await getLocalContext(location, fetcher)
  assert.equal(calls, 1)
  assert.equal(first.source, 'device')
  assert.equal(second.latitude, 43.78)
  assert.equal(first.mapsUrl, 'https://www.google.com/maps/search/?api=1&query=43.78,-79.42')
  assert.equal(first.weather.description, 'Rain')
})

test('weather failure is explicit, never a fabricated or success-shaped forecast', async () => {
  const result = await getLocalContext({ latitude: 44.1, longitude: -79.1 }, async () => new Response('', { status: 503 }))
  assert.equal(result.weather, null)
  assert.match(result.weatherError, /503/)
  assert.match(localContextText(result), /Do not invent weather/)
})

test('incomplete upstream weather is rejected and not cached', async () => {
  const location = { latitude: 44.2, longitude: -79.2 }
  const result = await getLocalContext(location, async () => Response.json({ current: {} }))
  assert.equal(result.weather, null)
  assert.match(result.weatherError, /incomplete/)
  const retry = await getLocalContext(location, async () => Response.json(weatherData))
  assert.equal(retry.weather.temperature, 12)
})

test('invalid location never makes an upstream request', async () => {
  await assert.rejects(getLocalContext({ latitude: 100, longitude: 0 }, () => {
    assert.fail('Must not fetch for invalid coordinates')
  }), /valid numeric/)
})

test('weather descriptions cover snow, rain, storms and unknown codes', () => {
  assert.equal(weatherDescription(0), 'Clear')
  assert.equal(weatherDescription(75), 'Snow')
  assert.equal(weatherDescription(95), 'Thunderstorms')
  assert.equal(weatherDescription(82), 'Rain showers')
  assert.equal(weatherDescription(-1), 'Conditions unavailable')
  assert.equal(weatherDescription(999), 'Conditions unavailable')
})

test('partial weekly data is rejected instead of labeling one day as a week', async () => {
  const result = await getLocalContext({ latitude: 44.31, longitude: -79.31 }, async () => Response.json({
    ...weatherData, daily: { ...weatherData.daily, temperature_2m_max: [15] },
  }))
  assert.equal(result.weather, null)
  assert.match(result.weatherError, /seven-day/)
})

test('Google weather is primary when configured and not kept in the Open-Meteo cache', async () => {
  let googleCalls = 0
  const googlePlatform = {
    status: () => ({ configured: true, revision: 1 }),
    weather: async () => { googleCalls += 1; return { provider: 'Google Weather', daily: Array(7).fill({}) } },
  }
  const noFallback = () => assert.fail('Must not call Open-Meteo when Google succeeds')
  const location = { latitude: 44.32, longitude: -79.32 }
  const first = await getLocalContext(location, noFallback, { googlePlatform })
  await getLocalContext(location, noFallback, { googlePlatform })
  assert.equal(first.weather.provider, 'Google Weather')
  assert.equal(googleCalls, 2)
})

test('Google errors produce a visible labeled Open-Meteo fallback, never false Google success', async () => {
  const googlePlatform = { status: () => ({ configured: true }), weather: async () => { throw new Error('Google rejected access.') } }
  const result = await getLocalContext({ latitude: 44.33, longitude: -79.33 }, async () => Response.json(weatherData), { googlePlatform })
  assert.equal(result.weather.provider, 'Open-Meteo')
  assert.match(result.providerNotice, /Google rejected access/)
  assert.match(localContextText(result), /Showing Open-Meteo instead/)
})
