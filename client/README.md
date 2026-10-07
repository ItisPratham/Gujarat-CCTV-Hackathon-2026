# Operator console (client)

A second operator console, alongside `frontend-v3/`. It provides the registry and GIS map, the live video wall, watchlist, alerts, vehicle journey search, offline forensic search (Investigate), the analytics controls — including ANPR with the fine-tuned vehicle model — and the Copilot assistant, all backed by the FastAPI `/api` surface.

**It runs on its own dev server (port 5175).** FastAPI mounts `frontend-v3/dist/` at `/` — see `_REACT_DIST_DIR` in `backend/app/main.py` — so `http://127.0.0.1:8000/` is frontend-v3, not this console. Both consoles talk to the same backend and can run at the same time. Code comments here that mention `frontend-v5` refer to the console this one was ported from, which lives in a separate repository.

## Directory map

| Path | Contents |
|---|---|
| `src/views/Live/` | Video wall, focused player, per-camera analytics toggles, detector view |
| `src/views/Registry/` | Camera list, GIS map, gap analysis, health and maintenance history, create/edit modals |
| `src/views/Journey/` | Vehicle journey — plate search, chronological timeline, numbered route map |
| `src/views/Alerts/` | Alert queue with acknowledge/resolve |
| `src/views/Watchlist/` | Watchlist CRUD and bulk import |
| `src/views/Investigate/` | Recording upload, ingest runs, plate and person search, bbox overlay player |
| `src/views/Admin/` | Access administration, catalogue sources, and the demo/government mode toggles when the backend has those modes (they are hidden otherwise) |
| `src/views/Auth/` | Sign-in and registration request |
| `src/context/` | Auth, cameras, alerts, departments — shared state |
| `src/hooks/` | HLS and WebRTC players, polling, visibility, GSAP reveals |
| `src/components/` | Map, status marks, modals, toasts, lightbox, log panel, Copilot launcher |
| `src/lib/` | Plate formatting (`plate.js`), Mapbox setup, analytics-status, notifications, Copilot client, posters |

## Prerequisites

- Node.js `^20.19.0` or `>=22.12.0` (required by Vite 8)
- npm — the exact dependency graph is locked in `package-lock.json`
- The backend running at `http://127.0.0.1:8000`

### Map token

The registry map, location picker and journey route map use Mapbox. Copy `client/.env.example` to `client/.env` and set `VITE_MAPBOX_TOKEN`. `client/.env` is gitignored and must stay local. Without a token those views show a "Set `VITE_MAPBOX_TOKEN`" placeholder; everything else works.

A `VITE_*` value is compiled into the browser bundle, so it is visible to anyone who loads the console. Use a public, URL-restricted Mapbox token here — never a secret key.

## Development

```bash
npm --prefix client ci
npm --prefix client run dev
```

Opens on **http://localhost:5175**. API requests are proxied to the local backend by `vite.config.js`.

### Why the port is fixed

`vite.config.js` sets `port: 5175` with `strictPort: true`. This is deliberate. `hlsProxyUrl` and `recordingMediaUrl` in `src/api.js` fetch video **cross-origin from the backend even in development**, so this origin has to be a known, stable entry in the backend's CORS allowlist (`backend/app/main.py`). If Vite were allowed to auto-increment to the next free port, every video fetch would fail with an opaque CORS error.

`frontend-v3`'s dev server pins 5174 the same way, so the two consoles can run at the same time against one backend.

## Verification and production build

```bash
npm --prefix client ci
npm --prefix client run lint
npm --prefix client run build
```

The build is written to `client/dist/`. The backend does not mount it; use the dev server above to run this console.

Lint and build only prove the console compiles. They do not prove live-feed availability, browser compatibility, or accessibility. Record separate browser evidence for any UI claim.

## Security boundary

The console requires an approved account. UI controls reflect the role and clearance model, **but the backend is the enforcement point** — never rely on a hidden control for access control.

Camera responses expose only capability flags (`stream_available`, `analytics_stream_available`, `webrtc_preview_available`). Video is fetched through authenticated, department-checked HLS or WHEP relays; raw camera endpoints never reach the browser.

The Copilot launcher appears only when the backend reports the assistant available — that is, when `OPENROUTER_API_KEY` is set in `backend/.env`. The key stays server-side.

The current password/session mechanism is for a trusted demo, not production SSO. Do not place credentials, endpoint values, observed vehicle identifiers, screenshots of government data, or footage into fixtures or committed evidence.

## Design system

The visual and interaction direction is documented in [`/DESIGN.md`](../DESIGN.md). One consequence worth knowing when editing: thumbnails in the Investigate results grid use `object-fit: contain`, not `cover`. A track crop is already cut tight to its detection box, so `cover` would crop it a second time and a tall subject would lose its head and wheels.
