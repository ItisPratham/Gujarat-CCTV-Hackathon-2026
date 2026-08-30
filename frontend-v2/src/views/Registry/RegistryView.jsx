import { NavLink, Route, Routes } from "react-router-dom";
import { FileWarning, Map, Table2 } from "lucide-react";

import PageHead from "../../components/PageHead.jsx";
import CameraListView from "./CameraListView.jsx";
import MapView from "./MapView.jsx";
import GapAnalysisView from "./GapAnalysisView.jsx";

function subNavClass({ isActive }) {
  return isActive ? "subnav-btn active" : "subnav-btn";
}

// Absorbs Model 1's three views as nested routes so they stay reachable
// without three top-level nav slots.
//
// The sub-navigation is deliberately a different shape from the primary nav
// -- an underline rail rather than a travelling pill -- so the two levels of
// hierarchy never read as the same thing.
export default function RegistryView() {
  return (
    <section>
      <PageHead
        title="Registry"
        subtitle="The camera catalogue and everything derived from it: the record itself, where those cameras actually are, and where the coverage is not."
      />

      <nav className="subnav" aria-label="Registry sections">
        <NavLink to="/registry" end className={subNavClass}>
          <Table2 size={14} strokeWidth={2} aria-hidden="true" />
          Camera list
        </NavLink>
        <NavLink to="/registry/map" className={subNavClass}>
          <Map size={14} strokeWidth={2} aria-hidden="true" />
          GIS map
        </NavLink>
        <NavLink to="/registry/gap-analysis" className={subNavClass}>
          <FileWarning size={14} strokeWidth={2} aria-hidden="true" />
          Gap analysis
        </NavLink>
      </nav>

      <Routes>
        <Route index element={<CameraListView />} />
        <Route path="map" element={<MapView />} />
        <Route path="gap-analysis" element={<GapAnalysisView />} />
      </Routes>
    </section>
  );
}
