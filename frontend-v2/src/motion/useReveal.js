import { useEffect, useRef } from "react";

import { DUR, EASE, gsap, ScrollTrigger, prefersReducedMotion, useGSAP } from "./gsap.js";

/**
 * Scroll-reveal for a whole subtree.
 *
 * Attach the returned ref to a container; any descendant carrying
 * `data-reveal` fades and lifts into place as it enters the viewport.
 * Elements sharing a `data-reveal-group` value animate as one staggered
 * batch rather than firing individually, which is what keeps a table of
 * twenty rows from reading as twenty separate events.
 *
 * Contract with the CSS: `[data-reveal]` starts hidden in styles/shell.css
 * so there is no flash of finished layout before the tween is built, and
 * `.is-revealed` is the terminal state. Anything this hook cannot reach --
 * reduced motion, or a tween that never gets built -- is given
 * `.is-revealed` immediately, so content is never left invisible because
 * an animation did not run. That failure mode is the reason the class
 * exists at all.
 *
 * `deps` should include whatever makes new `data-reveal` nodes appear (the
 * row count, usually): the triggers are torn down and rebuilt against the
 * new DOM rather than left pointing at removed nodes.
 */
export function useReveal(deps = []) {
  const scope = useRef(null);

  useGSAP(
    () => {
      const root = scope.current;
      if (!root) return;

      const targets = gsap.utils.toArray("[data-reveal]", root);
      if (targets.length === 0) return;

      if (prefersReducedMotion()) {
        targets.forEach((el) => el.classList.add("is-revealed"));
        return;
      }

      // Group by data-reveal-group so a list animates as a wave; anything
      // without a group gets its own singleton batch and reveals alone.
      const batches = new Map();
      targets.forEach((el, i) => {
        const key = el.dataset.revealGroup ?? `solo-${i}`;
        if (!batches.has(key)) batches.set(key, []);
        batches.get(key).push(el);
      });

      batches.forEach((els) => {
        gsap.to(els, {
          opacity: 1,
          y: 0,
          duration: DUR.slower,
          ease: EASE.out,
          // Capped total: past ~8 items a per-item delay makes the last
          // one feel like it is lagging rather than arriving.
          stagger: Math.min(0.05, 0.4 / els.length),
          overwrite: "auto",
          onComplete: () => els.forEach((el) => el.classList.add("is-revealed")),
          scrollTrigger: {
            trigger: els[0],
            // Fires slightly before the element is fully on screen, so it
            // has finished arriving by the time it is properly in view.
            start: "top 94%",
            once: true,
          },
        });
      });

      // Watchdog. GSAP advances on requestAnimationFrame, and there are
      // real conditions where rAF does not run -- a background tab, a
      // throttled or non-compositing renderer -- in which a tween is
      // created, renders its opening frame, and then never progresses. The
      // content it was going to reveal would stay at opacity 0 indefinitely.
      //
      // The test is deliberately "did *anything* reveal", not "did this
      // element reveal": one success proves the mechanism is alive, and
      // below-the-fold rows should still wait for their own scroll. Zero
      // successes after two seconds means it is not, so everything is put
      // into its final state and the page is simply readable.
      const watchdog = setTimeout(() => {
        if (root.querySelector("[data-reveal].is-revealed")) return;
        gsap.set(targets, { opacity: 1, y: 0, overwrite: "auto" });
        targets.forEach((el) => el.classList.add("is-revealed"));
      }, 2000);

      return () => clearTimeout(watchdog);
    },
    { scope, dependencies: deps, revertOnUpdate: true },
  );

  return scope;
}

/**
 * One-shot entrance for a group that appears without scrolling -- a grid
 * that has just finished loading, a panel that opens.
 *
 * `active` is the gate: pass the condition that means "the real content is
 * now in the DOM". While it is false nothing is built, so a skeleton never
 * gets animated and then replaced.
 */
export function useEnter(selector, active, deps = []) {
  const scope = useRef(null);

  useGSAP(
    () => {
      if (!active || !scope.current) return;
      const els = gsap.utils.toArray(selector, scope.current);
      if (els.length === 0) return;

      if (prefersReducedMotion()) {
        gsap.set(els, { clearProps: "all" });
        return;
      }

      gsap.from(els, {
        opacity: 0,
        y: 12,
        scale: 0.985,
        duration: DUR.slow,
        ease: EASE.out,
        stagger: { each: Math.min(0.035, 0.5 / els.length), from: "start", grid: "auto" },
        // Transforms are cleared once the tween lands so nothing is left
        // holding a stale matrix -- which would otherwise fight the CSS
        // hover transform on the same element.
        clearProps: "transform,opacity",
        overwrite: "auto",
      });
    },
    { scope, dependencies: [active, ...deps] },
  );

  return scope;
}

/**
 * Counts a number up to its new value instead of swapping it.
 *
 * Used only where the number is the story (open alerts, cameras online):
 * the movement is what makes a change noticeable on a wall display that
 * nobody is looking directly at. Returns a ref for the text node.
 */
export function useCountUp(value, { duration = DUR.slower } = {}) {
  const ref = useRef(null);
  const previous = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof value !== "number" || !Number.isFinite(value)) return undefined;

    const from = previous.current;
    previous.current = value;

    // First paint and reduced motion both land on the value directly:
    // there is no "previous" to travel from on a first render, and
    // animating from zero would invent a change that never happened.
    if (from === null || from === value || prefersReducedMotion()) {
      el.textContent = String(value);
      return undefined;
    }

    const counter = { n: from };
    const tween = gsap.to(counter, {
      n: value,
      duration,
      ease: EASE.out,
      onUpdate: () => {
        el.textContent = String(Math.round(counter.n));
      },
    });
    return () => tween.kill();
  }, [value, duration]);

  return ref;
}

/**
 * ScrollTrigger caches element positions at build time. Web fonts land
 * after that and reflow every block they touch, so without a refresh each
 * trigger keeps firing against the pre-font layout -- reveals go off early,
 * or never. One refresh once the fonts are ready fixes all of them.
 */
export function useScrollTriggerRefresh() {
  useEffect(() => {
    if (!document.fonts?.ready) return undefined;
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (!cancelled) ScrollTrigger.refresh();
    });
    return () => {
      cancelled = true;
    };
  }, []);
}
