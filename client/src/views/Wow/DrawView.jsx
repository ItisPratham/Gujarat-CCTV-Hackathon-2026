import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, CornerUpLeft, Minus, Plus, Route, Trash2 } from "lucide-react";

import { usePageTitle } from "../../hooks/usePageTitle.js";
import { ensureMapboxToken, mapboxgl } from "../../lib/mapbox.js";
import { boundsOf, collection, ensureLayers, lineFeature } from "./maps.js";
import { DEFAULT_PACE_KMH, DRAW_CENTRE, emptyDraft, isCompleteDraft, loadDraft, pieceLength, recordDraft } from "./network.js";
import { prepareRoute } from "./route.js";
import { clockText } from "./time.js";
import { useShow } from "./useShow.js";
import "./wow.css";

const DEFAULT_STOPS = 7;
// Further than this from the drawn road and a camera is not on it.
const OFF_ROAD_M = 70;

/**
 * Where the cameras stand and the road the vehicle takes, drawn by hand.
 *
 * One thing at a time: either placing cameras or drawing road, and a click on
 * the map does only that. Everything is saved as it is drawn -- to disk when
 * the dev server is running, and in the browser either way -- and the demo
 * page at /live/wow plays whatever was saved last.
 */
export default function DrawView() {
  usePageTitle("Draw the route");
  const show = useShow();
  const stopCount = show?.stops?.length || DEFAULT_STOPS;
  const hasToken = ensureMapboxToken();

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const liveRef = useRef({ styled: false });
  const cameraMarkersRef = useRef([]);
  const vertexMarkersRef = useRef([]);

  const [draft, setDraft] = useState(null);
  const [mode, setMode] = useState("cameras");
  const [camera, setCamera] = useState(0);
  const [piece, setPiece] = useState(0);
  const [saved, setSaved] = useState(null);

  // Loaded once the number of cameras is known (it comes from the footage).
  useEffect(() => {
    if (show === undefined) return undefined;
    let cancelled = false;
    loadDraft(stopCount).then((loaded) => {
      if (cancelled) return;
      const pieces = loaded.pieces.length > 0 ? loaded.pieces : [[]];
      setDraft({ ...loaded, pieces });
      const firstEmpty = loaded.cameras.findIndex((c) => c === null);
      setCamera(firstEmpty === -1 ? 0 : firstEmpty);
      if (firstEmpty === -1) setMode("road");
      setPiece(pieces.length - 1);
    });
    return () => {
      cancelled = true;
    };
  }, [show, stopCount]);

  // Every change is recorded, a moment after the last one. Opening the page
  // changes nothing, so it records nothing.
  const dirtyRef = useRef(false);
  const change = useCallback((next) => {
    dirtyRef.current = true;
    setDraft(next);
  }, []);
  useEffect(() => {
    if (!draft || !dirtyRef.current) return undefined;
    const id = window.setTimeout(async () => {
      const where = await recordDraft({ ...draft, pieces: draft.pieces.filter((p) => p.length > 0) });
      setSaved({ where, at: Date.now() });
    }, 350);
    return () => window.clearTimeout(id);
  }, [draft]);

  // What the map's own handlers need to see: the latest of everything.
  useEffect(() => {
    Object.assign(liveRef.current, { draft, mode, camera, piece, change });
  });

  // The map, once. Satellite with street names: the road has to be traced
  // against what is really there.
  useEffect(() => {
    if (!hasToken || !containerRef.current) return undefined;
    const state = liveRef.current;
    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: "mapbox://styles/mapbox/satellite-streets-v12",
      center: DRAW_CENTRE,
      zoom: 15.4,
      doubleClickZoom: false,
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new mapboxgl.ScaleControl({ unit: "metric" }), "bottom-right");
    map.on("style.load", () => {
      ensureLayers(map, "draw-pieces", [
        {
          id: "draw-pieces-casing",
          type: "line",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#0b0e13", "line-width": 8, "line-opacity": 0.7 },
        },
        {
          id: "draw-pieces",
          type: "line",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["case", ["get", "active"], "hsl(38, 96%, 62%)", "hsl(36, 50%, 90%)"],
            "line-width": 4,
          },
        },
      ]);
      state.styled = true;
      state.pushLines?.();
    });
    map.on("click", (event) => {
      const now = liveRef.current;
      if (!now.draft) return;
      const point = [event.lngLat.lng, event.lngLat.lat];
      if (now.mode === "cameras") {
        const cameras = now.draft.cameras.map((c, i) => (i === now.camera ? point : c));
        now.change({ ...now.draft, cameras });
        // On to the next camera that has no place yet, if there is one.
        const nextEmpty = cameras.findIndex((c) => c === null);
        if (nextEmpty !== -1) setCamera(nextEmpty);
      } else {
        const pieces = now.draft.pieces.map((p, i) => (i === now.piece ? [...p, point] : p));
        now.change({ ...now.draft, pieces });
      }
    });
    mapRef.current = map;
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      state.styled = false;
      map.remove();
      mapRef.current = null;
    };
  }, [hasToken]);

  // Open on what is already drawn, once.
  const framedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !draft || framedRef.current) return;
    framedRef.current = true;
    const points = [...draft.cameras.filter(Boolean), ...draft.pieces.flat()];
    if (points.length >= 2) map.fitBounds(boundsOf(points), { padding: 90, maxZoom: 17, duration: 0 });
  }, [draft]);

  // The road so far.
  useEffect(() => {
    const state = liveRef.current;
    state.pushLines = () => {
      const map = mapRef.current;
      if (!map || !state.styled || !draft) return;
      map.getSource("draw-pieces")?.setData(
        collection(draft.pieces.map((p, i) => (p.length > 1 ? lineFeature(p, { active: i === piece }) : null)).filter(Boolean)),
      );
    };
    state.pushLines();
  }, [draft, piece]);

  // Camera pins: numbered, and draggable whatever the mode.
  useEffect(() => {
    const map = mapRef.current;
    cameraMarkersRef.current.forEach((m) => m.remove());
    cameraMarkersRef.current = [];
    if (!map || !draft) return;
    draft.cameras.forEach((point, i) => {
      if (!point) return;
      const el = document.createElement("div");
      el.className = "wow-draw-camera";
      el.textContent = String(i + 1);
      if (mode === "cameras" && i === camera) el.dataset.active = "true";
      const marker = new mapboxgl.Marker({ element: el, draggable: true }).setLngLat(point).addTo(map);
      marker.on("dragend", () => {
        const at = marker.getLngLat();
        const now = liveRef.current;
        now.change({ ...now.draft, cameras: now.draft.cameras.map((c, k) => (k === i ? [at.lng, at.lat] : c)) });
      });
      el.addEventListener("click", (event) => {
        event.stopPropagation();
        setMode("cameras");
        setCamera(i);
      });
      cameraMarkersRef.current.push(marker);
    });
  }, [draft, mode, camera]);

  // A handle on every point of the piece being drawn.
  useEffect(() => {
    const map = mapRef.current;
    vertexMarkersRef.current.forEach((m) => m.remove());
    vertexMarkersRef.current = [];
    if (!map || !draft || mode !== "road") return;
    const points = draft.pieces[piece] || [];
    points.forEach((point, i) => {
      const el = document.createElement("div");
      el.className = "wow-vertex";
      if (i === 0) el.dataset.end = "start";
      else if (i === points.length - 1) el.dataset.end = "finish";
      const marker = new mapboxgl.Marker({ element: el, draggable: true }).setLngLat(point).addTo(map);
      const moved = () => {
        const at = marker.getLngLat();
        return points.map((p, k) => (k === i ? [at.lng, at.lat] : p));
      };
      // The line follows the handle while it is dragged; the draft itself
      // changes once, when the drag ends.
      marker.on("drag", () => {
        const now = liveRef.current;
        map.getSource("draw-pieces")?.setData(
          collection(
            now.draft.pieces
              .map((p, k) => (k === piece ? moved() : p))
              .map((p, k) => (p.length > 1 ? lineFeature(p, { active: k === piece }) : null))
              .filter(Boolean),
          ),
        );
      });
      marker.on("dragend", () => {
        const now = liveRef.current;
        now.change({ ...now.draft, pieces: now.draft.pieces.map((p, k) => (k === piece ? moved() : p)) });
      });
      el.addEventListener("click", (event) => event.stopPropagation());
      vertexMarkersRef.current.push(marker);
    });
  }, [draft, mode, piece]);

  const undo = useCallback(() => {
    const now = liveRef.current;
    if (!now.draft || now.mode !== "road") return;
    now.change({ ...now.draft, pieces: now.draft.pieces.map((p, i) => (i === now.piece ? p.slice(0, -1) : p)) });
  }, []);

  useEffect(() => {
    function onKey(event) {
      if ((event.key === "z" && (event.ctrlKey || event.metaKey)) || event.key === "Backspace") {
        event.preventDefault();
        undo();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  // What the demo will make of it: which legs follow a road, which do not.
  const summary = useMemo(() => {
    if (!draft || !isCompleteDraft({ ...draft, pieces: draft.pieces.filter((p) => p.length > 0) }, stopCount)) return null;
    const drawn = draft.pieces.filter((p) => p.length >= 2);
    if (drawn.length === 0) return null;
    return prepareRoute({ ...draft, pieces: drawn });
  }, [draft, stopCount]);

  if (!hasToken) {
    return (
      <div className="wow wow-missing">
        <div>
          <p className="wow-kicker">Map unavailable</p>
          <h1>The drawing page needs a map token</h1>
          <p>
            Set <code>VITE_MAPBOX_TOKEN</code> in <code>client/.env</code> and restart the dev server.
          </p>
        </div>
      </div>
    );
  }

  const placed = draft ? draft.cameras.filter(Boolean).length : 0;
  const pace = draft?.pace || DEFAULT_PACE_KMH;

  return (
    <div className="wow wow-draw">
      <aside className="wow-draw-side">
        <header>
          <p className="wow-kicker">Cooperative ANPR hand-off</p>
          <h1>Draw the route</h1>
        </header>

        <div className="wow-draw-modes" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "cameras"} className={mode === "cameras" ? "is-on" : ""} onClick={() => setMode("cameras")}>
            <Camera size={16} /> 1 · Cameras
          </button>
          <button type="button" role="tab" aria-selected={mode === "road"} className={mode === "road" ? "is-on" : ""} onClick={() => setMode("road")}>
            <Route size={16} /> 2 · Road
          </button>
        </div>

        {draft && mode === "cameras" && (
          <section className="wow-draw-step">
            <p className="wow-draw-do">
              Click the map where <strong>camera {camera + 1}</strong> stands.
            </p>
            <p className="wow-draw-help">Pick another number to place or move that one. Any pin can also be dragged.</p>
            <div className="wow-draw-chips">
              {draft.cameras.map((point, i) => (
                <button
                  key={i}
                  type="button"
                  className={`${i === camera ? "is-on" : ""}${point ? " is-placed" : ""}`}
                  onClick={() => setCamera(i)}
                  title={point ? `Camera ${i + 1}: placed` : `Camera ${i + 1}: not placed yet`}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <p className="wow-draw-count">
              {placed} of {stopCount} placed
            </p>
          </section>
        )}

        {draft && mode === "road" && (
          <section className="wow-draw-step">
            <p className="wow-draw-do">Click along the road, in the direction the vehicle travels.</p>
            <p className="wow-draw-help">
              Start before the first camera and run on past the last. Where there is no road to follow between two
              cameras, start a new piece: the demo treats that gap as the vehicle being lost and found again.
            </p>
            <ul className="wow-draw-pieces">
              {draft.pieces.map((p, i) => (
                <li key={i}>
                  <button type="button" className={i === piece ? "is-on" : ""} onClick={() => setPiece(i)}>
                    Piece {i + 1}
                    <span>
                      {p.length} point{p.length === 1 ? "" : "s"} · {Math.round(pieceLength(p))} m
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="wow-draw-actions">
              <button type="button" className="wow-btn" onClick={undo} disabled={(draft.pieces[piece] || []).length === 0}>
                <CornerUpLeft size={15} /> Undo point
              </button>
              <button
                type="button"
                className="wow-btn"
                onClick={() => {
                  change({ ...draft, pieces: [...draft.pieces, []] });
                  setPiece(draft.pieces.length);
                }}
                disabled={(draft.pieces.at(-1) || []).length === 0}
              >
                <Plus size={15} /> New piece
              </button>
              <button
                type="button"
                className="wow-btn"
                onClick={() => {
                  const pieces = draft.pieces.filter((_p, i) => i !== piece);
                  change({ ...draft, pieces: pieces.length > 0 ? pieces : [[]] });
                  setPiece(Math.max(0, piece - 1));
                }}
              >
                <Trash2 size={15} /> Remove piece
              </button>
            </div>
          </section>
        )}

        {summary && (
          <section className="wow-draw-step">
            <p className="wow-kicker">What the demo will play</p>
            <ul className="wow-draw-legs">
              {summary.legs.map((leg, i) => (
                <li key={i} className={leg.jump ? "is-jump" : ""}>
                  <span>
                    {i + 1} → {i + 2}
                  </span>
                  {leg.jump ? "no road between them: lost, then found by a wider search" : `${Math.round(leg.metres)} m of road`}
                </li>
              ))}
            </ul>
            {summary.stops.some((stop) => stop.astray > OFF_ROAD_M) && (
              <p className="wow-draw-warn">
                {summary.stops
                  .map((stop, i) => (stop.astray > OFF_ROAD_M ? `Camera ${i + 1} is ${Math.round(stop.astray)} m from the road` : null))
                  .filter(Boolean)
                  .join(". ")}
                . Carry the road past it, or drag the camera onto it.
              </p>
            )}
            <div className="wow-pace">
              <span className="wow-pace-label">Speed on the map</span>
              <button type="button" className="wow-btn" onClick={() => change({ ...draft, pace: Math.max(20, pace - 5) })} aria-label="Slower">
                <Minus size={14} />
              </button>
              <strong>{pace} km/h</strong>
              <button type="button" className="wow-btn" onClick={() => change({ ...draft, pace: Math.min(120, pace + 5) })} aria-label="Faster">
                <Plus size={14} />
              </button>
            </div>
          </section>
        )}

        <footer className="wow-draw-foot">
          <p className={`wow-draw-saved${saved?.where === "disk" ? " is-disk" : ""}`}>
            {!saved
              ? "Nothing changed yet"
              : saved.where === "disk"
                ? `Recorded to client/public/wow/network.json at ${clockText(saved.at)}`
                : `Kept in this browser at ${clockText(saved.at)}. The dev server is not recording it to disk.`}
          </p>
          {!summary && (
            <p className="wow-draw-help">
              Until every camera is placed and some road is drawn, the demo plays its own stand-in route.
            </p>
          )}
          <div className="wow-draw-actions">
            <a className="wow-btn is-go" href="/live/wow">
              Play the demo
            </a>
            <button
              type="button"
              className="wow-btn"
              onClick={() => {
                if (window.confirm("Clear every camera and every piece of road?")) {
                  change(emptyDraft(stopCount));
                  setMode("cameras");
                  setCamera(0);
                  setPiece(0);
                }
              }}
            >
              Start over
            </button>
          </div>
        </footer>
      </aside>
      <div ref={containerRef} className="wow-draw-map" data-mode={mode} />
    </div>
  );
}
