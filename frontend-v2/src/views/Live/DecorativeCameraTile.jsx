import { demoFillerImageUrl } from "../../api.js";
import { LiveBadge } from "../../components/Badge.jsx";

// Purely cosmetic screen-density for a demo recording -- these are NOT
// Camera rows and carry no camera_id, so they can never appear in the
// registry, GIS map, gap analysis, exports, or audit log. LiveView renders
// a handful of these interspersed with the real (relayed or hosted) demo
// streams so the grid reads as "many cameras onboarded" without touching
// any real data path.
//
// The background photo comes from GET /demo/filler-image/{index} -- the
// same onboarding-survey stills the app already serves per-camera at
// GET /survey/{camera_id}/frame, not a separate placeholder asset. A real
// photo (however static) reads as a camera far more than a drawn gradient
// does; the slow zoom/pan below is what a fixed CCTV camera's own sensor
// noise and this app's own build_pan_clip.py fixture technique both already
// look like, not something invented for this purpose. Some source stills
// carry their own burned-in timestamp/location text near an edge -- the
// baseline zoom pushes edges mostly out of frame, and the top/bottom
// scrims (plus this tile's own name label) cover what's left.
const LOCATIONS = [
  "Kankaria Circle, Ahmedabad", "Vastrapur Lake, Ahmedabad", "Sabarmati Riverfront",
  "CG Road, Ahmedabad", "Naroda GIDC", "Bopal Cross Road", "Chandkheda Chowk",
  "Gandhinagar Sector 21", "Vadodara Race Course Circle", "Surat Ring Road",
  "Rajkot Race Course Circle", "Bhavnagar Ghogha Circle", "Anand Char Rasta",
  "Jamnagar Bedi Gate", "Junagadh Chittakhana Chowk", "Mehsana Highway Circle",
];

function camLabel(index) {
  return `CAM-${(340 + index * 37) % 900}`;
}

export default function DecorativeCameraTile({ index }) {
  const location = LOCATIONS[index % LOCATIONS.length];
  // Offsetting each tile's pan/zoom start keeps a whole grid of these from
  // visibly moving in lockstep -- the same "not obviously synthetic" goal
  // the 12s-looping still images this stands in for were chosen for.
  const delay = -((index * 4013) % 12000) / 1000;
  // A few distinct pan directions, cycled by index, so tiles don't all
  // drift the same way even when their delays differ.
  const panVariant = index % 4;

  return (
    <div className="camera-tile camera-tile-decorative" aria-hidden="true">
      <img
        className={`camera-tile-decorative-img camera-tile-decorative-pan-${panVariant}`}
        style={{ animationDelay: `${delay}s` }}
        src={demoFillerImageUrl(index)}
        alt=""
        loading="lazy"
        draggable={false}
      />
      <div className="camera-tile-decorative-topscrim" />
      <div className="camera-tile-overlay">
        <span className="camera-tile-name">{location} · {camLabel(index)}</span>
        <LiveBadge value={true} />
      </div>
    </div>
  );
}
