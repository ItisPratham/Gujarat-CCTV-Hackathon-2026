// Display formatters shared across views.

export function fmtTime(iso) {
  return new Date(iso).toLocaleString();
}

// For any label that promises UTC: `2026-10-06 17:38:45 UTC`, the shape the
// backend's HTML reports print. It never reads the browser's zone and sorts
// as text. The suffix stays even under a "… UTC" header, because these cells
// sit beside local times.
export function fmtUtc(iso) {
  const d = new Date(iso ?? NaN);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

// Milliseconds as mm:ss -- an offset into a recording, not a wall-clock time.
export function fmtMs(ms) {
  const totalSec = Math.floor(ms / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

// When a track first appears: wall-clock if the recording has a start time,
// otherwise an offset into the file.
export function occurrenceLabel(recording, track) {
  if (recording?.recorded_at) {
    const t = new Date(new Date(recording.recorded_at).getTime() + track.first_ms);
    return t.toLocaleString();
  }
  return `${fmtMs(track.first_ms)} into recording`;
}
