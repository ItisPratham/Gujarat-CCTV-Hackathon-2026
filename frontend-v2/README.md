# Sentinel operator console

This is the active React operator console for the Sentinel Phase 1 application. It provides the registry/GIS, live viewer, watchlist, alerts, vehicle journey, and analytics controls backed by the unversioned FastAPI `/api` surface.

Its existence does not mean Module 1 is complete. Camera-type and coverage GIS layers, complete health/maintenance semantics, registry export, RBAC, and audit remain open in `docs/requirements.md`.

## Prerequisites

- Node.js `^20.19.0` or `>=22.12.0` (required by Vite 8)
- npm (the exact dependency graph is locked in `package-lock.json`)
- the backend running at `http://127.0.0.1:8000`

## Development

```bash
# from the repository root
cd frontend-v2
npm ci
npm run dev
```

Open the URL printed by Vite. Development API requests are proxied to the local backend by `vite.config.js`.

## Verification and production build

```bash
cd frontend-v2
npm ci
npm run lint
npm run build
```

The production build is written to `frontend-v2/dist/`. Start the FastAPI backend afterward and open `http://127.0.0.1:8000/`; the backend serves that build at `/` and keeps the vanilla fallback at `/legacy`.

Lint and build only prove that the console compiles. They do not prove live-feed availability, workflow correctness, browser compatibility, accessibility, RBAC, or any Module 1 checkpoint. Record separate redacted UI evidence for those claims.

## Security boundary

The current API has no authentication and returns raw stream endpoint fields in camera responses. Use this console only in a trusted local environment until the API separates authorised source endpoints from ordinary camera metadata and implements RBAC/audit. Do not place endpoint values, observed vehicle identifiers, screenshots of government data, or footage in fixtures or committed evidence.
