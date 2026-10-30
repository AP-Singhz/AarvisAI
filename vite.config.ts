import { readFileSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Same stable token the Aarvis server uses (scripts/token.mjs), so `npm run dev` and `npm run aarvis:cli`
// started separately still agree, and the phone keeps working across restarts.
function sessionToken() {
  if (process.env.AARVIS_CLI_TOKEN) return process.env.AARVIS_CLI_TOKEN
  try {
    const saved = readFileSync(path.join(process.cwd(), '.aarvis', 'session-token'), 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(saved)) return saved
  } catch { /* not created yet */ }
  return ''
}

export default defineConfig({
  plugins: [react()],
  define: {
    __AARVIS_TOKEN__: JSON.stringify(sessionToken()),
  },
  server: {
    port: 5173,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': 'http://127.0.0.1:4179',
    },
  },
})
