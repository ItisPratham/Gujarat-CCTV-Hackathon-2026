import { useEffect, useMemo, useRef, useState } from "react";

import { ensureMapboxToken, mapboxgl } from "../../lib/mapbox.js";
import { bearingDeg, pointAlong, sliceAlong, turnDeg } from "./geo.js";
import { boundsOf, collection, createShowMap, ensureLayers, lineFeature, pointFeature } from "./maps.js";
import { cameraLabel } from "./network.js";
import { loadRoute, prepareRoute, travelledAt } from "./route.js";

const FOLLOW = { zoom: 16.9, pitch: 56 };
const STATE_COLOUR = {
  idle: "hsl(220, 12%, 38%)",
  armed: "hsl(38, 92%, 60%)",
  spotted: "hsl(152, 70%, 54%)",
  passed: "hsl(152, 34%, 40%)",
};
// A town two-wheeler's pace, used only to say how much the journey has been
// shortened for the demo when cameras are placed further apart than the
// footage lasts.
const TOWN_SPEED_MPS = 30 / 3.6;

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function smooth(value) {
  const x = clamp01(value);
  return x * x * (3 - 2 * x);
}

export default function TripMap({ schedule, network, snapshot, subscribe }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const liveRef = useRef({ prepared: null, schedule, overview: null, bearing: null, lastT: 0, styled: false });
  const stopMarkersRef = useRef([]);
  const hasToken = ensureMapboxToken();

  const stopNodes = useMemo(
    () => network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop),
    [network],
  );
  const stopKey = stopNodes.map((n) => `${n.lng.toFixed(6)},${n.lat.toFixed(6)}`).join(";");
  const [prepared, setPrepared] = useState(null);

  // Straight segments at once, so there is always a route; the road-following
  // line replaces it when it arrives.
  useEffect(() => {
    let cancelled = false;
    const points = stopNodes.map((n) => [n.lng, n.lat]);
    setPrepared(prepareRoute({ line: points, joints: points.map((_p, i) => i), source: "straight" }));
    loadRoute(points).then((route) => {
      if (!cancelled && route.source === "roads") setPrepared(prepareRoute(route));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopKey]);

  useEffect(() => {
    if (!hasToken || !containerRef.current) return undefined;
    const live = liveRef.current;
    const map = createShowMap(
      containerRef.current,
      {
        style: "mapbox://styles/mapbox/navigation-night-v1",
        center: [stopNodes[0].lng, stopNodes[0].lat],
        zoom: 15,
        pitch: 40,
        interactive: false,
      },
      (styled) => {
        ensureLayers(styled, "trip-planned", [
          {
            id: "trip-planned",
            type: "line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "hsl(36, 40%, 92%)", "line-width": 5, "line-opacity": 0.55 },
          },
        ]);
        ensureLayers(styled, "trip-done", [
          {
            id: "trip-done-glow",
            type: "line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "hsl(152, 70%, 54%)", "line-width": 16, "line-opacity": 0.22, "line-blur": 10 },
          },
          {
            id: "trip-done",
            type: "line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "hsl(152, 78%, 62%)", "line-width": 5 },
          },
        ]);
        ensureLayers(styled, "trip-cameras", [
          {
            id: "trip-cameras-halo",
            type: "circle",
            paint: {
              "circle-radius": ["match", ["get", "state"], "armed", 13, 0],
              "circle-color": STATE_COLOUR.armed,
              "circle-opacity": 0.2,
              "circle-pitch-alignment": "map",
            },
          },
          {
            id: "trip-cameras",
            type: "circle",
            paint: {
              "circle-radius": ["match", ["get", "state"], "idle", 4, 6],
              "circle-color": [
                "match", ["get", "state"],
                "armed", STATE_COLOUR.armed,
                "spotted", STATE_COLOUR.spotted,
                "passed", STATE_COLOUR.passed,
                STATE_COLOUR.idle,
              ],
              "circle-stroke-width": 1.5,
              "circle-stroke-color": "#0b0e13",
              "circle-pitch-alignment": "map",
            },
          },
        ]);
        live.styled = true;
        live.pushStatic?.();
        live.pushStates?.();
      },
    );
    mapRef.current = map;

    const bike = document.createElement("div");
    bike.className = "wow-bike";
    bike.innerHTML = '<span class="wow-bike-ring"></span><span class="wow-bike-arrow"></span>';
    live.marker = new mapboxgl.Marker({ element: bike, rotationAlignment: "map", pitchAlignment: "map" })
      .setLngLat([stopNodes[0].lng, stopNodes[0].lat])
      .addTo(map);

    const observer = new ResizeObserver(() => map.resize());
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      live.marker?.remove();
      live.styled = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  // Numbered pins for the cameras with footage. DOM markers rather than a
  // symbol layer so they survive the blank fallback style, which has no glyphs.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = stopNodes.map((node) => {
      const el = document.createElement("div");
      el.className = "wow-pin";
      el.dataset.state = "idle";
      el.textContent = String(node.stop);
      return new mapboxgl.Marker({ element: el })
        .setLngLat([node.lng, node.lat])
        .addTo(map);
    });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopKey, hasToken]);

  // Route geometry and the overview camera, whenever either input changes.
  useEffect(() => {
    const live = liveRef.current;
    live.prepared = prepared;
    live.schedule = schedule;
    live.pushStatic = () => {
      const map = mapRef.current;
      if (!map || !live.styled || !live.prepared) return;
      map.getSource("trip-planned")?.setData(lineFeature(live.prepared.line));
      const camera = map.cameraForBounds(boundsOf(live.prepared.line), {
        padding: { top: 70, bottom: 60, left: 50, right: 50 },
        bearing: bearingDeg(live.prepared.line[0], live.prepared.line.at(-1)) - 90,
        pitch: 0,
      });
      if (camera) live.overview = { center: camera.center.toArray(), zoom: Math.min(16.2, camera.zoom), bearing: camera.bearing };
    };
    live.pushStatic();
  }, [prepared, schedule]);

  // Camera colours, only when one of them changes.
  useEffect(() => {
    const live = liveRef.current;
    live.pushStates = () => {
      const map = mapRef.current;
      if (!map || !live.styled) return;
      map.getSource("trip-cameras")?.setData(
        collection(
          network.nodes
            .filter((n) => !n.stop)
            .map((n) => pointFeature([n.lng, n.lat], { state: snapshot.states[n.id] || "idle" })),
        ),
      );
      stopMarkersRef.current.forEach((marker, i) => {
        marker.getElement().dataset.state = snapshot.states[stopNodes[i].id] || "idle";
      });
    };
    live.pushStates();
  }, [network, snapshot.states, stopNodes]);

  // Per frame: the vehicle, the travelled line, and a camera that follows it.
  useEffect(() => {
    const live = liveRef.current;
    return subscribe((T, dt) => {
      const map = mapRef.current;
      const route = live.prepared;
      if (!map || !live.styled || !route) return;
      const plan = live.schedule;
      const travelled = travelledAt(plan, route, T);
      const { point, bearing } = pointAlong(route.line, route.cumulative, travelled);
      live.marker.setLngLat(point).setRotation(bearing);
      live.marker.getElement().style.opacity = T < plan.stops[0].start - 1.2 ? "0" : "1";
      map.getSource("trip-done")?.setData(lineFeature(sliceAlong(route.line, route.cumulative, travelled)));

      // Aim just ahead of the vehicle: the tilt already shows the road to
      // come, and this keeps the stretch just ridden in view behind it.
      const ahead = pointAlong(route.line, route.cumulative, travelled + 10).point;
      const jumped = Math.abs(T - live.lastT) > 1.5;
      live.lastT = T;
      if (live.bearing === null || jumped) live.bearing = bearing;
      else live.bearing += turnDeg(live.bearing, bearing) * (1 - Math.exp(-dt * 1.6));

      const first = plan.stops[0].start;
      const follow = Math.min(smooth((T - (first - 1.6)) / 2.6), 1 - smooth((T - plan.outroStart) / 2.6));
      const over = live.overview;
      if (!over || follow >= 1) {
        map.jumpTo({ center: ahead, zoom: FOLLOW.zoom, pitch: FOLLOW.pitch, bearing: live.bearing });
        return;
      }
      map.jumpTo({
        center: [over.center[0] + (ahead[0] - over.center[0]) * follow, over.center[1] + (ahead[1] - over.center[1]) * follow],
        zoom: over.zoom + (FOLLOW.zoom - over.zoom) * follow,
        pitch: FOLLOW.pitch * follow,
        bearing: over.bearing + turnDeg(over.bearing, live.bearing) * follow,
      });
    });
  }, [subscribe]);

  const { phase, stop: stopIndex, states } = snapshot;
  const timing = schedule.stops[stopIndex];
  const lastSeen = phase === "watch" && stopIndex > 0 ? schedule.stops[stopIndex - 1] : phase === "watch" ? null : timing;
  const byId = useMemo(() => new Map(network.nodes.map((n) => [n.id, n])), [network]);
  const watching = network.nodes.filter((n) => states[n.id] === "armed");

  // Cameras placed further apart than the clips last make the vehicle cross
  // the map faster than it could ride. Say so, with the actual factor.
  const speedUp = useMemo(() => {
    if (!prepared) return 1;
    const metres = prepared.stopAt.at(-1) - prepared.stopAt[0];
    const shown = schedule.stops.at(-1).lock - schedule.stops[0].lock;
    return metres / TOWN_SPEED_MPS / shown;
  }, [prepared, schedule]);

  return (
    <section className="wow-panel wow-trip">
      <header className="wow-panel-head">
        <p className="wow-kicker">Where the vehicle is</p>
        <p className="wow-panel-note">
          {phase === "intro"
            ? "Not seen yet"
            : lastSeen
              ? `Last confirmed at ${cameraLabel(byId.get(lastSeen.nodeId))}`
              : "Approaching the first camera"}
        </p>
      </header>
      {hasToken ? (
        <div ref={containerRef} className="wow-map" />
      ) : (
        <div className="wow-map wow-map-missing">
          Set <code>VITE_MAPBOX_TOKEN</code> in <code>client/.env</code> to show the map.
        </div>
      )}
      <footer className="wow-trip-foot">
        <span className="wow-trip-foot-label">Reading plates now</span>
        <span className="wow-trip-foot-cams">
          {watching.length === 0
            ? "—"
            : watching.slice(0, 6).map((n) => (
                <i key={n.id} className={n.stop ? "is-stop" : ""}>
                  {cameraLabel(n).replace("CAM ", "")}
                </i>
              ))}
          {watching.length > 6 && <em>+{watching.length - 6}</em>}
        </span>
        {speedUp >= 1.5 && (
          <span className="wow-trip-foot-speed">Journey shown about {Math.round(speedUp)}× faster than it was ridden</span>
        )}
      </footer>
    </section>
  );
}
