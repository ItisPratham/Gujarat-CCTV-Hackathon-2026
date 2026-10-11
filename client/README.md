# Operator console (client)

A second operator console, alongside `frontend-v3/`. It provides the registry and GIS map, the live video wall, watchlist, alerts, vehicle journey search, offline forensic search (Investigate), the analytics controls — including ANPR with the fine-tuned vehicle model — and the Copilot assistant, all backed by the FastAPI `/api` surface.

**It runs on its own dev server (port 5175).** FastAPI mounts `frontend-v3/dist/` at `/` — see `_REACT_DIST_DIR` in `backend/app/main.py` — so `http://127.0.0.1:8000/` is frontend-v3, not this console. Both consoles talk to the same backend and can run at the same time. Code comments here that mention `frontend-v5` refer to the console this one was ported from, which lives in a separate repository.

## Directory map

| Path | Contents |
|---|---|
| `src/views/Live/` | Video wall and its camera picker, focused player, per-camera analytics toggles, detector view |
| `src/views/Registry/` | Camera list, GIS map, gap analysis, health and maintenance history, create/edit modals |
| `src/views/Journey/` | Vehicle journey — plate search, chronological timeline, numbered route map |
| `src/views/Alerts/` | Alert queue with acknowledge/resolve |
| `src/views/Watchlist/` | Watchlist CRUD and bulk import |
| `src/views/Investigate/` | Recording upload, ingest runs, plate and person search, bbox overlay player |
| `src/views/Admin/` | Access administration, catalogue sources, and the demo/government mode toggles when the backend has those modes (they are hidden otherwise); super admins can also flip demo mode (Alt+Shift+D) or government mode (Alt+Shift+G) from any page |
| `src/views/Auth/` | Sign-in and registration request |
| `src/context/` | Auth, cameras, alerts, departments — shared state |
| `src/hooks/` | HLS and WebRTC players, polling, visibility, GSAP reveals |
| `src/components/` | Map, status marks, modals, toasts, lightbox, log panel, Copilot launcher |
| `src/lib/` | Plate formatting (`plate.js`), Mapbox setup, analytics-status, notifications, Copilot client, posters |

## Registry and catalogue sources

The registry and Admin pages match `frontend-v3` on the points below and use the same API fields ([docs/api.md](../docs/api.md)).

- The create and edit camera forms have an optional "Installed on" date (`installed_on`). Emptying it in the edit form clears the stored date. The map popup shows the date, and the CSV and JSON exports carry it because the backend builds them.
- The live-status filter on the GIS map offers Unknown, for cameras whose `is_live` is not known yet.
- When a CSV import rejects rows, a dialog lists each one with its line in the file, its camera ID and the reason. The other rows are still imported.
- After "Sync catalogue", the notice also says how many cameras still need a probe for codec and resolution (`properties_missing`), if there are any.
- The register form under Admin, Catalogue sources, offers the `gov_feed` adapter next to `sentinel_default`. With `gov_feed` the browser base URL is required, because the HLS URLs are built on it.

Two things stay as this console already had them. A notice keeps its fixed lifetime, four seconds for the result of an action and paused while the pointer is on the card, where `frontend-v3` keeps a longer message on screen for longer. Journey and Live export through the `ExportMenu` links, where `frontend-v3` fetches the file and saves it.

As of 2026-10-11 the five points above were checked by lint and build only, not in a browser.

## Live view

Since 2026-10-11 the Live view follows the same rules as `frontend-v3` ([docs/frontend-v3-design.md](../docs/frontend-v3-design.md), "Live view") on these points.

- The focused player and every tile that holds a preview slot try the backend's WebRTC relay first (`POST /api/webrtc/<id>/whep`) and play HLS if the relay cannot serve the camera. A player leaves the relay when the offer is refused or fails, when no frame has decoded 12 seconds after the answer, when decoded frames stop for 8 seconds, or when the connection drops. A tile then stays on HLS until it is mounted again.
- The focused player sends `?focus=1`. Its `hls (fallback)` badge is a button that asks for one more attempt with `?retry=1`.
- A playing tile names its transport in its top row: `webrtc`, `hls (fallback)`, `hls (relay full)` when the backend answered `503` at the relay cap, or `hls`. In the list layout the same words follow the status text.
- "Cameras: all" in the filter row opens a dialog with one checkbox per camera. With at least one ticked, the wall and the strip list only those cameras, the button reads "Cameras: N of M", and "Show all" clears the choice. The choice is stored in `localStorage` under `sentinel-live-wall-cameras`, the key `frontend-v3` uses. The two consoles run on different origins, so each keeps its own. Ids that are no longer in the camera list are dropped.
- Search, the quick filters, the department filter, demo mode and government mode apply on top of that choice. A demo camera that is not ticked stays off the wall while a choice exists, as in `frontend-v3`.
- `/live/<camera_id>` opens that camera whether it is ticked or not. An id that is not in the camera list once the list has loaded goes back to `/live`.
- The preview limit defaults to 3 and is stored under `sentinel-live-stream-limit-v2` only when an operator picks a value. This console also offers 12 and All.

