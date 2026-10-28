import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  define: {
    __AARVIS_TOKEN__: JSON.stringify(process.env.AARVIS_CLI_TOKEN ?? ''),
  },
  server: {
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': 'http://127.0.0.1:4179',
    },
  },
})
