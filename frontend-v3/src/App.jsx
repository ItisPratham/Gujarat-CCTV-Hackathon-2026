import { Suspense, lazy } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";

import AlertsNavBadge from "./context/AlertsNavBadge.jsx";
import { AlertsProvider } from "./context/AlertsContext.jsx";
import { AuthProvider, isDepartmentAdmin, isSuperAdmin, useAuth } from "./context/AuthContext.jsx";
import { CamerasProvider } from "./context/CamerasContext.jsx";
import { DepartmentsProvider } from "./context/DepartmentsContext.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import LoadingScreen from "./components/LoadingScreen.jsx";
import LogsPanel from "./components/LogsPanel.jsx";
import SentinelMark from "./components/SentinelMark.jsx";
import StatusStrip from "./components/StatusStrip.jsx";
import { ToastProvider, useToast } from "./components/Toast.jsx";
import { useDemoModeShortcut } from "./hooks/useDemoModeShortcut.js";
import { useFormValidationTheme } from "./hooks/useFormValidationTheme.js";
import AuthView from "./views/Auth/AuthView.jsx";

// Route-level code splitting: Leaflet, hls.js and GSAP only download with
// the view that uses them, so the login page is not paying for the map.
const AdminView = lazy(() => import("./views/Admin/AdminView.jsx"));
const AlertsView = lazy(() => import("./views/Alerts/AlertsView.jsx"));
const InvestigateView = lazy(() => import("./views/Investigate/InvestigateView.jsx"));
const JourneyView = lazy(() => import("./views/Journey/JourneyView.jsx"));
const LiveView = lazy(() => import("./views/Live/LiveView.jsx"));
const RegistryView = lazy(() => import("./views/Registry/RegistryView.jsx"));
const WatchlistView = lazy(() => import("./views/Watchlist/WatchlistView.jsx"));
// Cooperative-ANPR demo pages: one source, shared with client/ (see client/README.md).
const WowView = lazy(() => import("../../client/src/views/Wow/WowView.jsx"));
const WowDrawView = lazy(() => import("../../client/src/views/Wow/DrawView.jsx"));

function AuthenticatedApp() {
  const { user, loading, logout } = useAuth();
  const location = useLocation();
  // Registered here rather than per-form: it listens in the capture phase at
  // the document, so it covers the sign-in form and every modal at once.
  const showToast = useToast();
  useFormValidationTheme(showToast);
  useDemoModeShortcut(user, showToast);

  if (loading) return <LoadingScreen />;
  if (!user) return <AuthView />;

  const canAdminister = isSuperAdmin(user) || isDepartmentAdmin(user);

  return (
    <DepartmentsProvider>
      <CamerasProvider>
        <AlertsProvider>
          <div className="app-shell">
            <header className="app-rail">
              <h1 className="wordmark">
                <SentinelMark size={26} />
                <span>
                  Sentinel
                  <span className="sub">Operator Console</span>
                </span>
              </h1>
              <nav>
                <NavLink to="/live" className="nav-btn">Live</NavLink>
                <NavLink to="/alerts" className="nav-btn">
                  Alerts <AlertsNavBadge />
                </NavLink>
                <NavLink to="/journey" className="nav-btn">Journey</NavLink>
                <NavLink to="/investigate" className="nav-btn">Investigate</NavLink>
                <NavLink to="/watchlist" className="nav-btn">Watchlist</NavLink>
                <NavLink to="/registry" className="nav-btn">Registry</NavLink>
                {canAdminister && <NavLink to="/admin" className="nav-btn">Access admin</NavLink>}
              </nav>
              <div className="session-summary">
                <span>
                  <strong>{user.full_name}</strong>
                  <small>{user.role.replaceAll("_", " ")}{user.home_department ? ` · ${user.home_department}` : ""}</small>
                </span>
                <button className="secondary" onClick={logout}>Sign out</button>
              </div>
            </header>

            <main>
              <ErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={<LoadingScreen />}>
              <Routes>
                <Route path="/" element={<Navigate to="/live" replace />} />
                <Route path="/live" element={<LiveView />} />
                <Route path="/live/:cameraId" element={<LiveView />} />
                <Route path="/alerts/*" element={<AlertsView />} />
                <Route path="/journey" element={<JourneyView />} />
                <Route path="/journey/:plate" element={<JourneyView />} />
                <Route path="/investigate/*" element={<InvestigateView />} />
                <Route path="/watchlist" element={<WatchlistView />} />
                <Route path="/registry/*" element={<RegistryView />} />
                <Route path="/admin" element={canAdminister ? <AdminView /> : <Navigate to="/live" replace />} />
                <Route path="*" element={<Navigate to="/live" replace />} />
              </Routes>
              </Suspense>
              </ErrorBoundary>
            </main>

            <StatusStrip />
            {/* The panel carries its own toggle, so this hides both. The API
                answers 403 on the log streams to anyone else. */}
            {isSuperAdmin(user) && <LogsPanel />}
          </div>
        </AlertsProvider>
      </CamerasProvider>
    </DepartmentsProvider>
  );
}

export default function App() {
  const { pathname } = useLocation();
  // Not in the navigation, and they call no API: render outside the auth shell,
  // ahead of the /live/:cameraId route that would read "wow" as a camera id.
  if (pathname === "/live/wow" || pathname === "/live/wow/draw") {
    return (
      <Suspense fallback={<LoadingScreen />}>{pathname === "/live/wow" ? <WowView /> : <WowDrawView />}</Suspense>
    );
  }
  return (
    <ToastProvider>
      <AuthProvider>
        <AuthenticatedApp />
      </AuthProvider>
    </ToastProvider>
  );
}
