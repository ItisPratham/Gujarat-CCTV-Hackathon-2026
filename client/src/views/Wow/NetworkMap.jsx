import { useEffect, useRef, useState } from "react";
import { Download, Link2, MapPin, MousePointer2, RotateCcw, Shuffle, Trash2, Upload, Waypoints } from "lucide-react";

import { ensureMapboxToken, mapboxgl } from "../../lib/mapbox.js";
import { bearingDeg } from "./geo.js";
import { collection, createShowMap, ensureLayers, framePoints, lineFeature, pointFeature } from "./maps.js";
import {
  autoConnect,
  buildDefaultNetwork,
  cameraLabel,
  clearSavedNetwork,
  edgeKey,
  isRouteEdge,
  isValidNetwork,
  nextNodeId,
  normaliseNetwork,
  rescatter,
} from "./network.js";

const GOLD = "hsl(38, 92%, 60%)";
const GREEN = "hsl(152, 70%, 54%)";
const HANDLERS = ["dragPan", "scrollZoom", "boxZoom", "doubleClickZoom", "touchZoomRotate", "keyboard"];

const TOOLS = [
  { id: "move", label: "Move", icon: MousePointer2, hint: "Drag any camera to where it really is." },
  { id: "add", label: "Add camera", icon: MapPin, hint: "Click the map to place a stand-in camera." },
  { id: "link", label: "Link", icon: Link2, hint: "Click two cameras to make them neighbours, or to unlink them." },
  { id: "delete", label: "Remove", icon: Trash2, hint: "Click a stand-in camera to remove it. The seven with footage stay." },
];

function easeOut(x) {
  return 1 - (1 - x) ** 3;
}

function edgeFeatures(network, states) {
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const spotted = network.nodes.find((n) => states[n.id] === "spotted")?.id;
  return collection(
    network.edges.map(([a, b]) => {
      const sa = states[a] || "idle";
      const sb = states[b] || "idle";
      const seen = (s) => s === "spotted" || s === "passed";
      let kind = "idle";
      if (isRouteEdge(network, a, b) && seen(sa) && seen(sb)) kind = "travelled";
      else if ((a === spotted && sb === "armed") || (b === spotted && sa === "armed")) kind = "alert";
      const na = byId.get(a);
      const nb = byId.get(b);
      return lineFeature([[na.lng, na.lat], [nb.lng, nb.lat]], { kind });
    }),
  );
}

