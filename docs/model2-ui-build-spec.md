# Model 2 Operator Console: UI Build Spec

Status: implemented and merged. This records what was built and why, not a
forward-looking plan — see `PROJECT_STATE.md` for current status and
`docs/model2-build-spec.md` for the backend vertical slice this UI sits on.

## Stack

React 19 + Vite, `react-router-dom` v7, `react-leaflet` v5, `hls.js` v1.7.
No TypeScript, Tailwind, Redux, or SSR — the spec's original React 18 target
moved to 19 because Vite's current template and react-leaflet 5/react-router
7 pull it in with no conflicts. Lives at `frontend-v2/`; the vanilla Model 1
UI (`frontend/`) stays reachable at `/legacy` as a fallback.

## Routes

`/live` (default), `/alerts`, `/journey` and `/journey/:plate`, `/watchlist`,
`/registry/*` (nested: camera list, GIS map, gap analysis — the ported
Model 1 UI).

## Backend prerequisites this UI depends on

- `GET /api/vehicles/{plate}/journey` — ordered stops for the Journey view
- `AlertOut` enriched with joined `plate`, `camera_name`, `location_text`,
  `department`, `reason_code`, `severity` (see `backend/app/routers/alerts.py`)
- `cameras.analytics_enabled` column + auto-start supervisor (§2.4 of
  `docs/model2-build-spec.md`) — the Live view's ANPR toggle sets this column
  rather than starting a worker directly
- `backend/app/routers/hls_proxy.py` — see below

## Live view

`frontend-v2/src/views/Live/`: `LiveView.jsx` (orchestrator), `CameraTile.jsx`,
`FocusedPlayer.jsx`, `AnalyticsToggle.jsx`, plus `hooks/useHlsPlayer.js` and
`hooks/useVisibility.js`.

- Grid of `CameraTile`s; clicking one promotes it to a large `FocusedPlayer`
  and demotes the rest to a strip, with a right panel (metadata badges,
  `AnalyticsToggle`, recent sightings linking into Journey).
- Global concurrency cap of 9 concurrent `hls.js` instances (shared between
  the focused player and the strip) — the focused camera always gets a slot;
  remaining slots go to strip tiles currently visible in the viewport
  (`useVisibility`, an `IntersectionObserver` wrapper). Scrolling
  mounts/unmounts players as tiles enter/leave the viewport; `useHlsPlayer`
  tears down (`hls.destroy()`, never just pauses) whenever its `src` goes
  null, which is the only thing that ever unmounts a player.
- `FocusedPlayer` surfaces hls.js's own `.latency` estimate as `live −Ns`
  rather than hiding HLS's inherent 6-15s latency.
- `AnalyticsToggle`: ANPR row toggles the persistent `analytics_enabled`
  column via `PUT /api/cameras/:id` (the auto-start supervisor acts on it);
  Person row does a direct start/stop against `/api/analytics/start|stop`
  since person-counting has no persistent intent column. Both rows poll
  `GET /api/analytics/status/:camera_id` every 5s for their running state.

### HLS proxy (`backend/app/routers/hls_proxy.py`)

Not in the original plan — added after live-browser testing showed the
sandbox's gateway sends a **duplicated** `Access-Control-Allow-Origin`
header (`*, *`) on every response, confirmed with `curl -v` against the raw
stream URL, not a proxy artifact. That's malformed per the CORS spec, and
every CORS-enforcing browser rejects it outright: hls.js could never load
`camera.hls_url` directly from a browser, even though the same URL works
fine for OpenCV/ffmpeg (which don't enforce CORS) in the ANPR/person
workers.

The proxy relays the m3u8 playlists and segments through the backend
(`/api/hls/{camera_id}/{filename}`), so the browser only ever talks to our
own origin. It holds one persistent `httpx.AsyncClient` per camera so the
gateway's `cookieCheck` cookie (set on the first redirect) is still present
on later segment requests, and caches each camera's `hls_url` in memory
after the first DB lookup — the sandbox streams are low-latency HLS with
~0.3s parts, and a DB round trip on every single part request is latency
that window can't spare. `frontend-v2/src/api.js`'s `hlsProxyUrl()` is the
only thing that constructs the proxied URL; `CameraTile`/`FocusedPlayer`
never reference `camera.hls_url` directly for playback.

Known characteristic, not a bug: occasional `502` responses appear in the
browser console during playback (an upstream LL-HLS part can expire in the
few hundred ms between the playlist listing it and the proxy fetching it).
hls.js's own retry/skip logic absorbs these — verified via Playwright that
the video element still reaches `readyState 4` (`HAVE_ENOUGH_DATA`) with
`currentTime` advancing normally.

## Out of scope (deliberately)

Next.js/SSR, WebSockets/SSE (polling is sufficient here), face recognition,
video recording/clip export/playback of past footage, responsive layout
below tablet width, authentication/per-role views.

## Verification

`backend/scripts/smoke_test.py` covers every backend endpoint (12/12
passing). The React UI itself was verified with Playwright against the live
sandbox: grid render and cap-9 enforcement, click-to-focus and back-to-grid,
real HLS playback through the proxy (readyState/currentTime confirmed,
multiple cameras), tile mount/unmount on scroll, the ANPR toggle's
persisted round trip (`PUT` → context refresh → checkbox reflects the new
`analytics_enabled`, confirmed on a ~2s refresh cycle), and the right
panel's recent-sightings list.