What this console keeps of its own:

- A tile that is not playing shows the camera's last still (`src/lib/posters.js`). Stills are now taken from relay video as well as HLS.
- Under a focused camera at most three strip tiles play (`STRIP_LIVE_MAX`), and they start three seconds after the focused player. With the focused player that is four relays.
- Any other strip tile plays while the pointer rests on it, and that preview uses HLS only. A relay keeps reading the gateway for about two minutes after its last viewer leaves, which is a lot of watch time for a glance.
- The detector workbench shows the player's distance from the live edge only while the focused player is on HLS. WebRTC gives no such figure.

The focused player was HLS only before this. The comment in the code said that a source with no WebRTC cost a negotiation timeout before HLS started. The backend relay now serves any RTSP or HLS source over WHEP and answers at once for a source it remembers as refused, so the attempt is back.

Checked on 2026-10-11 by lint, build, and a run of the real `CameraTile` and `FocusedPlayer` against a scratch MediaMTX with synthetic streams ([handoff](../docs/handoffs/camera-scale-50.md)). Not checked: the Live page in a signed-in console, the camera dialog, and HLS after a fallback.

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

## Cooperative ANPR proof of concept (`/live/wow`)

A self-running demo page, reachable only by URL: `http://localhost:5175/live/wow`. It is not in the navigation, renders outside the console shell, and calls no API, so it opens whether or not the backend is running or anyone is signed in.

The page does not start by itself. It opens held at the start behind a *Watchlist* card that asks which vehicle to look for. Type the plate the footage was baked for (capitals, spaces and hyphens do not matter) and Enter or *Start tracking* begins the show. Any other plate is refused with "No camera in this footage has seen ...": the footage was read for one plate, so there is nothing else to find. When the summary at the end has had its time, or on `R`, the page comes back to the card.

The idea it demonstrates: instead of reading plates on every camera all the time, a camera that confirms a watched vehicle alerts only the cameras one link away, and only those switch ANPR on. The page replays one vehicle passing seven cameras and shows, side by side, the footage, the vehicle on a map, and what every camera in the network is doing.

What is real and what is staged, so nobody has to guess:

- **Real:** the footage, and every box and plate read drawn on it. They come from this project's own detector and plate reader (`multi-object-tracking/plates.py`), run over the clips beforehand by `multi-object-tracking/wow_bake.py`. The plate text shown is what was read, including the reads that came up one character short.
- **Staged:** the camera network. Only the numbered cameras have footage; the rest are stand-ins that show how a sighting's neighbours behave. Nothing is inferred live, and no worker is started or stopped.
- **Staged, too: the false match.** On the one leg where the road is not known (camera 6 to 7), after the widened search goes out, a stand-in camera in it "reads" a plate one character off the watched one, and the page shows it being checked and turned down before camera 7 finds the vehicle. That near-miss plate (the watched plate with its last character moved on by one) and the still beside it (one of the stand-in stills in `show.json`) are produced by the page; no detector read them. It shows the behaviour (a near-miss is checked, not alerted on); it is not a measured false-match rate.
- **The times on screen** are the system clock: each sighting is stamped with the moment it plays, so the page reads as happening now. The page itself no longer says that it is a replay; this section is where that is written down, and it is worth saying aloud when presenting.

Between two cameras nobody is watching the vehicle, and the page shows that rather than hiding it: the trail on the map is solid only where a camera could see the road, dotted where the position is an estimate, and the marker changes with it. When the vehicle is overdue at every alerted camera the estimate is withdrawn altogether, and the map shows only where it was last seen and a circle for how far it could have gone since. Both maps are north-up and can be dragged and zoomed; once moved, a map stops re-framing itself.

### Footage and data

The clips and the baked detections are **not in Git**: the footage shows bystanders and the data carries a real registration number. They live in `client/public/wow/` (ignored). Without that folder the page explains what is missing instead of playing. There are two ways to get it on another machine:

1. **Copy the folder.** Take `client/public/wow/` from a machine where the demo runs and put it in the same place. This gives exactly the same page, and needs no Python and no source clips.
2. **Bake it** from the source clips in `recorded-streams/newly_purpose_extra/`:

   ```bash
   cd multi-object-tracking
   python wow_bake.py --plate <the watched plate>
   ```

   This needs the workers' virtual environment (`requirements.txt` in that folder) and `ffmpeg` on `PATH`; the detector checkpoint is downloaded on first use. Budget a few minutes with a GPU and much longer without. The script names any clip that is missing before it starts. Which clips are used, and which seconds of each, is the `STOPS` table at the top of the script. A bake on different hardware can lock a frame or two earlier or later than another machine's.

Either way the maps also need `VITE_MAPBOX_TOKEN` in `client/.env`.

