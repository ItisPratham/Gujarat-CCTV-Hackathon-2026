import { Link } from "react-router-dom";

import { trackThumbUrl } from "../../api.js";
import { CertaintyMark } from "../../components/Badge.jsx";

function fmtMs(ms) {
  const totalSec = Math.floor(ms / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function whenLabel(recording, track) {
  if (recording.recorded_at) {
    return new Date(new Date(recording.recorded_at).getTime() + track.first_ms).toLocaleString();
  }
  return `${fmtMs(track.first_ms)} into recording`;
}

// One card per recording that has at least one hit -- not one card per
// track -- because the operator's question is "which recordings show this
// vehicle", and a recording with three merged occurrences is one answer,
// not three.
export default function ResultsGrid({ hits, query }) {
  if (hits.length === 0) {
    // DESIGN.md §7: state what was searched and the one action that fills
    // the screen, in the interface's own voice -- never a bare "no data".
    return (
      <p className="hint">
        No matches for {query}. Only recordings with a finished vehicle ingest run are searched --
        check <Link to="/investigate">Recordings</Link> for one still queued or running.
      </p>
    );
  }

  const byRecording = new Map();
  for (const hit of hits) {
    const key = hit.recording.id;
    if (!byRecording.has(key)) byRecording.set(key, { recording: hit.recording, hits: [] });
    byRecording.get(key).hits.push(hit);
  }
  const groups = [...byRecording.values()].sort(
    (a, b) => Math.max(...b.hits.map((h) => h.track.best_conf)) - Math.max(...a.hits.map((h) => h.track.best_conf)),
  );

  return (
    <div className="results-grid">
      {groups.map(({ recording, hits: recordingHits }) => {
        const best = recordingHits.reduce((a, b) => (b.track.best_conf > a.track.best_conf ? b : a));
        const occurrences = new Set(recordingHits.map((h) => h.track.occurrence_index)).size;
        return (
          <div key={recording.id} className="result-card">
            <Link to={`/investigate/recordings/${recording.id}?run=${best.track.run_id}&track=${best.track.track_ref}`}>
              {best.track.thumb_path ? (
                <img
                  src={trackThumbUrl(best.track.run_id, best.track.track_ref)}
                  alt=""
                  className="result-card-thumb"
                />
              ) : (
                <div className="result-card-thumb result-card-thumb-empty">no thumbnail</div>
              )}
            </Link>
            <div className="result-card-body">
              <Link to={`/investigate/recordings/${recording.id}?run=${best.track.run_id}&track=${best.track.track_ref}`}>
                {recording.original_filename}
              </Link>
              <p className="hint">
                {recording.department} · {occurrences} occurrence{occurrences === 1 ? "" : "s"}
              </p>
              <div className="result-card-chips">
                {recordingHits.map((h) => (
                  <Link
                    key={`${h.track.run_id}:${h.track.track_ref}`}
                    to={`/investigate/recordings/${recording.id}?run=${h.track.run_id}&track=${h.track.track_ref}`}
                    className="result-chip"
                    title={`${h.match_kind} match, ${(h.track.best_conf * 100).toFixed(0)}% detection confidence`}
                  >
                    {/* match_kind is how confident the SEARCH is that this
                        track is the plate asked for -- exact string match vs
                        pg_trgm fuzzy -- which is exactly the kind of thing
                        DESIGN.md puts on the epistemic channel (texture),
                        never colour. Distinct from the OCR's own
                        confirmed/tentative read status, shown per-track in
                        RecordingDetailView -- conflating the two would
                        mislabel a fuzzy-matched but zero-edit-confirmed
                        plate as "inferred". */}
                    <CertaintyMark
                      state={h.match_kind === "exact" ? "confirmed" : "inferred"}
                      value={whenLabel(recording, h.track)}
                      label={h.match_kind === "exact" ? undefined : "fuzzy match"}
                    />
                  </Link>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
