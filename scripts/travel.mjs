// Location awareness: knows where the user is (phone reports + iOS Shortcuts geofence), notices when they leave
// home, and works out when to leave for upcoming calendar events using live traffic from Google Routes.
const toRad = (deg) => (deg * Math.PI) / 180

export function distanceMeters(a, b) {
  const dLat = toRad(b.latitude - a.latitude)
  const dLng = toRad(b.longitude - a.longitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

export const mapsLink = (destination, origin) => {
  const params = new URLSearchParams({ api: '1', destination, travelmode: 'driving' })
  if (origin) params.set('origin', typeof origin === 'string' ? origin : `${origin.latitude},${origin.longitude}`)
  return `https://www.google.com/maps/dir/?${params}`
}

const HOME_RADIUS = 200
const LEFT_RADIUS = 400
const FRESH_MS = 20 * 60_000

export function createTravel({ db, google, googlePlatform, push, fetcher = fetch, now = () => Date.now() }) {
  const routeCache = new Map()

  // Free OpenStreetMap geocoding (Google Geocoding is not enabled on most keys). Cached forever per address.
  async function geocode(address) {
    const clean = String(address ?? '').trim()
    if (!clean) return null
    const cached = db.kv.get(`geo:${clean.toLowerCase()}`)
    if (cached) return cached
    const response = await fetcher(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(clean)}`, {
      headers: { 'User-Agent': 'AarvisAI/1.0 (personal assistant)' }, signal: AbortSignal.timeout(10_000),
    })
    const [first] = await response.json().catch(() => [])
    if (!first) return null
    const point = { latitude: Number(first.lat), longitude: Number(first.lon), label: first.display_name }
    db.kv.set(`geo:${clean.toLowerCase()}`, point)
    return point
  }

  async function home(settings) {
    return settings.homeAddress ? geocode(settings.homeAddress) : null
  }

  // Best guess of where the user is: a fresh phone fix, otherwise home.
  async function whereIs(userId, settings) {
    const latest = db.locations.latest(userId)
    if (latest && now() - Date.parse(`${latest.createdAt.replace(' ', 'T')}Z`) < FRESH_MS) return { ...latest, kind: 'live' }
    const point = await home(settings)
    return point ? { ...point, kind: 'home', address: settings.homeAddress } : null
  }

  async function route(origin, destination) {
    const key = `${origin.latitude?.toFixed?.(3) ?? origin}|${destination}`
    const hit = routeCache.get(key)
    if (hit && now() - hit.at < 8 * 60_000) return hit.value
    const value = await googlePlatform.route(origin.latitude !== undefined ? { latitude: origin.latitude, longitude: origin.longitude } : origin, destination)
    routeCache.set(key, { at: now(), value })
    return value
  }

  // Next timed calendar event (within `hours`) that has a location to drive to.
  async function nextDestination(hours = 6) {
    if (!google.status().connected) return null
    const from = new Date(now())
    const to = new Date(now() + hours * 3_600_000)
    const events = await google.listEvents(from.toISOString(), to.toISOString(), 10)
    return events.find((event) => !event.allDay && event.location && Date.parse(event.start) > now()) ?? null
  }

  async function planTrip(userId, settings, { destination, arriveBy } = {}) {
    const origin = await whereIs(userId, settings)
    if (!origin) return { error: 'I do not know where you are. Open Aarvis on your phone with location on, or set your home address in Agent settings.' }
    let event = null
    let target = destination
    let arrival = arriveBy ? Date.parse(arriveBy) : null
    if (!target) {
      event = await nextDestination(24)
      if (!event) return { error: 'No upcoming calendar event with a location in the next 24 hours.' }
      target = event.location
      arrival = Date.parse(event.start)
    }
    const trip = await route(origin, target)
    const buffer = 10
    const leaveAt = arrival ? arrival - (trip.durationMinutes + buffer) * 60_000 : null
    return {
      from: origin.kind === 'live' ? 'your current location' : `home (${settings.homeAddress})`,
      to: target, event: event ? { title: event.title, start: event.start } : null,
      driveMinutes: trip.durationMinutes, distanceKm: trip.distanceKm, via: trip.summary,
      leaveBy: leaveAt ? new Date(leaveAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null,
      leaveInMinutes: leaveAt ? Math.round((leaveAt - now()) / 60_000) : null,
      mapsUrl: mapsLink(target, origin.kind === 'live' ? origin : settings.homeAddress),
      note: 'Live traffic from Google Maps, includes a 10 minute buffer.',
    }
  }

  async function notify(userId, title, body, data) {
    db.feed.add(userId, { kind: 'travel', title, body, data, priority: 'high' })
    await push.send({ title, body, kind: 'reminder', text: body, url: data?.mapsUrl }).catch(() => false)
  }

  // Called for every location report. Detects leaving / arriving home and sends the route for what is next.
  async function onLocation(user, point, { event } = {}) {
    const settings = db.settings.all(user.id)
    if (point.latitude !== undefined) db.locations.add(user.id, point)
    const homePoint = await home(settings).catch(() => null)
    const state = db.kv.get(`presence:${user.id}`) ?? { atHome: null }
    let atHome = state.atHome
    if (event === 'leave') atHome = false
    else if (event === 'arrive') atHome = true
    else if (homePoint && point.latitude !== undefined) {
      const distance = distanceMeters(homePoint, point)
      if (distance < HOME_RADIUS) atHome = true
      else if (distance > LEFT_RADIUS) atHome = false
    }
    db.kv.set(`presence:${user.id}`, { atHome, at: now() })
    const wasHome = event === 'leave' ? state.atHome !== false : state.atHome === true
    if (wasHome && atHome === false && settings.leaveAlerts) {
      const next = await nextDestination(8).catch(() => null)
      if (next) {
        const trip = await planTrip(user.id, settings, {}).catch((error) => ({ error: error.message }))
        if (!trip.error) {
          await notify(user.id, `Heading to ${next.title}?`, `${trip.driveMinutes} min to ${trip.to} via ${trip.via || 'the fastest route'}. ${trip.leaveInMinutes > 0 ? `You're ${trip.leaveInMinutes} min early.` : trip.leaveInMinutes < -5 ? `Running about ${-trip.leaveInMinutes} min late.` : 'Right on time.'}`, { mapsUrl: trip.mapsUrl })
          return { left: true, trip }
        }
      }
      await notify(user.id, 'You left home', 'Safe travels. Tell me where you are headed and I will get you the route.', null)
      return { left: true }
    }
    return { atHome }
  }

  // Runs every couple of minutes: warns before it is time to leave for a located event.
  async function tick() {
    const owner = db.users.owner()
    if (!owner) return
    const settings = db.settings.all(owner.id)
    if (!settings.leaveAlerts || !googlePlatform.status().configured) return
    const next = await nextDestination(4)
    if (!next) return
    const trip = await planTrip(owner.id, settings, {})
    if (trip.error || trip.leaveInMinutes === null) return
    for (const [stage, threshold] of [['soon', 20], ['now', 0]]) {
      const key = `${next.id}:${stage}`
      if (trip.leaveInMinutes > threshold || db.seen.has('leave', key)) continue
      db.seen.add('leave', key)
      if (stage === 'soon' && trip.leaveInMinutes < 0) continue
      await notify(owner.id,
        stage === 'now' ? `Time to leave for ${next.title}` : `Leave in ${trip.leaveInMinutes} min for ${next.title}`,
        `${trip.driveMinutes} min drive to ${trip.to} via ${trip.via || 'the fastest route'} with current traffic. Leave by ${trip.leaveBy}.`,
        { mapsUrl: trip.mapsUrl })
      break
    }
  }

  return { geocode, whereIs, planTrip, onLocation, tick, nextDestination }
}