`frontend-v3` (port 5174, the console the backend serves from `frontend-v3/dist`) serves the same pages, `/live/wow` and `/live/wow/draw`, from this same source: `frontend-v3/src/App.jsx` imports `client/src/views/Wow/` directly, and `frontend-v3/vite.config.js` serves `/wow/*` from `client/public/wow/` in dev, copies it into `dist/wow` on build when present, and reads `VITE_MAPBOX_TOKEN` from `client/.env`. There is one folder of footage and one token file for both consoles. After a production build the backend serves the pages at `/live/wow` through its SPA fallback.

### Cameras and route: `/live/wow/draw`

The route the demo plays is in the repository: `src/views/Wow/recorded-route.json`, the seven camera positions and the road between them. Every clone plays that route, so there is nothing to draw to run the demo.

To change it, there is a second page, `http://localhost:5175/live/wow/draw`, a full-screen satellite map that opens on the recorded route:

1. **Cameras.** Click the map where camera 1 stands, then 2, and so on. Any pin can be dragged afterwards.
2. **Road.** Click along the road in the direction of travel, from before the first camera to past the last. *Undo point* (or Backspace) takes the last one back; points can be dragged.
3. Where there is **no road to follow between two cameras**, start a *New piece*. Cameras on different pieces are never linked, on either map, and the demo treats the gap as the vehicle being lost:
   - the estimate runs on down a guessed road (`ghosts` in `network.json`) while the neighbours of the last camera search and see nothing, then it is pulled back to that camera;
   - the footage area says, one step at a time, that no nearby camera has seen the vehicle, how far it could have gone (drawn speed × time since the last sighting), and that the search has been widened;
   - the widened search switches on the cameras two links out and those within a radius that are not behind the vehicle, and the camera on the next piece finds it.

   The widened radius is staged too: it is sized from the straight-line distance to the camera that finds the vehicle, so that camera is always inside it.

Everything is saved as it is drawn: to `client/public/wow/network.json` when the dev server is running (a small dev-only endpoint in `client/wow-recorder.js` writes that one file), and in the browser's `localStorage` so the drawing page can pick it up again. The demo page plays `network.json` when that file is there and every camera in it is placed, and the route in the repository otherwise; delete the file to go back to the repository's route. To make a new drawing the one everybody gets, copy it over `src/views/Wow/recorded-route.json`. The page also lists what the demo will make of the drawing, leg by leg, warns when a camera is not on the road, and sets the speed the vehicle is drawn at.

The stand-in cameras and the links between cameras are not drawn: they are generated from the drawing, the same way on every load (`buildNetwork` in `src/views/Wow/network.js`).

### Keys

`Space` pause, `R` restart, `←` `→` previous and next camera, `F` full screen, `M` satellite or street map. The on-screen transport buttons appear when the pointer is on the header. For rehearsing one moment, `?t=<seconds>` skips the watchlist card and starts there, and `&paused` (with `?t=`) holds it.

### Limits

- The maps need a network connection for their imagery. Without one they fall back to a plain dark ground after a few seconds; the route, cameras and alerts still draw.
- It is laid out for a landscape display of 1280 pixels or wider.

## Live vehicle-path demo near L.D. College (`seed_ldce_demo.py`)

Unlike `/live/wow`, this one is live: the real ANPR worker, watchlist match, alerts and journey run on streams. `backend/scripts/seed_ldce_demo.py` serves the local clip `recorded-streams/cam7.mp4` as four cameras, A to D, along University Road to i-Hub (KCG campus, opposite PRL), plus `cam8.mp4` and `cam9.mp4` as two cameras nearby. Each of A to D plays its own lighter copy of the clip (1920 wide, 15 fps), rotated 9 s further in than the next, so a vehicle reaches A, then B, C and D. Each copy is the clip eight times over (about 5 minutes, about 210 MB): where a file loops, the WebRTC relay a worker reads stops so readers resync, and once every 37 s left the worker no time to confirm a plate. The copies and sidecars go to `recorded-streams/ldce-demo/` (ignored) and `government_feed_relay.py` serves them. The positions are illustrative; the footage was not shot there.

```bash
cd backend
.venv/bin/python scripts/seed_ldce_demo.py --plate <a plate the reader confirms in cam7>
.venv/bin/python scripts/seed_ldce_demo.py --drive
```

`--drive` clears A to D's earlier sightings and alerts, then hands ANPR along the route one camera at a time: A runs until it raises the plate's alert, then B, C and D. It uses the fine-tuned ANPR mode, the one the camera page's ANPR panel opens on, so that page shows the worker's overlay. It runs one worker at a time because four at once on an Apple M5 managed about 5 FPS each and confirmed no plate. The worker shares the GPU with the browser: with a Mapbox page (the landing page, Journey) or the full Live wall open it fell to about 1 FPS and confirmed nothing, while with one camera page open it ran at 16 FPS and the four alerts came in about 5 minutes (2026-10-12). Open the journey after the drive. Keep government mode off while it runs: it hides `manual-` cameras from the wall. `--teardown` removes the cameras, their sightings and alerts, the watchlist entry and the sidecars; `government_feed_relay.py stop` stops the streams.
