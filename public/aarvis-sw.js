const CACHE = 'aarvis-phone-v2'
const NETWORK_TIMEOUT_MS = 6000

// Push: Aarvis "calls" by sending a notification; tapping it opens the app on its incoming-call screen.
self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { /* plain text push */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Aarvis', {
    body: data.body || 'Incoming call from Aarvis.',
    icon: '/aarvis-icon.svg',
    badge: '/aarvis-icon.svg',
    tag: `aarvis-${data.kind || 'call'}`,
    renotify: true,
    requireInteraction: true,
    data: { kind: data.kind || 'call', text: data.text || '', url: typeof data.url === 'string' && data.url.startsWith('https://www.google.com/maps/') ? data.url : '' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { kind, text, url } = event.notification.data || {}
  if (url) {
    event.waitUntil(self.clients.openWindow(url))
    return
  }
  const target = `/?call=${encodeURIComponent(kind || 'call')}${text ? `&text=${encodeURIComponent(text)}` : ''}`
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        client.postMessage({ type: 'call', kind, text })
        return client.focus()
      }
    }
    return self.clients.openWindow(target)
  })())
})

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

// Network first so updates always win; the cache is only a fallback when the PC cannot be reached.
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return

  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS)
      const fresh = await fetch(request, { signal: controller.signal })
      clearTimeout(timer)
      if (fresh.ok) await cache.put(request, fresh.clone())
      return fresh
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' })
        ?? (request.mode === 'navigate' ? await cache.match('/') : undefined)
      if (cached) return cached
      throw error
    }
  })())
})
