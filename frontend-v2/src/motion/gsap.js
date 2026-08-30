import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";

// Registered exactly once, at module scope. Registering inside a component
// re-runs on every mount and GSAP warns about it; doing it here also means
// any module that imports from here is guaranteed the plugins are live.
gsap.registerPlugin(ScrollTrigger, useGSAP);

// Marks the document as "the motion layer loaded and is able to run".
//
// This is what stops scroll-reveal from being able to hide content
// permanently. `[data-reveal]` elements start invisible so they have
// somewhere to animate from, but that initial state is scoped to this
// attribute in styles/shell.css -- so if this module ever fails to load,
// throws, or is stripped by a bundling mistake, the attribute is never set,
// the rule never applies, and every revealable element simply renders
// normally. Content is never invisible because an animation did not run.
//
// Set at module scope rather than in a component so it lands before first
// paint, which is what keeps it from flashing finished content first.
if (typeof document !== "undefined") {
  document.documentElement.dataset.motion = "ready";
}

/**
 * Motion tokens, mirroring the CSS custom properties in styles/tokens.css.
 *
 * They are duplicated rather than read back from the cascade on purpose:
 * getComputedStyle on :root for every tween is a layout read on the hot
 * path, and GSAP needs numbers (seconds) where CSS holds strings (ms).
 * The pairing is the contract -- if a duration changes it changes in both
 * places, so a CSS transition and a JS tween never drift out of rhythm.
 */
export const DUR = {
  instant: 0.12,
  fast: 0.18,
  base: 0.24,
  slow: 0.32,
  slower: 0.48,
};

export const EASE = {
  out: "power3.out",
  in: "power3.in",
  inOut: "power2.inOut",
  spring: "back.out(1.5)",
  expo: "expo.out",
};

/**
 * True when the operating system asks for reduced motion.
 *
 * CSS handles this for transitions and keyframes on its own, but a GSAP
 * tween is driven from JS and is invisible to a media query -- every
 * animation in this app therefore has to ask. The rule everywhere is the
 * same: skip the motion and apply the *final* state immediately. Never a
 * faster version of the same movement.
 */
export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export { gsap, ScrollTrigger, useGSAP };
