// These four encode the project's provenance rule -- an inference must
// never render as if it were a confirmed fact -- and are used in every view
// that lists a camera or a detection.
//
// Each badge now carries a shape as well as a colour: a filled dot for a
// confirmed state, a hollow ring for an unknown one, a dashed border for an
// inference. Colour alone cannot be the carrier of a distinction this
// project treats as a correctness property, and roughly 1 in 12 men cannot
// separate the green and red these badges lean on.

function Dot({ hollow = false }) {
  return (
    <span
      className="badge-dot"
      style={hollow ? { background: "transparent", boxShadow: "inset 0 0 0 1.5px currentColor" } : undefined}
      aria-hidden="true"
    />
  );
}

export function LiveBadge({ value }) {
  if (value === true)
    return (
      <span className="badge badge-ok">
        <Dot /> live
      </span>
    );
  if (value === false)
    return (
      <span className="badge badge-bad">
        <Dot /> offline
      </span>
    );
  return (
    <span className="badge badge-muted">
      <Dot hollow /> unknown
    </span>
  );
}

export function AnprBadge({ value }) {
  if (value === true)
    return (
      <span className="badge badge-ok">
        <Dot /> viable
      </span>
    );
  if (value === false)
    return (
      <span className="badge badge-bad">
        <Dot /> not viable
      </span>
    );
  return (
    <span className="badge badge-muted">
      <Dot hollow /> not surveyed
    </span>
  );
}

export function GeocodeBadge({ value }) {
  if (value === "exact")
    return (
      <span className="badge badge-ok">
        <Dot /> exact
      </span>
    );
  if (value === "approximate")
    return (
      <span className="badge badge-warn">
        <Dot /> approximate
      </span>
    );
  if (value === "failed")
    return (
      <span className="badge badge-bad">
        <Dot /> unplaced
      </span>
    );
  return (
    <span className="badge badge-muted">
      <Dot hollow /> pending
    </span>
  );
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
    return (
      <span className="badge badge-confirmed">
        <Dot /> confirmed
      </span>
    );
  }
  return null;
}
