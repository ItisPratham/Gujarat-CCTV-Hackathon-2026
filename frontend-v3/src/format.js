// Display formatters shared across views.

export function fmtTime(iso) {
  return new Date(iso).toLocaleString();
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
