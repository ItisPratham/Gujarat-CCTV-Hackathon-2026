// One plain sentence while the session and first view load. Rotating
// flavour text ("warming up the grid", "almost there, commander") reads as a
// game splash, not a police console, and it needs two timers to run.
export default function LoadingScreen({ message = "Loading operator console\u2026" }) {
  return (
    <div className="app-loading">
      <div className="loading-content">
        <div className="loading-pulse" />
        <p className="loading-message">{message}</p>
      </div>
    </div>
  );
}
