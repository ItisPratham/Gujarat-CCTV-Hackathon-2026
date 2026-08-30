import { Route, Routes, useLocation } from "react-router-dom";

import LiveView from "./views/Live/LiveView.jsx";
import AlertsView from "./views/Alerts/AlertsView.jsx";
import JourneyView from "./views/Journey/JourneyView.jsx";
import WatchlistView from "./views/Watchlist/WatchlistView.jsx";
import RegistryView from "./views/Registry/RegistryView.jsx";
import ExclusiveView from "./views/Exclusive/ExclusiveView.jsx";
import BootSequence from "./components/BootSequence.jsx";
import TopBar from "./components/TopBar.jsx";
import { AlertsProvider } from "./context/AlertsContext.jsx";
import { CamerasProvider } from "./context/CamerasContext.jsx";
import { ToastProvider } from "./components/Toast.jsx";
import { useScrollTriggerRefresh } from "./motion/useReveal.js";

/**
 * Re-keying on pathname restarts the CSS enter animation on every route
 * change without any JS timing: React swaps the subtree, the browser runs
 * the keyframes on the new element.
 *
 * There is deliberately no exit animation. An exit means the incoming view
 * cannot start rendering -- or fetching -- until the outgoing one has
 * finished leaving, and on a console where a route change is usually an
 * operator chasing something, that trade is not worth 200ms of polish.
 */
function RoutedViews() {
  const location = useLocation();

  return (
    <div className="route-enter" key={location.pathname}>
      <Routes location={location}>
        <Route path="/" element={<LiveView />} />
        <Route path="/live" element={<LiveView />} />
        <Route path="/alerts" element={<AlertsView />} />
        <Route path="/journey" element={<JourneyView />} />
        <Route path="/journey/:plate" element={<JourneyView />} />
        <Route path="/watchlist" element={<WatchlistView />} />
        <Route path="/registry/*" element={<RegistryView />} />
        <Route path="/exclusive" element={<ExclusiveView />} />
      </Routes>
    </div>
  );
}

export default function App() {
  useScrollTriggerRefresh();

  return (
    <ToastProvider>
      <CamerasProvider>
        <AlertsProvider>
          {/* Rendered as a sibling over the app, not around it: the console
              mounts and starts fetching underneath while the greeting
              plays, so the welcome costs no time at all. */}
          <BootSequence />

          <a className="sr-only" href="#main">
            Skip to main content
          </a>

          <TopBar />

          <main id="main" className="page">
            <RoutedViews />
          </main>
        </AlertsProvider>
      </CamerasProvider>
    </ToastProvider>
  );
}
