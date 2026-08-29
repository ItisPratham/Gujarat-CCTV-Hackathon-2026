import { NavLink, Route, Routes } from "react-router-dom";

import LiveView from "./views/Live/LiveView.jsx";
import AlertsView from "./views/Alerts/AlertsView.jsx";
import JourneyView from "./views/Journey/JourneyView.jsx";
import WatchlistView from "./views/Watchlist/WatchlistView.jsx";
import RegistryView from "./views/Registry/RegistryView.jsx";
import { AlertsProvider } from "./context/AlertsContext.jsx";
import AlertsNavBadge from "./context/AlertsNavBadge.jsx";
import { CamerasProvider } from "./context/CamerasContext.jsx";
import { ToastProvider } from "./components/Toast.jsx";

function navClass({ isActive }) {
  return isActive ? "nav-btn active" : "nav-btn";
}

export default function App() {
  return (
    <ToastProvider>
      <CamerasProvider>
        <AlertsProvider>
          <header>
            <h1>
              Sentinel <span className="sub">Operator Console</span>
            </h1>
            <nav>
              <NavLink to="/live" className={navClass}>
                Live
              </NavLink>
              <NavLink to="/alerts" className={navClass}>
                Alerts
                <AlertsNavBadge />
              </NavLink>
              <NavLink to="/journey" className={navClass}>
                Journey
              </NavLink>
              <NavLink to="/watchlist" className={navClass}>
                Watchlist
              </NavLink>
              <NavLink to="/registry" className={navClass}>
                Registry
              </NavLink>
            </nav>
          </header>

          <main>
            <Routes>
              <Route path="/" element={<LiveView />} />
              <Route path="/live" element={<LiveView />} />
              <Route path="/alerts" element={<AlertsView />} />
              <Route path="/journey" element={<JourneyView />} />
              <Route path="/journey/:plate" element={<JourneyView />} />
              <Route path="/watchlist" element={<WatchlistView />} />
              <Route path="/registry/*" element={<RegistryView />} />
            </Routes>
          </main>
        </AlertsProvider>
      </CamerasProvider>
    </ToastProvider>
  );
}
