import { useCallback, useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";

import { DUR, EASE, gsap, prefersReducedMotion, useGSAP } from "../motion/gsap.js";

const SEEN_KEY = "sentinel.boot.seen";
const GREETING = ["Hello,", "Patriot"];

// Wall-clock ceiling on the whole greeting, a little longer than the
// timeline below actually needs.
//
// This is a failsafe, not the schedule: normally the timeline's onComplete
// dismisses the curtain first and this never fires. It exists because GSAP
// advances on requestAnimationFrame, and rAF is throttled to zero in a
// background tab -- so a console opened in a tab the operator has not
// switched to yet would have its greeting frozen mid-timeline, with a
// full-screen overlay sitting on top of a working app. setTimeout keeps
// running when rAF does not, so the curtain always lifts.
const MAX_BOOT_MS = 4500;

/**
 * The opening.
 *
 * Three constraints shaped it. It runs *over* a mounted, already-fetching
 * app rather than in front of one, so the greeting and the first camera
 * fetch spend the same seconds -- the console is not slower for having a
 * welcome. It runs once per browser session, not per route change, because
 * a greeting that repeats stops being a greeting and becomes a toll. And
 * it is dismissible by any key, click or Escape, with the hint visible from
 * the first frame: an operator on a live incident must never have to wait
 * out a flourish.
 *
 * Under reduced motion it does not play at all -- there is no meaningful
 * "static version" of an entrance, so the correct final state is the app.
 */
export default function BootSequence({ onDone }) {
  const [show, setShow] = useState(() => {
    if (typeof window === "undefined") return false;
    if (prefersReducedMotion()) return false;
    try {
      return sessionStorage.getItem(SEEN_KEY) !== "1";
    } catch {
      // Storage can be unavailable (private mode, blocked cookies). A
      // greeting is not worth failing over -- skip it and open the app.
      return false;
    }
  });

  const scope = useRef(null);
  const finished = useRef(false);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Non-fatal: worst case the greeting plays again next tab.
    }
    setShow(false);
    onDone?.();
  }, [onDone]);

  // Marking it seen even when it never rendered keeps the two paths
  // consistent: reduced-motion users are not greeted on a later reload
  // just because this session never wrote the key.
  useEffect(() => {
    if (show) return;
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      /* see above */
    }
    onDone?.();
  }, [show, onDone]);

  useGSAP(
    () => {
      if (!show || !scope.current) return;

      const tl = gsap.timeline({ onComplete: finish });

      tl.from(".boot-mark", {
        scale: 0.5,
        opacity: 0,
        duration: DUR.slower,
        ease: EASE.spring,
      })
        .from(".boot-eyebrow", { y: 10, opacity: 0, duration: DUR.slow, ease: EASE.out }, "-=0.2")
        // Word-by-word rather than character-by-character: the greeting
        // stays a real text node the whole time, so it is selectable and
        // a screen reader gets one sentence instead of nine letters.
        .from(
          ".boot-word",
          { y: 26, opacity: 0, duration: 0.55, ease: EASE.expo, stagger: 0.08 },
          "-=0.15",
        )
        .from(".boot-rule", { scaleX: 0, opacity: 0, duration: DUR.slower, ease: EASE.out }, "-=0.3")
        .from(".boot-sub", { y: 10, opacity: 0, duration: DUR.slow, ease: EASE.out }, "-=0.25")
        .from(".boot-meta", { opacity: 0, duration: DUR.slow, ease: EASE.out }, "-=0.15")
        .from(".boot-skip", { opacity: 0, duration: DUR.base }, "-=0.3")
        // The hold is the point of the whole sequence; everything before
        // it is arrival and everything after is departure.
        .to({}, { duration: 0.75 })
        .to(".boot-inner", { y: -14, opacity: 0, duration: DUR.slow, ease: EASE.in })
        // The curtain itself is the scope root, and a scoped selector only
        // ever matches descendants -- ".boot" would silently never resolve.
        // Tweening the node directly is what actually fades the overlay out
        // instead of cutting it.
        .to(scope.current, { opacity: 0, duration: DUR.slow, ease: EASE.in }, "-=0.2");

      return () => tl.kill();
    },
    { scope, dependencies: [show, finish] },
  );

  // Any key dismisses. Bound to the window rather than the overlay so it
  // works before the overlay has taken focus. The timer alongside it is the
  // failsafe described at MAX_BOOT_MS.
  useEffect(() => {
    if (!show) return undefined;
    const onKey = () => finish();
    window.addEventListener("keydown", onKey);
    const failsafe = setTimeout(finish, MAX_BOOT_MS);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(failsafe);
    };
  }, [show, finish]);

  if (!show) return null;

  return (
    <div
      ref={scope}
      className="boot"
      onClick={finish}
      role="presentation"
      // The app underneath is the real content and is already announced;
      // this is a decorative curtain over it, so it is not read out and
      // not focus-trapped.
      aria-hidden="true"
    >
      <div className="boot-inner">
        <div className="boot-mark">
          <ShieldCheck size={32} strokeWidth={1.75} />
        </div>
        <p className="boot-eyebrow">Sentinel Operator Console</p>
        <h1 className="boot-greeting">
          {GREETING.map((word) => (
            <span className="boot-word" key={word}>
              {word}&nbsp;
            </span>
          ))}
        </h1>
        <div className="boot-rule" />
        <p className="boot-sub">
          Proud to have you on watch. Bringing the camera network online.
        </p>
        <div className="boot-meta">
          <span>Gujarat</span>
          <span>&middot;</span>
          <span>
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              day: "numeric",
              month: "long",
            })}
          </span>
        </div>
      </div>
      <p className="boot-skip">Press any key to continue</p>
    </div>
  );
}
