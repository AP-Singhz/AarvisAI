import { createServer, request as proxyRequest } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const port = Number(process.env.AARVIS_WEB_PORT ?? 5173)
const backendPort = Number(process.env.AARVIS_CLI_PORT ?? 4179)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm' }

const server = createServer((request, response) => {
  let url
  try { url = new URL(request.url, 'http://localhost') }
  catch { response.writeHead(400).end('Invalid request URL'); return }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
    const upstream = proxyRequest({
      hostname: '127.0.0.1', port: backendPort, path: request.url, method: request.method, headers: request.headers,
    }, (incoming) => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers)
      incoming.pipe(response)
    })
    upstream.on('error', () => {
      if (response.destroyed || response.writableEnded) return
      if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify({ error: 'Aarvis backend is restarting or unavailable. It will reconnect automatically; check the launcher terminal if this persists.' }))
    })
    request.on('aborted', () => upstream.destroy())
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
    return
  }
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405).end(); return }
  let file
  try {
    const pathname = decodeURIComponent(url.pathname)
    file = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`)
    if (!file.startsWith(`${root}${path.sep}`)) { response.writeHead(403).end(); return }
    if (!statSync(file).isFile()) throw new Error('Not a file')
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found')
    return
  }
  response.writeHead(200, {
    'Content-Type': types[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'X-Aarvis-App': 'production',
  })
  if (request.method === 'HEAD') { response.end(); return }
  const stream = createReadStream(file)
  stream.on('error', () => response.destroy())
  stream.pipe(response)
})
server.on('error', (error) => { console.error(`[Aarvis] Web server: ${error.message}`); process.exitCode = 1 })
server.listen(port, '127.0.0.1', () => console.log(`Aarvis ready at http://localhost:${port} (production build)`))
const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
