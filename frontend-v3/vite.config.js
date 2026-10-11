import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import wowRecorder from '../client/wow-recorder.js'

// The cooperative-ANPR demo pages (/live/wow, /live/wow/draw) are one source,
// client/src/views/Wow, mounted by both consoles. Their baked footage lives in
// client/public/wow (gitignored, see client/README.md), so this console serves
// it from there in dev and copies it into dist/ on build when present.
const clientDir = fileURLToPath(new URL('../client', import.meta.url))
const wowDir = path.join(clientDir, 'public', 'wow')
const wowAssets = () => {
  let config
  return {
  name: 'wow-assets',
  configResolved(c) {
    config = c
  },
  configureServer(server) {
    // /@fs/ is Vite's own raw-file route: range requests (video seeking) and
    // content types come for free, and it works on Windows paths too.
    server.middlewares.use((req, _res, next) => {
      if (req.url?.startsWith('/wow/')) req.url = `/@fs/${wowDir.replaceAll('\\', '/')}${req.url.slice(4)}`
      next()
    })
  },
  closeBundle() {
    if (config.command !== 'build' || !fs.existsSync(wowDir)) return
    fs.cpSync(wowDir, path.resolve(config.root, config.build.outDir, 'wow'), { recursive: true })
  },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), wowRecorder({ dir: wowDir }), wowAssets()],
  // Wow imports a few files from client/src, whose bare imports would resolve
  // to client/node_modules: a second React copy and "invalid hook call".
  resolve: { dedupe: ['react', 'react-dom', 'react-router-dom', 'lucide-react', 'mapbox-gl'] },
  // The one VITE_MAPBOX_TOKEN lives in client/.env (see client/.env.example).
  envDir: clientDir,
  server: {
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), clientDir] },
    // Fixed, not Vite's auto-picked next-free-port: hlsProxyUrl/recordingMediaUrl
    // (see api.js) deliberately fetch video cross-origin from the backend even
    // in dev, so this origin has to be a known, stable entry in the backend's
    // CORS allowlist (backend/app/main.py) rather than whatever port happened
    // to be free -- a Vite auto-increment here would silently break every video
    // fetch with a CORS error. client/ pins 5175 the same way, so the two
    // consoles can run side by side.
    port: 5174,
    strictPort: true,
    proxy: {
      // The app talks to the backend via relative /api/* paths (see api.js)
      // so the same code works in dev (proxied here) and once built and
      // served by FastAPI directly (same origin, no proxy needed).
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
