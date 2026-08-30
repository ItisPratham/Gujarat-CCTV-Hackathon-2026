import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // 5173 is the default and stays the default, because it is the origin
    // the backend's CORS allow-list names (see backend/app/main.py) -- video
    // is fetched cross-origin from 127.0.0.1:8000 in dev and only that port
    // is permitted. Honouring PORT lets tooling that assigns a port run a
    // second instance alongside one that already holds 5173; everything
    // except cross-origin video works there.
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
    proxy: {
      // The app talks to the backend via relative /api/* paths (see api.js)
      // so the same code works in dev (proxied here) and once built and
      // served by FastAPI directly (same origin, no proxy needed).
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
