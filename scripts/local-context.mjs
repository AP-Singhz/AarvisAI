const toronto = { latitude: 43.6532, longitude: -79.3832 }
const cache = new Map()

export function validLocation(location) {
  return location === undefined || location === null || (
    typeof location === 'object' &&
    typeof location.latitude === 'number' && Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90 &&
    typeof location.longitude === 'number' && Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180
  )
}

export function weatherDescription(code) {
  if (code === 0) return 'Clear'
  if ([1, 2, 3].includes(code)) return 'Partly cloudy or overcast'
  if (code === 45 || code === 48) return 'Fog'
  if (code >= 51 && code <= 57) return 'Drizzle'
  if (code >= 61 && code <= 67) return 'Rain'
  if (code >= 71 && code <= 77) return 'Snow'
  if (code >= 80 && code <= 82) return 'Rain showers'
  if (code === 85 || code === 86) return 'Snow showers'
  if (code >= 95 && code <= 99) return 'Thunderstorms'
  return 'Conditions unavailable'
}

export async function getLocalContext(location, fetcher = fetch, { googlePlatform } = {}) {
  if (!validLocation(location)) throw new Error('Location must contain valid numeric latitude and longitude.')
  const coordinates = location
    ? { latitude: Number(location.latitude.toFixed(2)), longitude: Number(location.longitude.toFixed(2)) }
    : toronto
  const googleStatus = googlePlatform?.status()
  const key = `${coordinates.latitude},${coordinates.longitude}:${googleStatus?.configured ? 'google' : 'open'}:${googleStatus?.revision ?? 0}`
  const context = {
    ...coordinates,
    source: location ? 'device' : 'default',
    label: location ? 'Your approximate device location' : 'Toronto, GTA (default, not your detected location)',
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${coordinates.latitude},${coordinates.longitude}`,
  }
  const saved = cache.get(key)
  if (!googleStatus?.configured && saved && Date.now() - saved.savedAt < 600_000) return { ...context, weather: saved.weather, weatherError: '', providerNotice: '' }
  let providerNotice = ''
  if (googleStatus?.configured) {
    try {
      return { ...context, weather: await googlePlatform.weather(coordinates), weatherError: '', providerNotice: '' }
    } catch (error) {
      providerNotice = `${error instanceof Error ? error.message : 'Google Weather failed.'} Showing Open-Meteo instead.`
      console.error(`[Aarvis] ${providerNotice}`)
    }
  }
  try {
    const url = new URL('https://api.open-meteo.com/v1/forecast')
    url.search = new URLSearchParams({
      ...Object.fromEntries(Object.entries(coordinates).map(([name, value]) => [name, String(value)])),
      current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
      timezone: 'America/Toronto',
      forecast_days: '7',
    }).toString()
    const response = await fetcher(url, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`Open-Meteo returned HTTP ${response.status}.`)
    const data = await response.json()
    const current = data.current
    const daily = data.daily
    const values = [current?.temperature_2m, current?.apparent_temperature, current?.weather_code,
      current?.wind_speed_10m, daily?.temperature_2m_max?.[0], daily?.temperature_2m_min?.[0],
      daily?.precipitation_probability_max?.[0]]
    if (!values.every((value) => typeof value === 'number' && Number.isFinite(value)) ||
      typeof current?.time !== 'string' || !Number.isFinite(Date.parse(current.time)) || !Array.isArray(daily?.time) || daily.time.length !== 7) {
      throw new Error('Open-Meteo returned incomplete weather data.')
    }
    const forecast = daily.time.map((date, index) => {
      const values = [daily.temperature_2m_max?.[index], daily.temperature_2m_min?.[index], daily.precipitation_probability_max?.[index], daily.weather_code?.[index]]
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(Date.parse(daily.time[0]) + index * 86_400_000).toISOString().slice(0, 10) !== date ||
        !values.every((value) => typeof value === 'number' && Number.isFinite(value)) || values[0] < values[1] || values[2] < 0 || values[2] > 100) {
        throw new Error('Open-Meteo returned an incomplete seven-day forecast.')
      }
      return { date, high: values[0], low: values[1], rainChance: values[2], code: values[3], description: weatherDescription(values[3]) }
    })
    const weather = {
      temperature: current.temperature_2m,
      feelsLike: current.apparent_temperature,
      description: weatherDescription(current.weather_code),
      windKmh: current.wind_speed_10m,
      high: daily.temperature_2m_max[0],
      low: daily.temperature_2m_min[0],
      rainChance: daily.precipitation_probability_max[0],
      date: daily.time[0],
      time: current.time,
      timezone: 'America/Toronto',
      fetchedAt: new Date().toISOString(),
      provider: 'Open-Meteo', daily: forecast,
    }
    if (cache.size >= 100) cache.delete(cache.keys().next().value)
    cache.set(key, { weather, savedAt: Date.now() })
    return { ...context, weather, weatherError: '', providerNotice }
  } catch (error) {
    const weatherError = `Weather unavailable: ${error instanceof Error ? error.message : 'Open-Meteo request failed.'}`
    console.error(`[Aarvis] ${weatherError}`)
    return { ...context, weather: null, weatherError, providerNotice }
  }
}

export function localContextText(context) {
  return [
    `Location: ${context.label}; latitude ${context.latitude}, longitude ${context.longitude}.`,
    'Device coordinates are approximate, not a street address. Default Toronto coordinates do NOT establish the user is in Toronto. If the source is default, explicitly say Toronto is only the default weather city, and the user location is unknown. Never say you know the user is in the Toronto area without device coordinates.',
    `Google Maps location link (open only on user request): ${context.mapsUrl}. Travel times require an actual Google Routes result, never infer them from weather or saved places.`,
    context.weather
      ? `${context.weather.provider} weather (Celsius, km/h): ${JSON.stringify(context.weather)}. This includes seven daily forecasts starting on the stated date. Use the actual matching date for tomorrow/weekday/week questions; never invent forecasts beyond this range. ${context.providerNotice ?? ''}`
      : `${context.weatherError} Do not invent weather conditions.`,
  ].join(' ')
}
