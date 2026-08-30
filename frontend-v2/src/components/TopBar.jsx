import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  Bell,
  Database,
  Radio,
  Route,
  ShieldCheck,
  Sparkles,
  Video,
} from "lucide-react";

import { DUR, EASE, gsap, prefersReducedMotion } from "../motion/gsap.js";
import { useAlerts } from "../context/AlertsContext.jsx";
import { useCameras } from "../context/CamerasContext.jsx";
import { useCountUp } from "../motion/useReveal.js";

const NAV = [
  { to: "/live", label: "Live", icon: Video, end: false },
  { to: "/alerts", label: "Alerts", icon: Bell, end: false },
  { to: "/journey", label: "Journey", icon: Route, end: false },
  { to: "/watchlist", label: "Watchlist", icon: ShieldCheck, end: false },
  { to: "/registry", label: "Registry", icon: Database, end: false },
  { to: "/exclusive", label: "Exclusive", icon: Sparkles, end: false },
];

function navClass({ isActive }) {
  return isActive ? "nav-btn active" : "nav-btn";
}

/**
 * The active-tab indicator is one pill that physically travels between
 * items rather than a highlight that switches off here and on there.
 *
 * That is the whole reason it is animated from JS instead of being a CSS
 * class on the active link: a single element moving carries the spatial
 * relationship between where you were and where you are, which is exactly
 * the information a cross-fade throws away.
 *
 * It is decorative -- the active link is already marked by colour, weight
 * and `aria-current` from NavLink -- so nothing is lost if it never runs.
 */
function NavPill() {
  const pillRef = useRef(null);
  const location = useLocation();
  const positioned = useRef(false);

  // Layout effect, not effect: the measurement has to happen after the DOM
  // updates but before paint, or the pill is visibly one route behind.
  useLayoutEffect(() => {
    const pill = pillRef.current;
    // The container is read off the pill's own parent rather than taken as
    // a ref prop from the nav above. React attaches a host element's ref
    // while visiting that element's fiber, but it runs a child component's
    // layout effect first -- so a ref to the parent <nav> is still null the
    // first time this runs, and the pill silently never got placed on load.
    // An element's own parentElement is always there by the time its effect
    // fires.
    const container = pill?.parentElement;
    if (!container || !pill) return undefined;

    const place = (animate) => {
      const active = container.querySelector(".nav-btn.active");
      if (!active) {
        gsap.to(pill, { opacity: 0, duration: DUR.fast });
        return;
      }
      const target = {
        x: active.offsetLeft,
        width: active.offsetWidth,
        opacity: 1,
      };
      // The first placement must not animate: sliding in from x=0 on load
      // would imply a navigation that never happened.
      if (animate && positioned.current && !prefersReducedMotion()) {
        gsap.to(pill, { ...target, duration: DUR.slow, ease: EASE.out });
      } else {
        gsap.set(pill, target);
      }
      positioned.current = true;
    };

    place(true);

    // Label widths change when the web font swaps in and when the nav
    // collapses to icons at narrow widths; both move the target out from
    // under the pill, so both re-measure.
    const observer = new ResizeObserver(() => place(false));
    observer.observe(container);
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) place(false);
    });

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [location.pathname]);

  return <span className="nav-pill" ref={pillRef} aria-hidden="true" />;
}

function Clock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    // Aligned to the next whole second so the display never sits visibly
    // behind the wall clock by a fraction it accumulated at mount.
    let timer;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, 1000 - (Date.now() % 1000));
    };
    timer = setTimeout(tick, 1000 - (Date.now() % 1000));
    return () => clearTimeout(timer);
  }, []);

  return (
    <time className="topbar-clock" dateTime={now.toISOString()}>
      {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
    </time>
  );
}

function AlertsBadge() {
  const { openAlerts } = useAlerts();
  if (openAlerts.length === 0) return null;
  return (
    <span className="nav-count-badge" aria-label={`${openAlerts.length} open alerts`}>
      {openAlerts.length}
    </span>
  );
}

export default function TopBar() {
  const { cameras } = useCameras();
  const { openAlerts } = useAlerts();

  const liveCount = cameras.filter((c) => c.is_live === true).length;
  const liveRef = useCountUp(liveCount);

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <ShieldCheck size={17} strokeWidth={2.2} />
        </span>
        <span className="brand-text">
          <span className="brand-name">Sentinel</span>
          <span className="brand-sub">Operator Console</span>
        </span>
      </div>

      <nav className="nav" aria-label="Primary">
        <NavPill />
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={navClass} title={label}>
            <Icon size={15} strokeWidth={2} aria-hidden="true" />
            <span className="nav-btn-label">{label}</span>
            {to === "/alerts" && <AlertsBadge />}
          </NavLink>
        ))}
      </nav>

      <div className="topbar-status">
        <span
          className="status-chip"
          title={`${liveCount} of ${cameras.length} registered cameras report as live`}
        >
          <Radio size={12} strokeWidth={2.2} aria-hidden="true" />
          {/* The value is written by GSAP so it can count between states;
              the surrounding text stays static markup. */}
          <strong ref={liveRef}>{liveCount}</strong>
          <span>/ {cameras.length} live</span>
        </span>

        {openAlerts.length > 0 && (
          <span className="status-chip status-chip-alert" title="Open alerts awaiting action">
            <Bell size={12} strokeWidth={2.2} aria-hidden="true" />
            <strong>{openAlerts.length}</strong>
            <span>open</span>
          </span>
        )}

        <Clock />
      </div>
    </header>
  );
}
