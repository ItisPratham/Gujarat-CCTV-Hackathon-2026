// Ported from frontend/app.js's badgeForLive/badgeForAnpr/badgeForGeocode/
// metadataBadge. These four encode the project's provenance rule -- an
// inference must never render as if it were a confirmed fact -- and are used
// in every view that lists a camera or a detection. Same badge-* CSS classes
// as the vanilla app (style.css), so this is a like-for-like port, not a
// redesign.

export function LiveBadge({ value }) {
  if (value === true) return <span className="badge badge-ok">live</span>;
  if (value === false) return <span className="badge badge-bad">offline</span>;
  return <span className="badge badge-muted">unknown</span>;
}

export function AnprBadge({ value }) {
  if (value === true) return <span className="badge badge-ok">viable</span>;
  if (value === false) return <span className="badge badge-bad">not viable</span>;
  return <span className="badge badge-muted">not surveyed</span>;
}

export function GeocodeBadge({ value }) {
  if (value === "exact") return <span className="badge badge-ok">exact</span>;
  if (value === "approximate") return <span className="badge badge-warn">approximate</span>;
  if (value === "failed") return <span className="badge badge-bad">unplaced</span>;
  return <span className="badge badge-muted">pending</span>;
}

export function MetadataBadge({ camera }) {
  if (!camera.department && !camera.ownership && !camera.camera_type) return null;
  if (camera.metadata_confidence === "inferred") {
    return (
      <span
        className="badge badge-inferred"
        title="Derived from a place-name guess, not a confirmed source"
      >
        inferred
      </span>
    );
  }
  if (camera.metadata_confidence === "confirmed") {
    return <span className="badge badge-confirmed">confirmed</span>;
  }
  return null;
}
