# Frontend v3 — Operator Console Reskin

Status: Implemented  
Parent: [architecture.md](architecture.md)

## Overview

`frontend-v3` is a full visual reskin of the Sentinel operator console (formerly `frontend-v2`, removed 2026-09-09), applying a cinematic dark theme inspired by the Razorpay Buildathon aesthetic. It shares the same React component structure, routing, and API contracts as v2 — only the design language, typography, and interaction layer differ.

## Motivation

The Phase 1 operator console (v2) uses a utilitarian cool-gray palette optimised for legibility. For the hackathon demo and presentation, a more premium, cinematic look was needed — one that conveys the scale and seriousness of the surveillance platform while still meeting all operator UX requirements.

## Design Language

### Color System

A warm near-black ink palette with parchment text hierarchy and gold accent:

| Role | Token | Value |
|------|-------|-------|
| Background | `--ink-900` | `hsl(220 30% 4%)` |
| Panel surface | `--ink-800` | `hsl(220 24% 7%)` |
| Elevated surface | `--ink-700` | `hsl(220 20% 11%)` |
| Border | `--ink-600` | `hsl(220 16% 18%)` |
| Muted text | `--haze-400` | `hsl(35 10% 50%)` |
| Secondary text | `--haze-300` | `hsl(35 18% 72%)` |
| Primary text | `--haze-100` | `hsl(35 40% 92%)` |
| Gold accent | `--entity` | `hsl(35 70% 60%)` |
| Active gold | `--entity-bright` | `hsl(35 80% 72%)` |

Status colours remain semantic: green (nominal), amber (degraded), red (critical).

### Typography

- **Display / body**: Inter (400-900 weights) replacing Instrument Sans
- **Data / monospace**: IBM Plex Mono (400-500 weights) retained
- Tight letter-spacing on display text (`-0.03em`), relaxed on labels (`0.1em`)

### Shape Language

Sharp border-radius throughout (3-4px), contrasting with rounded/pill shapes. Matches the Buildathon's precise, editorial aesthetic.

- `--radius: 4px` — panels, cards, modals
- `--radius-control: 3px` — buttons, inputs, badges
- `--radius-video: 3px` — camera tiles, video players

### Film Grain Overlay

SVG fractal noise texture on `body::after` at 3.5% opacity. It is static: the original stepped jitter animation forced a full-viewport repaint over every video tile on each step, which is the wrong trade for a console that stays open all shift.

## Animation System

### GSAP Stagger Reveals

Custom `useGsapReveal` hook (`src/hooks/useGsapReveal.js`) applies staggered fade-up + scale entrance animations to grid children.

Used in:
- **Live view** camera grid/strip (35ms stagger, 0.45s duration)
- **Investigate** results grid (50ms stagger)
- **Alerts** table rows (30ms stagger)
- **Watchlist** table rows (30ms stagger)
- **Admin** user cards (60ms stagger)

### CSS Micro-Interactions

| Element | Hover | Press |
|---------|-------|-------|
| Camera tiles | gold border/glow only (no scale: tiles in a dense grid would overlap and the video re-rasterises) | — |
| Result cards | `translateY(-2px) scale(1.01)` + gold glow | — |
| Primary buttons | `translateY(-1px)` + gold glow | `scale(0.97)` |
| Secondary buttons | gold border glow | `scale(0.97)` |
| Department cards | `translateY(-1px)` + gold glow | — |

### Glow Effects

Gold accent glow (`box-shadow: 0 0 20px hsl(35 70% 60% / 0.2)`) applied on hover to interactive elements. Exactly one element pulses: the nav alert-count badge, because it means "alerts you have not looked at". Critical badges and running-worker dots are static so a full table of them does not shimmer.

### Entrance Animations

Modals, toasts, focused players, and the logs panel all use CSS `@keyframes` entrance animations with the Buildathon's custom easing: `cubic-bezier(0.3, 0, 0.2, 1)`.

