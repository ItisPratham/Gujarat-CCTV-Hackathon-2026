import { useEffect, useMemo, useRef } from "react";

import { ensureMapboxToken, mapboxgl } from "../../lib/mapbox.js";
import { lostCirclesAt } from "./engine.js";
import { collection, createShowMap, ensureLayers, framePoints, groundRing, lineFeature, pointFeature } from "./maps.js";
import { cameraLabel } from "./network.js";
import { trailAt } from "./route.js";
import { agoText, clockText } from "./time.js";

const STYLES = {
  satellite: "mapbox://styles/mapbox/satellite-v9",
  streets: "mapbox://styles/mapbox/navigation-night-v1",
};
// Mapbox's style spec takes the comma form of hsl() only.
const COLOUR = {
  idle: "hsl(210, 20%, 86%)",
  armed: "hsl(42, 100%, 58%)",
  spotted: "hsl(150, 90%, 55%)",
  passed: "hsl(150, 60%, 45%)",
  ink: "#05070a",
};
const STATE_COLOUR = ["match", ["get", "state"], "armed", COLOUR.armed, "spotted", COLOUR.spotted, "passed", COLOUR.passed, COLOUR.idle];
const ROUND = { "line-cap": "round", "line-join": "round" };

/**
 * The vehicle on the road, seen from straight above, north up. It opens on
 * the whole route and can be dragged and zoomed like any map.
 *
 * Every line sits on a dark casing, and the imagery under it is turned down,
 * so the trail reads at a glance: solid green where a camera saw the vehicle,
 * dotted yellow where its position is only an estimate.
 */