export default function NetworkMap({ schedule, network, snapshot, subscribe, editing, onChange, onEditToggle }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef(new Map());
  const liveRef = useRef({ styled: false, network, schedule, tool: "move", linkFrom: null, hadAlerts: false });
  const fileRef = useRef(null);
  const [tool, setTool] = useState("move");
  const [linkFrom, setLinkFrom] = useState(null);
  const [notice, setNotice] = useState(null);
  const hasToken = ensureMapboxToken();

  const live = liveRef.current;
  live.network = network;
  live.schedule = schedule;
  live.tool = tool;
  live.linkFrom = linkFrom;
  live.onChange = onChange;
  live.editing = editing;
  live.states = editing ? {} : snapshot.states;

  function fit(animate) {
    const map = mapRef.current;
    if (!map) return;
    // Turned so the vehicle travels left to right: the panel is wide, and a
    // route drawn corner to corner would leave most of it empty.
    const stops = live.network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const box = map.getContainer();
    const camera = framePoints(
      live.network.nodes.map((n) => [n.lng, n.lat]),
      live.editing ? 0 : bearingDeg([first.lng, first.lat], [last.lng, last.lat]) - 90,
      box.clientWidth,
      box.clientHeight,
      live.editing ? 60 : 34,
    );
    camera.zoom = Math.min(18, camera.zoom);
    if (animate) map.easeTo({ ...camera, duration: 500 });
    else map.jumpTo(camera);
  }

  useEffect(() => {
    if (!hasToken || !containerRef.current) return undefined;
    const state = liveRef.current;
    const first = state.network.nodes[0];
    const map = createShowMap(
      containerRef.current,
      { style: "mapbox://styles/mapbox/dark-v11", center: [first.lng, first.lat], zoom: 15, pitch: 0, dragRotate: false, pitchWithRotate: false },
      (styled) => {
        ensureLayers(styled, "net-edges", [
          {
            id: "net-edges-idle",
            type: "line",
            filter: ["==", ["get", "kind"], "idle"],
            paint: { "line-color": "hsl(35, 16%, 70%)", "line-width": 1, "line-opacity": 0.3 },
          },
          {
            id: "net-edges-alert-glow",
            type: "line",
            filter: ["==", ["get", "kind"], "alert"],
            paint: { "line-color": GOLD, "line-width": 9, "line-opacity": 0.22, "line-blur": 6 },
          },
          {
            id: "net-edges-alert",
            type: "line",
            filter: ["==", ["get", "kind"], "alert"],
            layout: { "line-cap": "round" },
            paint: { "line-color": GOLD, "line-width": 2 },
          },
          {
            id: "net-edges-travelled",
            type: "line",
            filter: ["==", ["get", "kind"], "travelled"],
            layout: { "line-cap": "round" },
            paint: { "line-color": GREEN, "line-width": 3.5 },
          },
        ]);
        ensureLayers(styled, "net-alerts", [
          {
            id: "net-alerts-glow",
            type: "circle",
            paint: { "circle-radius": 11, "circle-color": GOLD, "circle-opacity": 0.35, "circle-blur": 0.8 },
          },
          { id: "net-alerts", type: "circle", paint: { "circle-radius": 3.6, "circle-color": "hsl(44, 100%, 82%)" } },
        ]);
        state.styled = true;
        state.pushEdges?.();
        fit(false);
      },
    );
    mapRef.current = map;

    map.on("click", (event) => {
      if (!state.editing || state.tool !== "add") return;
      const next = state.network;
      state.onChange(
        normaliseNetwork({
          ...next,
          nodes: [...next.nodes, { id: nextNodeId(next), lng: event.lngLat.lng, lat: event.lngLat.lat }],
        }),
      );
    });

    const observer = new ResizeObserver(() => {
      map.resize();
      if (!state.editing) fit(false);
    });
    observer.observe(containerRef.current);
    const markers = markersRef.current;
    return () => {
      observer.disconnect();
      markers.forEach(({ marker }) => marker.remove());
      markers.clear();
      state.styled = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  // The map is a picture while the show runs and an editor when asked.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const handler of HANDLERS) map[handler][editing ? "enable" : "disable"]();
    // North-up while editing, so dragging a camera matches any other map.
    fit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, hasToken]);

  // One DOM marker per camera, kept across edits so a drag is never interrupted
  // by its own update.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    const wanted = new Set(network.nodes.map((n) => n.id));
    for (const [id, entry] of markers) {
      if (!wanted.has(id)) {
        entry.marker.remove();
        markers.delete(id);
      }
    }
    for (const node of network.nodes) {
      let entry = markers.get(node.id);
      if (!entry) {
        const el = document.createElement("div");
        el.className = "wow-node";
        el.innerHTML = '<span class="wow-node-ring"></span><span class="wow-node-core"></span><span class="wow-node-name"></span>';
        const marker = new mapboxgl.Marker({ element: el, draggable: false }).setLngLat([node.lng, node.lat]).addTo(map);
        const id = node.id;
        marker.on("dragend", () => {
          const at = marker.getLngLat();
          const current = liveRef.current.network;
          liveRef.current.onChange({
            ...current,
            nodes: current.nodes.map((n) => (n.id === id ? { ...n, lng: at.lng, lat: at.lat } : n)),
          });
        });
        el.addEventListener("click", (event) => {
          const now = liveRef.current;
          if (!now.editing) return;
          event.stopPropagation();
          const current = now.network;
          const target = current.nodes.find((n) => n.id === id);
          if (now.tool === "delete") {
            if (target.stop) {
              setNotice("That camera has footage, so it stays. Drag it instead.");
              return;
            }
            now.onChange({
              ...current,
              nodes: current.nodes.filter((n) => n.id !== id),
              edges: current.edges.filter(([a, b]) => a !== id && b !== id),
            });
          } else if (now.tool === "link") {
            if (!now.linkFrom) {
              setLinkFrom(id);
            } else if (now.linkFrom === id) {
              setLinkFrom(null);
            } else {
              const key = edgeKey(now.linkFrom, id);
              const exists = current.edges.some(([a, b]) => edgeKey(a, b) === key);
              if (exists && isRouteEdge(current, now.linkFrom, id)) {
                setNotice("Consecutive footage cameras stay linked: that is the route the vehicle takes.");
              } else {
                now.onChange({
                  ...current,
                  edges: exists
                    ? current.edges.filter(([a, b]) => edgeKey(a, b) !== key)
                    : [...current.edges, [now.linkFrom, id]],
                });
              }
              setLinkFrom(null);
            }
          }
        });
        entry = { marker, el };
        markers.set(node.id, entry);
      }
      entry.marker.setLngLat([node.lng, node.lat]);
      entry.marker.setDraggable(editing && tool === "move");
      // A marker made after the last state change would otherwise sit idle
      // until the next one.
      entry.el.dataset.state = liveRef.current.states[node.id] || "idle";
      entry.el.dataset.kind = node.stop ? "stop" : "seed";
      entry.el.dataset.editing = editing ? "true" : "false";
      entry.el.dataset.picked = linkFrom === node.id ? "true" : "false";
      entry.el.querySelector(".wow-node-core").textContent = node.stop ? String(node.stop) : "";
      entry.el.querySelector(".wow-node-name").textContent = cameraLabel(node);
    }
  }, [network, editing, tool, linkFrom, hasToken]);

  // Camera states and the links between them, only when one changes.
  useEffect(() => {
    const state = liveRef.current;
    state.pushEdges = () => {
      const map = mapRef.current;
      if (!map || !state.styled) return;
      map.getSource("net-edges")?.setData(edgeFeatures(network, editing ? {} : snapshot.states));
    };
    state.pushEdges();
    for (const [id, { el }] of markersRef.current) {
      el.dataset.state = editing ? "idle" : snapshot.states[id] || "idle";
    }
  }, [network, snapshot.states, editing]);

  // Per frame: each alert as a point of light travelling its edge.
  useEffect(() => {
    const state = liveRef.current;
    return subscribe((T) => {
      const map = mapRef.current;
      if (!map || !state.styled) return;
      const active = state.editing ? [] : state.schedule.alerts.filter((a) => T >= a.t0 && T <= a.t1);
      if (active.length === 0 && !state.hadAlerts) return;
      state.hadAlerts = active.length > 0;
      const byId = new Map(state.network.nodes.map((n) => [n.id, n]));
      map.getSource("net-alerts")?.setData(
        collection(
          active.map((alert) => {
            const from = byId.get(alert.from);
            const to = byId.get(alert.to);
            const w = easeOut((T - alert.t0) / (alert.t1 - alert.t0));
            return pointFeature([from.lng + (to.lng - from.lng) * w, from.lat + (to.lat - from.lat) * w]);
          }),
        ),
      );
    });
  }, [subscribe]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = window.setTimeout(() => setNotice(null), 3800);
    return () => window.clearTimeout(id);
  }, [notice]);

  function exportNetwork() {
    const text = JSON.stringify({ ...network, placeholder: false }, null, 2);
    navigator.clipboard?.writeText(text).catch(() => {});
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    link.download = "network.json";
    link.click();
    URL.revokeObjectURL(link.href);
    setNotice("Saved network.json and copied it. Put it in client/public/wow/ to use it on another machine.");
  }

  async function importNetwork(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const stopCount = network.nodes.filter((n) => n.stop).length;
      if (!isValidNetwork(parsed, stopCount)) throw new Error("not a network for this show");
      onChange(normaliseNetwork(parsed));
      fit(true);
    } catch {
      setNotice(`That file is not a network with ${network.nodes.filter((n) => n.stop).length} footage cameras.`);
    }
  }

  const activeTool = TOOLS.find((t) => t.id === tool);

  return (
    <section className={`wow-panel wow-net${editing ? " is-editing" : ""}`}>
      <header className="wow-panel-head">
        <p className="wow-kicker">{editing ? "Editing the camera network" : "What each camera is doing"}</p>
        {!editing && (
          <p className="wow-panel-note">
            <strong>{snapshot.running}</strong> of {network.nodes.length} reading plates
          </p>
        )}
        <button type="button" className="wow-btn wow-btn-quiet" onClick={onEditToggle}>
          {editing ? "Done" : "Edit network"}
        </button>
      </header>

      {!editing && (
        <div className="wow-cells" role="img" aria-label={`${snapshot.running} of ${network.nodes.length} cameras reading plates`}>
          {network.nodes.map((node) => (
            <i key={node.id} data-state={snapshot.states[node.id] || "idle"} />
          ))}
        </div>
      )}

      {hasToken ? (
        <div ref={containerRef} className="wow-map" data-tool={editing ? tool : "none"} />
      ) : (
        <div className="wow-map wow-map-missing">
          Set <code>VITE_MAPBOX_TOKEN</code> in <code>client/.env</code> to show the map.
        </div>
      )}

      {!editing && (
        <ul className="wow-legend">
          <li data-state="idle">Idle</li>
          <li data-state="armed">Reading plates</li>
          <li data-state="spotted">Vehicle seen here</li>
          <li data-state="passed">Already passed</li>
        </ul>
      )}

      {editing && (
        <div className="wow-editor">
          <div className="wow-editor-tools" role="toolbar" aria-label="Network tools">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`wow-btn${tool === t.id ? " is-on" : ""}`}
                onClick={() => {
                  setTool(t.id);
                  setLinkFrom(null);
                }}
              >
                <t.icon size={15} strokeWidth={1.9} />
                {t.label}
              </button>
            ))}
            <span className="wow-editor-gap" />
            <button type="button" className="wow-btn" onClick={() => onChange(rescatter(network))} title="Replace the stand-in cameras with a fresh scatter around the route">
              <Shuffle size={15} strokeWidth={1.9} />
              Scatter stand-ins
            </button>
            <button type="button" className="wow-btn" onClick={() => onChange({ ...network, edges: autoConnect(network.nodes) })} title="Link every camera to the ones nearest it">
              <Waypoints size={15} strokeWidth={1.9} />
              Auto-link
            </button>
            <button type="button" className="wow-btn" onClick={exportNetwork}>
              <Download size={15} strokeWidth={1.9} />
              Export
            </button>
            <button type="button" className="wow-btn" onClick={() => fileRef.current?.click()}>
              <Upload size={15} strokeWidth={1.9} />
              Import
            </button>
            <button
              type="button"
              className="wow-btn"
              onClick={() => {
                clearSavedNetwork();
                onChange(buildDefaultNetwork(network.nodes.filter((n) => n.stop).length), { persist: false });
                window.setTimeout(() => fit(true), 0);
              }}
            >
              <RotateCcw size={15} strokeWidth={1.9} />
              Reset
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={importNetwork} />
          </div>
          <p className="wow-editor-hint">
            {notice ||
              (tool === "link" && linkFrom
                ? `Now click the camera to link with ${cameraLabel(network.nodes.find((n) => n.id === linkFrom))}.`
                : activeTool.hint)}{" "}
            <span>
              {network.nodes.length} cameras, {network.edges.length} links. Numbered cameras are the ones with footage.
              Changes save in this browser as you go.
            </span>
          </p>
        </div>
      )}
    </section>
  );
}