### Loading Screen

`LoadingScreen.jsx` shows a gold pulsing orb and one plain sentence ("Loading operator console…"). Rotating flavour copy was removed: it read as a game splash rather than a police console.

### Accessibility

All animations and transitions respect `prefers-reduced-motion: reduce` via a global media query that sets durations to near-zero and removes hover transforms. Buttons, links and other keyboard-focusable controls show the same gold `:focus-visible` ring as form fields.

## Live view

`src/views/Live/LiveView.jsx` owns the toolbar, the wall and the focused camera.

### Focused camera in the URL

The focused camera is a route parameter, not component state. `App.jsx` maps `/live` and `/live/:cameraId` to `LiveView`, which reads the id with `useParams`. Clicking a tile navigates to `/live/<camera_id>` and "Back to grid" navigates to `/live`. Each change is a history entry, so the browser's Back and Forward buttons move between focus states, and a reload or a shared link opens the same camera. `client/` uses the same two routes.

If the id is not in the camera list once the list has loaded, the view replaces the address with `/live` and shows the wall. That covers ids that do not exist and cameras outside the user's grants, because `GET /api/cameras` never returns those. `client/` does the same since 2026-10-11.

The backend serves `index.html` for `/live/<camera_id>` under the same fallback rule as `/journey/<plate>`. The rule skips any path whose last segment contains a dot, so a camera id with a dot in it would not survive a reload.

### Choosing the cameras on the wall

The toolbar button "Cameras: all" opens a dialog (the shared `Modal`) with one checkbox for each camera the user can see. Once at least one is ticked, the wall and the strip list only the ticked cameras, in the registry's order, and the button reads "Cameras: N of M". While a selection exists a "Show all" button sits beside it and clears the selection. Unticking every camera does the same.

The selection is stored in `localStorage` under `sentinel-live-wall-cameras` as a JSON array of camera ids. Like the Preview limit it belongs to the browser origin, not to an account. Ids that are no longer in the camera list are ignored, and they are removed from storage after the list loads. If none are left the wall shows every camera again.

The selection only decides which tiles are listed. The department, ANPR and analytics filters apply on top of it. The Preview limit and viewport gating still decide which of the listed tiles play, and the selection adds no players. The focused camera is looked up in the full camera list, so a camera opened by URL is shown even when it is not in the selection.

Demo mode and government mode also apply on top of the selection. While a selection exists, a demo camera that is not ticked stays off the wall when demo mode is switched on.

`client/` has the same picker since 2026-10-11, in its filter row, with the same storage key. Its dev server is a different origin, so it keeps a selection of its own.

### Tile transport

A wall tile that holds a player slot tries the local WebRTC relay first, like the focused player, and plays HLS if the relay cannot serve it. The reason is the gateway: on 2026-10-10 its RTSP host carried three streams cleanly where its HLS host carried one ([sandbox-access.md](sandbox-access.md)). The Preview limit still decides how many tiles play, and its default and options are unchanged.

`CameraTile.jsx` uses the same `useWebRtcPlayer` hook as `FocusedPlayer.jsx`. A tile leaves the relay for HLS when:

- the backend answers `503` because every relay is being watched,
- the offer fails for any other reason,
- no video frame has decoded 12 seconds after the answer,
- decoded frames stop for 8 seconds, or
- the connection fails or stays disconnected for 4 seconds.

The frame checks read `framesDecoded` from the connection's statistics every 2 seconds. They are what moves an HEVC camera to HLS in a browser that cannot decode it over WebRTC, so the console keeps no list of camera ids or codecs. They pause while the tab is hidden. The two limits are constants at the top of `useWebRtcPlayer.js`; the first one has to outlast a camera's keyframe interval, because MediaMTX cannot ask an RTSP source for a keyframe.

