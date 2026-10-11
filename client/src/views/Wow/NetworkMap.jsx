import { useEffect, useRef } from "react";

import { ensureMapboxToken, mapboxgl } from "../../lib/mapbox.js";
import { lostCirclesAt } from "./engine.js";
import { collection, createShowMap, ensureLayers, framePoints, groundRing, lineFeature, pointFeature } from "./maps.js";
import { cameraLabel, edgeKey } from "./network.js";

const GOLD = "hsl(42, 100%, 58%)";
const GREEN = "hsl(150, 90%, 55%)";

function easeOut(x) {
  return 1 - (1 - x) ** 3;
}

/** Every link, tagged with what it is doing: carrying an alert, travelled by the vehicle, or nothing. */
function edgeFeatures(network, states, liveLinks) {
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const live = new Set(liveLinks);
  const seen = (id) => states[id] === "spotted" || states[id] === "passed";
  return collection(
    network.edges.map(([a, b]) => {
      const na = byId.get(a);
      const nb = byId.get(b);
      let kind = "idle";
      if (na.stop && nb.stop && seen(a) && seen(b)) kind = "travelled";
      else if (live.has(edgeKey(a, b)) && (states[a] === "armed" || states[b] === "armed")) kind = "alert";
      return lineFeature([[na.lng, na.lat], [nb.lng, nb.lat]], { kind });
    }),
  );
}

/**
 * What each camera is doing, as a graph laid over the street map, north up:
 * grey idle, amber reading plates, green where the vehicle was seen. Alerts
 * travel the links as points of light. It can be dragged and zoomed.
 *
 * Cameras on roads that do not join are not linked: when the search has to
 * reach from one group to another it does so by distance, drawn as a circle
 * growing from where the vehicle was last seen.
 */
