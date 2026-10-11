// Times on this page are the system clock: a sighting is stamped with the
// moment it appears on screen, in the viewer's own time zone.

const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const DATE = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });

export function clockText(ms) {
  return ms === null || ms === undefined ? "" : TIME.format(ms);
}

export function dateText(ms) {
  return DATE.format(ms);
}

/** "8 s ago", "1 min 20 s ago" -- for how stale the last sighting is. */
export function agoText(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s ago`;
  return `${Math.floor(s / 60)} min ${s % 60} s ago`;
}
