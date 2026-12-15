import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `npm run dev` serves the UI on :5173 and passes the API to `pitwall serve` on :7777.
const server = 'http://127.0.0.1:7777'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': server,
      '/mcp': server,
      '/ws': { target: server, ws: true },
    },
  },
})
