import { mapboxgl } from "../../lib/mapbox.js";
import { offsetM } from "./geo.js";

// What the maps fall back to when the hosted style cannot be fetched (no
// network at a venue): a plain dark ground. The route, the cameras and the
// alerts are all this page's own layers and markers, so the demo still reads
// without a single map tile.
const BLANK_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: "ground", type: "background", paint: { "background-color": "#0b0e13" } }],
};

const STYLE_TIMEOUT_MS = 6000;

/**
 * A Mapbox map that calls `onStyle` every time a style becomes ready -- the
 * hosted one, or the blank fallback after it -- so callers add their sources
 * and layers in one place and never care which ground they are drawn on.
 */
export function createShowMap(container, options, onStyle) {
  const map = new mapboxgl.Map({
    container,
    attributionControl: false,
    fadeDuration: 0,
    ...options,
  });
  map.addControl(new mapboxgl.AttributionControl({ compact: true }), "bottom-right");

  let ready = false;
  let fellBack = false;
  const fallBack = () => {
    if (ready || fellBack) return;
    fellBack = true;
    map.setStyle(BLANK_STYLE);
  };
  const timer = window.setTimeout(fallBack, STYLE_TIMEOUT_MS);
  map.on("style.load", () => {
    ready = true;
    window.clearTimeout(timer);
    onStyle(map);
  });
  // Registering an error listener stops Mapbox printing errors itself, and a
  // rejected layer is otherwise invisible: say so. Errors never trigger the
  // fallback -- one failed tile is not a missing style -- only the timeout does.
  map.on("error", (event) => {
    const message = String(event?.error?.message || "");
    if (message) console.warn("[wow map]", message);
  });
  map.once("remove", () => window.clearTimeout(timer));
  return map;
}

export function lineFeature(coordinates, properties = {}) {
  return { type: "Feature", properties, geometry: { type: "LineString", coordinates } };
}

export function pointFeature(coordinates, properties = {}) {
  return { type: "Feature", properties, geometry: { type: "Point", coordinates } };
}

export function collection(features) {
  return { type: "FeatureCollection", features };
}

/** A circle on the ground, `metres` across its radius, as a polygon ring. */
export function groundRing(centre, metres) {
  const points = [];
  for (let a = 0; a <= 360; a += 5) points.push(offsetM(centre, a, metres));
  return points;
}

export function boundsOf(points) {
  const bounds = new mapboxgl.LngLatBounds(points[0], points[0]);
  for (const point of points) bounds.extend(point);
  return bounds;
}

/**
 * The camera that frames `points` when the map is turned to `bearing`.
 *
 * Mapbox's own fitBounds fits the north-aligned box around the points and
 * then turns it, which for a diagonal route wastes close to half the panel.
 * This measures the points in the turned frame instead.
 */
export function framePoints(points, bearing, width, height, padding = 32) {
  const rad = Math.PI / 180;
  const lat0 = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  const lng0 = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const kx = 111320 * Math.cos(lat0 * rad);
  const ky = 110540;
  const cos = Math.cos(bearing * rad);
  const sin = Math.sin(bearing * rad);
  // Screen-right is bearing + 90, screen-up is bearing.
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of points) {
    const east = (p[0] - lng0) * kx;
    const north = (p[1] - lat0) * ky;
    const u = east * cos - north * sin;
    const v = east * sin + north * cos;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  const metresPerPixel = Math.max(
    (maxU - minU) / Math.max(40, width - padding * 2),
    (maxV - minV) / Math.max(40, height - padding * 2),
    0.25,
  );
  const u = (minU + maxU) / 2;
  const v = (minV + maxV) / 2;
  const east = u * cos + v * sin;
  const north = -u * sin + v * cos;
  return {
    center: [lng0 + east / kx, lat0 + north / ky],
    // Mapbox GL's 512-pixel tiles: metres per pixel at zoom 0 on the equator.
    zoom: Math.log2((78271.517 * Math.cos(lat0 * rad)) / metresPerPixel),
    bearing,
  };
}

/** Add a GeoJSON source and its layers once; safe to call again after a style swap. */
export function ensureLayers(map, sourceId, layers) {
  if (!map.getSource(sourceId)) map.addSource(sourceId, { type: "geojson", data: collection([]) });
  for (const layer of layers) {
    if (!map.getLayer(layer.id)) map.addLayer({ source: sourceId, ...layer });
  }
}