A tile that has moved to HLS stays there for as long as it is mounted. It does not try the relay again by itself. Focusing the camera, changing a filter, or reloading the page mounts it again. The focused player keeps its retry badge and now has the same frame checks, since they live in the hook.

A small chip in the tile's top left corner names the transport: `webrtc`, `hls (fallback)`, or `hls (relay full)`. The existing playback badge reads `connecting` until the first frame decodes and `connected` after it.

The focused player sends `?focus=1` with its offer, which gives it a relay ahead of the tiles when the budget is full ([api.md](api.md)). The focused camera is not also drawn as a tile, and the backend keeps one relay per camera in any case, so clicking a tile to focus it reuses the relay that tile was playing from.

`client/` has the same transport rules since 2026-10-11, in its focused player and in every tile that holds a preview slot. Three things differ because of its own design. A strip tile that plays only while the pointer rests on it stays on HLS. The chip sits in the tile's top row beside the camera id, and after the status text in the list layout. Under a focused camera at most three strip tiles hold a relay. See [client/README.md](../client/README.md).

## Directory Structure

```
frontend-v3/
  package.json          # independent npm setup (gsap, @fontsource/inter, etc.)
  vite.config.js        # standard Vite + React config
  src/
    main.jsx            # Inter font imports, app bootstrap
    style.css           # complete design token system + all component styles
    auth.css             # auth and admin view styles
    hooks/
      useGsapReveal.js  # GSAP stagger reveal + single-element fade-in hooks
    components/
      LoadingScreen.jsx # cinematic loading with rotating messages
      SentinelMark.jsx  # SVG mark using CSS custom properties
    views/              # one folder per console area
```

## Dependencies (additions over v2)

| Package | Purpose |
|---------|---------|
| `gsap` | staggered entrance animations, micro-interactions |
| `@fontsource/inter` | primary typeface (replacing `@fontsource/instrument-sans`) |

## Running

```bash
cd frontend-v3
npm install
npm run dev
```

The dev server is pinned to port 5174 in `vite.config.js` (`strictPort`), which
the backend's CORS allowlist names. `client/` pins 5175, so both run together.

Or via `.claude/launch.json`:
```json
{
  "name": "frontend-v3",
  "runtimeExecutable": "npm",
  "runtimeArgs": ["--prefix", "frontend-v3", "run", "dev"],
  "port": 5174
}
```

## Browser review, 2026-09-10

Walked every view against a throwaway backend seeded with the synthetic fixture (five cameras, two watchlist entries, six synthetic sightings), at 1440 px and 1024 px, checked against `DESIGN.md` §6-§11.

Fixed in the same pass:

- Refreshing any client route (`/alerts`, `/journey/<plate>`) in the served build returned the API's JSON 404. The backend now serves `index.html` for unknown non-`/api` paths.
- The journey map showed Leaflet's light `#ddd` behind tiles that had not loaded; the map container is now `--ink-800`.
- At 1024 px the registry table pushed the whole page sideways; the work area scrolls instead, the page never does.
- Alert and watchlist reasons rendered as raw codes (`synthetic_training_match`); underscores become spaces.
- Two empty states now say what to do next (Investigate recordings, Watchlist).

Recorded, not changed:

- GSAP entrance animations and modal/toast slide-ins contradict `DESIGN.md` §9 ("no entrance animations"). They are this reskin's deliberate choice and respect reduced motion; whether to keep them is a team call.
- The gap-analysis report renders as a white printable page inside the dark console. It is the same HTML that becomes the PDF, so the contrast is by design, but it is the one bright surface in the console.
- Alerts show the normalised plate (`SYNTHTEST0001`) while the watchlist shows the raw value (`SYNTH-TEST-0001`). The alert API does not return the raw value, so the console cannot align them without a backend change.
- Live tiles for cameras with no stream endpoint still carry a `source live` badge; that reflects catalogue metadata, not playback, as documented above, but an operator may read it as a contradiction.

