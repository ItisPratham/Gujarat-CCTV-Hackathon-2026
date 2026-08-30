import { useState } from "react";

import { api } from "../../api.js";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import ResultsGrid from "./ResultsGrid.jsx";

// Plate search only -- person/photo search is Phase 2 (needs ReID
// embeddings, not built yet; see docs/investigate-testing.md).
export default function SearchView() {
  usePageTitle("Investigate search");
  const [plate, setPlate] = useState("");
  const [fuzzy, setFuzzy] = useState(true);
  const [hits, setHits] = useState(null);
  const [searchedFor, setSearchedFor] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function onSearch(e) {
    e.preventDefault();
    const value = plate.trim();
    if (!value) return;
    setLoading(true);
    setError(null);
    try {
      setHits(
        await api("/investigate/search/plate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ plate: value, fuzzy, limit: 50 }),
        }),
      );
      setSearchedFor(value);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <form className="toolbar" onSubmit={onSearch}>
        <input
          placeholder="Search plate, e.g. GJ01AB1234"
          value={plate}
          onChange={(e) => setPlate(e.target.value)}
          style={{ maxWidth: 240 }}
        />
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={fuzzy} onChange={(e) => setFuzzy(e.target.checked)} />
          Fuzzy match
        </label>
        <button type="submit" className="primary" disabled={loading}>
          {loading ? "Searching…" : "Search"}
        </button>
      </form>

      {!hits && <p className="hint">Search a plate across every recording you can see that has finished a vehicle ingest run.</p>}
      {error && <p className="hint">Error: {error}</p>}
      {hits && <ResultsGrid hits={hits} query={searchedFor} />}
    </>
  );
}