export default function TripMap({ schedule, network, snapshot, subscribe, satellite }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const statusRef = useRef(null);
  const detailRef = useRef(null);
  const liveRef = useRef({ schedule, network, stamps: [], styled: false, moved: false, shown: {} });
  const stopMarkersRef = useRef([]);
  const hasToken = ensureMapboxToken();

  const stopNodes = useMemo(
    () => network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop),
    [network],
  );

  const live = liveRef.current;
  live.schedule = schedule;
  live.network = network;
  live.stamps = snapshot.stamps;
  live.states = snapshot.states;

  function fit() {
    const map = mapRef.current;
    const state = liveRef.current;
    // Once the map has been dragged or zoomed by hand, it stays where it was put.
    if (!map || state.moved) return;
    const points = [
      ...state.network.route.pieces.flatMap((piece) => piece.drawn),
      ...state.network.nodes.filter((n) => n.stop).map((n) => [n.lng, n.lat]),
    ];
    const box = map.getContainer();
    const camera = framePoints(points, 0, box.clientWidth, box.clientHeight, 56);
    map.jumpTo({ ...camera, zoom: Math.min(17.5, camera.zoom), pitch: 0 });
  }

  useEffect(() => {
    if (!hasToken || !containerRef.current) return undefined;
    const state = liveRef.current;
    const map = createShowMap(
      containerRef.current,
      {
        style: satellite ? STYLES.satellite : STYLES.streets,
        center: [stopNodes[0].lng, stopNodes[0].lat],
        zoom: 15,
        pitch: 0,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
      },
      (styled) => {
        // Imagery is the background here, not the subject.
        if (styled.getLayer("satellite")) {
          styled.setPaintProperty("satellite", "raster-brightness-max", 0.58);
          styled.setPaintProperty("satellite", "raster-saturation", -0.5);
          styled.setPaintProperty("satellite", "raster-contrast", 0.12);
        }
        ensureLayers(styled, "trip-road", [
          { id: "trip-road-casing", type: "line", layout: ROUND, paint: { "line-color": COLOUR.ink, "line-width": 8, "line-opacity": 0.75 } },
          { id: "trip-road", type: "line", layout: ROUND, paint: { "line-color": "hsl(210, 30%, 92%)", "line-width": 3, "line-opacity": 0.8 } },
        ]);
        ensureLayers(styled, "trip-search", [
          { id: "trip-search", type: "fill", paint: { "fill-color": COLOUR.armed, "fill-opacity": 0.14 } },
          { id: "trip-search-edge", type: "line", paint: { "line-color": COLOUR.armed, "line-width": 2.5 } },
        ]);
        ensureLayers(styled, "trip-could", [
          { id: "trip-could-edge", type: "line", paint: { "line-color": "hsl(4, 90%, 66%)", "line-width": 2.5, "line-dasharray": [1.5, 1.5] } },
        ]);
        ensureLayers(styled, "trip-inferred", [
          { id: "trip-inferred-casing", type: "line", layout: ROUND, paint: { "line-color": COLOUR.ink, "line-width": 10 } },
          { id: "trip-inferred", type: "line", layout: ROUND, paint: { "line-color": "hsl(48, 100%, 60%)", "line-width": 5.5, "line-dasharray": [0.3, 1.6] } },
        ]);
        ensureLayers(styled, "trip-seen", [
          { id: "trip-seen-casing", type: "line", layout: ROUND, paint: { "line-color": COLOUR.ink, "line-width": 12 } },
          { id: "trip-seen", type: "line", layout: ROUND, paint: { "line-color": COLOUR.spotted, "line-width": 7 } },
        ]);
        ensureLayers(styled, "trip-cameras", [
          {
            id: "trip-cameras",
            type: "circle",
            paint: {
              "circle-radius": ["match", ["get", "state"], "idle", 4.5, 8],
              "circle-color": STATE_COLOUR,
              "circle-stroke-width": 2,
              "circle-stroke-color": COLOUR.ink,
            },
          },
        ]);
        state.styled = true;
        state.pushStatic?.();
        state.pushStates?.();
        fit();
      },
    );
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "bottom-right");
    // A move with an input event behind it is the viewer's, not the page's.
    map.on("movestart", (event) => {
      if (event.originalEvent) state.moved = true;
    });
    mapRef.current = map;

    const bike = document.createElement("div");
    bike.className = "wow-bike";
    bike.dataset.mode = "hidden";
    bike.innerHTML = '<span class="wow-bike-ring"></span><span class="wow-bike-arrow"></span>';
    state.marker = new mapboxgl.Marker({ element: bike, rotationAlignment: "map" })
      .setLngLat([stopNodes[0].lng, stopNodes[0].lat])
      .addTo(map);

    const observer = new ResizeObserver(() => {
      map.resize();
      fit();
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      state.marker?.remove();
      state.styled = false;
      map.remove();
      mapRef.current = null;
    };
    // The map is built once; its style is swapped below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  // Satellite or street map. The layers come back through the style callback.
  const styleRef = useRef(satellite);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRef.current === satellite) return;
    styleRef.current = satellite;
    liveRef.current.styled = false;
    map.setStyle(satellite ? STYLES.satellite : STYLES.streets);
  }, [satellite]);

  // The road, and a numbered pin for each camera with footage. DOM markers
  // rather than a symbol layer so they survive the blank fallback style,
  // which has no glyphs.
  useEffect(() => {
    const state = liveRef.current;
    const map = mapRef.current;
    state.pushStatic = () => {
      if (!map || !state.styled) return;
      map.getSource("trip-road")?.setData(collection(network.route.pieces.map((piece) => lineFeature(piece.drawn))));
    };
    state.pushStatic();
    if (!map) return;
    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = stopNodes.map((node) => {
      const el = document.createElement("div");
      el.className = "wow-pin";
      el.dataset.state = state.states?.[node.id] || "idle";
      el.textContent = String(node.stop);
      return new mapboxgl.Marker({ element: el }).setLngLat([node.lng, node.lat]).addTo(map);
    });
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, hasToken]);

  // Camera colours, only when a camera changes state.
  useEffect(() => {
    const state = liveRef.current;
    state.pushStates = () => {
      const map = mapRef.current;
      if (!map || !state.styled) return;
      const of = (id) => snapshot.states[id] || "idle";
      map.getSource("trip-cameras")?.setData(
        collection(network.nodes.filter((n) => !n.stop).map((n) => pointFeature([n.lng, n.lat], { state: of(n.id) }))),
      );
      stopMarkersRef.current.forEach((marker, i) => {
        marker.getElement().dataset.state = of(stopNodes[i].id);
      });
    };
    state.pushStates();
  }, [network, snapshot.states, stopNodes]);

  // Per frame: the vehicle, its trail, the search circles and the readout.
  useEffect(() => {
    const state = liveRef.current;
    const set = (ref, key, text) => {
      if (state.shown[key] === text || !ref.current) return;
      state.shown[key] = text;
      ref.current.textContent = text;
    };
    return subscribe((T) => {
      const map = mapRef.current;
      if (!map || !state.styled) return;
      const plan = state.schedule;
      const route = state.network.route;
      const { seen, inferred, now } = trailAt(plan, route, T);

      const el = state.marker.getElement();
      const mode = now.mode;
      if (el.dataset.mode !== mode) el.dataset.mode = mode;
      if (now.point) state.marker.setLngLat(now.point).setRotation(now.bearing || 0);

      map.getSource("trip-seen")?.setData(collection(seen.map((line) => lineFeature(line))));
      map.getSource("trip-inferred")?.setData(collection(inferred.map((line) => lineFeature(line))));

      const circles = lostCirclesAt(plan, T);
      const centre = circles && state.network.nodes.find((n) => n.id === circles.nodeId);
      const disc = (metres) => ({
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [groundRing([centre.lng, centre.lat], metres)] },
      });
      map.getSource("trip-could")?.setData(collection(circles && circles.could > 0 ? [disc(circles.could)] : []));
      map.getSource("trip-search")?.setData(collection(circles && circles.search > 0 ? [disc(circles.search)] : []));

      // The last camera to confirm is the last stop whose lock has passed;
      // its time is the one the clock recorded.
      let last = -1;
      plan.stops.forEach((stop, i) => {
        if (T >= stop.lock) last = i;
      });
      const stops = state.network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
      const since = last >= 0 ? T - plan.stops[last].lock : 0;
      if (statusRef.current && statusRef.current.dataset.mode !== mode) statusRef.current.dataset.mode = mode;
      if (mode === "hidden") {
        set(statusRef, "status", "No sighting yet");
        set(detailRef, "detail", "Waiting for a camera to read the plate");
      } else if (mode === "seen") {
        const near = route.stops.findIndex((stop) => stop.piece === now.piece && now.d >= stop.seenFrom && now.d <= stop.seenTo);
        // Confirmed only once this camera has locked, not the one before it.
        const inView = now.ghost ?? Math.max(0, near);
        set(statusRef, "status", `In view of ${cameraLabel(stops[inView])}`);
        set(detailRef, "detail", last >= inView ? `Plate confirmed at ${clockText(state.stamps[inView])}` : "Reading the plate");
      } else if (mode === "inferred") {
        set(statusRef, "status", "No camera on this stretch");
        set(detailRef, "detail", `Position estimated. Last seen at ${cameraLabel(stops[last])}, ${agoText(since)}`);
      } else {
        set(statusRef, "status", "Track lost");
        set(
          detailRef,
          "detail",
          circles && circles.search > 0
            ? `Searching every camera within ${plan.stops[last].wideRadius} m of ${cameraLabel(stops[last])}`
            : `No camera has seen it since ${cameraLabel(stops[last])}, ${agoText(since)}`,
        );
      }
    });
  }, [subscribe]);

  return (
    <section className="wow-panel wow-trip">
      {hasToken ? (
        <div ref={containerRef} className="wow-map" />
      ) : (
        <div className="wow-map wow-map-missing">
          Set <code>VITE_MAPBOX_TOKEN</code> in <code>client/.env</code> to show the map.
        </div>
      )}
      <div className="wow-trip-hud">
        <p className="wow-kicker">Where the vehicle is</p>
        <p ref={statusRef} className="wow-trip-status" data-mode="hidden" />
        <p ref={detailRef} className="wow-trip-detail" />
      </div>
      <ul className="wow-trip-key">
        <li data-kind="seen">Seen by a camera</li>
        <li data-kind="inferred">Estimated</li>
      </ul>
    </section>
  );
}
