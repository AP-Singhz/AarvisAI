import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const numeric = (value) => typeof value === 'number' && Number.isFinite(value)

export function createGooglePlatform(projectRoot, fetcher = fetch, vault = null) {
  const file = path.join(projectRoot, '.aarvis', 'google-platform.json')
  let saved = {}
  let revision = 0
  if (existsSync(file)) {
    try {
      saved = vault ? vault.readJson(file, {}) : JSON.parse(readFileSync(file, 'utf8'))
      if (!saved || typeof saved !== 'object' || (saved.apiKey !== undefined && typeof saved.apiKey !== 'string')) throw new Error('Invalid key settings.')
    } catch {
      throw new Error('Google Maps Platform settings could not be read. Repair .aarvis/google-platform.json; it has not been overwritten.')
    }
  }
  const key = () => saved.apiKey || process.env.GOOGLE_MAPS_API_KEY || ''
  function status() {
    return {
      configured: Boolean(key()), revision,
      source: saved.apiKey ? 'saved' : process.env.GOOGLE_MAPS_API_KEY ? 'environment' : 'none',
      weather: key() ? 'google' : 'open-meteo',
      routes: key() ? 'google' : 'maps-link',
      requirements: 'Google Cloud billing, Weather API and Routes API must be enabled. Calendar/Gmail OAuth is separate.',
    }
  }
  function configure(apiKey) {
    if (typeof apiKey !== 'string' || (apiKey !== '' && !/^[A-Za-z0-9_-]{20,200}$/.test(apiKey))) {
      throw new Error('Enter a valid Google Maps Platform API key, or leave blank to remove the locally saved key.')
    }
    mkdirSync(path.dirname(file), { recursive: true })
    const next = apiKey ? { apiKey } : {}
    if (vault) vault.writeJson(file, next)
    else {
      writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    }
    saved = next
    revision += 1
    return status()
  }
  async function request(url, options = {}) {
    if (!key()) throw new Error('Add a Google Maps Platform API key in Connections > Google Maps.')
    let response
    try {
      response = await fetcher(url, {
        ...options,
        headers: { 'X-Goog-Api-Key': key(), ...options.headers },
        signal: AbortSignal.timeout(12_000),
      })
    } catch (error) {
      throw new Error(error?.name === 'TimeoutError' ? 'Google Maps Platform timed out. Try again.' : 'Google Maps Platform could not be reached. Check your internet connection.')
    }
    if (!response.ok) {
      // Do not echo provider payloads or request URLs that might contain credentials or addresses.
      if (response.status === 401 || response.status === 403) throw new Error('Google rejected access. Check the API key restrictions, enabled APIs and billing in Google Cloud.')
      if (response.status === 429) throw new Error('Google API quota exceeded. Check your project quotas or try later.')
      throw new Error(`Google Maps Platform returned HTTP ${response.status}.`)
    }
    try { return await response.json() } catch { throw new Error('Google Maps Platform returned an unreadable response.') }
  }
  async function weather(location) {
    const params = new URLSearchParams({
      'location.latitude': String(location.latitude), 'location.longitude': String(location.longitude),
      unitsSystem: 'METRIC', languageCode: 'en',
    })
    const [current, forecast] = await Promise.all([
      request(`https://weather.googleapis.com/v1/currentConditions:lookup?${params}`),
      request(`https://weather.googleapis.com/v1/forecast/days:lookup?${params}&days=7&pageSize=7`),
    ])
    if (!Array.isArray(forecast.forecastDays) || forecast.forecastDays.length !== 7) throw new Error('Google Weather did not return seven forecast days.')
    const daily = forecast.forecastDays.map((day) => {
      const date = day.displayDate
      const condition = day.daytimeForecast?.weatherCondition ?? day.nighttimeForecast?.weatherCondition
      const chances = [day.daytimeForecast?.precipitation?.probability?.percent, day.nighttimeForecast?.precipitation?.probability?.percent].filter(numeric)
      if (!date || ![date.year, date.month, date.day, day.maxTemperature?.degrees, day.minTemperature?.degrees].every(numeric) ||
        day.maxTemperature.unit !== 'CELSIUS' || day.minTemperature.unit !== 'CELSIUS' || !condition?.description?.text || !chances.length) {
        throw new Error('Google Weather returned an incomplete daily forecast.')
      }
      return {
        date: `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`,
        high: day.maxTemperature.degrees, low: day.minTemperature.degrees,
        description: condition.description.text, code: condition.type,
        rainChance: Math.max(...chances),
      }
    })
    if (daily.some((day, index) => !Number.isFinite(Date.parse(day.date)) ||
      new Date(Date.parse(daily[0].date) + index * 86_400_000).toISOString().slice(0, 10) !== day.date ||
      day.high < day.low || day.rainChance < 0 || day.rainChance > 100)) throw new Error('Google Weather returned invalid forecast dates or values.')
    if (![current.temperature?.degrees, current.feelsLikeTemperature?.degrees, current.wind?.speed?.value].every(numeric) ||
      current.temperature.unit !== 'CELSIUS' || current.feelsLikeTemperature.unit !== 'CELSIUS' ||
      current.wind.speed.unit !== 'KILOMETERS_PER_HOUR' || !current.weatherCondition?.description?.text || !Number.isFinite(Date.parse(current.currentTime))) {
      throw new Error('Google Weather returned incomplete current conditions.')
    }
    return {
      temperature: current.temperature.degrees, feelsLike: current.feelsLikeTemperature.degrees,
      description: current.weatherCondition.description.text, windKmh: current.wind.speed.value,
      ...{ high: daily[0].high, low: daily[0].low, rainChance: daily[0].rainChance, date: daily[0].date },
      time: current.currentTime, timezone: current.timeZone?.id ?? 'America/Toronto',
      fetchedAt: new Date().toISOString(), provider: 'Google Weather', daily,
    }
  }
  async function route(origin, destination) {
    if (!origin) throw new Error('Choose a starting place or allow device location to calculate an ETA.')
    const waypoint = (value) => typeof value === 'string'
      ? { address: value }
      : { location: { latLng: { latitude: value.latitude, longitude: value.longitude } } }
    const result = await request('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.distanceMeters,routes.description' },
      body: JSON.stringify({
        origin: waypoint(origin), destination: waypoint(destination), travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE', computeAlternativeRoutes: false, languageCode: 'en-CA', units: 'METRIC',
      }),
    })
    const first = result.routes?.[0]
    const duration = typeof first?.duration === 'string' && /^(\d+(?:\.\d+)?)s$/.exec(first.duration)
    if (!duration || !numeric(first.distanceMeters) || first.distanceMeters < 0) throw new Error('Google Routes did not return a usable driving route.')
    return {
      provider: 'Google Maps', durationMinutes: Math.ceil(Number(duration[1]) / 60),
      distanceKm: Math.round(first.distanceMeters / 100) / 10,
      summary: typeof first.description === 'string' ? first.description : '',
      trafficAware: true, checkedAt: new Date().toISOString(),
    }
  }
  return { status, configure, weather, route }
}