export default function NetworkMap({ schedule, network, snapshot, subscribe }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const liveRef = useRef({ styled: false, moved: false, network, schedule, hadAlerts: false, hadCircle: false });
  const hasToken = ensureMapboxToken();

  const live = liveRef.current;
  live.network = network;
  live.schedule = schedule;
  live.states = snapshot.states;

  function fit() {
    const map = mapRef.current;
    const state = liveRef.current;
    // Once the map has been dragged or zoomed by hand, it stays where it was put.
    if (!map || state.moved) return;
    const box = map.getContainer();
    const camera = framePoints(state.network.nodes.map((n) => [n.lng, n.lat]), 0, box.clientWidth, box.clientHeight, 40);
    map.jumpTo({ ...camera, zoom: Math.min(18, camera.zoom) });
  }

  useEffect(() => {
    if (!hasToken || !containerRef.current) return undefined;
    const state = liveRef.current;
    const first = state.network.nodes[0];
    const map = createShowMap(
      containerRef.current,
      {
        style: "mapbox://styles/mapbox/dark-v11",
        center: [first.lng, first.lat],
        zoom: 15,
        pitch: 0,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
      },
      (styled) => {
        ensureLayers(styled, "net-search", [
          { id: "net-search", type: "fill", paint: { "fill-color": GOLD, "fill-opacity": 0.1 } },
          { id: "net-search-edge", type: "line", paint: { "line-color": GOLD, "line-width": 2 } },
        ]);
        ensureLayers(styled, "net-edges", [
          {
            id: "net-edges-idle",
            type: "line",
            filter: ["==", ["get", "kind"], "idle"],
            paint: { "line-color": "hsl(210, 20%, 78%)", "line-width": 1.2, "line-opacity": 0.42 },
          },
          {
            id: "net-edges-alert-glow",
            type: "line",
            filter: ["==", ["get", "kind"], "alert"],
            paint: { "line-color": GOLD, "line-width": 10, "line-opacity": 0.25, "line-blur": 6 },
          },
          {
            id: "net-edges-alert",
            type: "line",
            filter: ["==", ["get", "kind"], "alert"],
            layout: { "line-cap": "round" },
            paint: { "line-color": GOLD, "line-width": 2.5 },
          },
          {
            id: "net-edges-travelled",
            type: "line",
            filter: ["==", ["get", "kind"], "travelled"],
            layout: { "line-cap": "round" },
            paint: { "line-color": GREEN, "line-width": 4.5 },
          },
        ]);
        ensureLayers(styled, "net-alerts", [
          {
            id: "net-alerts-glow",
            type: "circle",
            paint: { "circle-radius": 12, "circle-color": GOLD, "circle-opacity": 0.4, "circle-blur": 0.8 },
          },
          { id: "net-alerts", type: "circle", paint: { "circle-radius": 4, "circle-color": "hsl(48, 100%, 86%)" } },
        ]);
        state.styled = true;
        state.pushEdges?.();
        fit();
      },
    );
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "bottom-right");
    // A move with an input event behind it is the viewer's, not the page's.
    map.on("movestart", (event) => {
      if (event.originalEvent) state.moved = true;
    });
    mapRef.current = map;

    const observer = new ResizeObserver(() => {
      map.resize();
      fit();
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      markersRef.current.forEach(({ marker }) => marker.remove());
      markersRef.current = [];
      state.styled = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  // One DOM marker per camera.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markersRef.current.forEach(({ marker }) => marker.remove());
    markersRef.current = network.nodes.map((node) => {
      const el = document.createElement("div");
      el.className = "wow-node";
      el.dataset.kind = node.stop ? "stop" : "seed";
      el.dataset.state = liveRef.current.states[node.id] || "idle";
      el.innerHTML = '<span class="wow-node-ring"></span><span class="wow-node-core"></span><span class="wow-node-name"></span>';
      el.querySelector(".wow-node-core").textContent = node.stop ? String(node.stop) : "";
      el.querySelector(".wow-node-name").textContent = cameraLabel(node);
      return { id: node.id, el, marker: new mapboxgl.Marker({ element: el }).setLngLat([node.lng, node.lat]).addTo(map) };
    });
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, hasToken]);

  // Camera states and the links between them, only when one changes.
  useEffect(() => {
    const state = liveRef.current;
    state.pushEdges = () => {
      const map = mapRef.current;
      if (!map || !state.styled) return;
      map.getSource("net-edges")?.setData(edgeFeatures(network, snapshot.states, snapshot.links));
    };
    state.pushEdges();
    // The camera that has read a near-miss plate is marked while it is being
    // checked; it is still only "armed", never "spotted".
    const flagged = snapshot.phase === "lost" && snapshot.beat === 3 ? schedule.stops[snapshot.stop].decoyNodeId : null;
    for (const { id, el } of markersRef.current) {
      el.dataset.state = snapshot.states[id] || "idle";
      el.dataset.flagged = id === flagged ? "true" : "false";
    }
  }, [network, schedule, snapshot.states, snapshot.links, snapshot.phase, snapshot.beat, snapshot.stop]);

  // Per frame: each alert as a point of light on its link, and the widening
  // search as a circle.
  useEffect(() => {
    const state = liveRef.current;
    return subscribe((T) => {
      const map = mapRef.current;
      if (!map || !state.styled) return;

      const circles = lostCirclesAt(state.schedule, T);
      const searching = Boolean(circles && circles.search > 0);
      if (searching || state.hadCircle) {
        state.hadCircle = searching;
        const centre = searching && state.network.nodes.find((n) => n.id === circles.nodeId);
        map.getSource("net-search")?.setData(
          collection(
            searching
              ? [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [groundRing([centre.lng, centre.lat], circles.search)] } }]
              : [],
          ),
        );
      }

      const active = state.schedule.alerts.filter((a) => T >= a.t0 && T <= a.t1);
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

  return (
    <section className="wow-panel wow-net">
      <header className="wow-panel-head">
        <p className="wow-kicker">What each camera is doing</p>
        <p className="wow-panel-note">
          <strong>{snapshot.running}</strong> of {network.nodes.length} reading plates
        </p>
      </header>

      <div className="wow-cells" role="img" aria-label={`${snapshot.running} of ${network.nodes.length} cameras reading plates`}>
        {network.nodes.map((node) => (
          <i key={node.id} data-state={snapshot.states[node.id] || "idle"} />
        ))}
      </div>

      {hasToken ? (
        <div ref={containerRef} className="wow-map" />
      ) : (
        <div className="wow-map wow-map-missing">
          Set <code>VITE_MAPBOX_TOKEN</code> in <code>client/.env</code> to show the map.
        </div>
      )}

      <ul className="wow-legend">
        <li data-state="idle">Idle</li>
        <li data-state="armed">Reading plates</li>
        <li data-state="spotted">Vehicle seen here</li>
        <li data-state="passed">Already passed</li>
      </ul>
    </section>
  );
}
