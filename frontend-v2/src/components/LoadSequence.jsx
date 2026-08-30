import { useRef } from "react";
import { Check, Radar } from "lucide-react";

import { DUR, EASE, gsap, prefersReducedMotion, useGSAP } from "../motion/gsap.js";

/**
 * A loader that says what it is doing.
 *
 * A spinner tells an operator that something is happening and nothing else.
 * On this console the wait has real, separable causes -- reaching the
 * registry API, resolving which cameras have a stream endpoint at all,
 * standing up the players -- and each of them fails differently. Naming
 * them turns dead time into a status report: when it stops, it stops on the
 * step that is actually stuck.
 *
 * Every step's state is passed in by the caller from real application
 * state. Nothing here is on a timer pretending to be progress, which is
 * the one thing that would make this worse than a spinner.
 *
 * @param {{id: string, label: string, state: "pending"|"active"|"done"}[]} steps
 */
export default function LoadSequence({ steps, note }) {
  const scope = useRef(null);

  useGSAP(
    () => {
      if (prefersReducedMotion()) return;
      gsap.from(".loadseq-step", {
        opacity: 0,
        x: -8,
        duration: DUR.slow,
        ease: EASE.out,
        stagger: 0.07,
        clearProps: "transform,opacity",
      });
    },
    { scope },
  );

  return (
    <div
      className="loadseq"
      ref={scope}
      // One polite announcement for the whole block rather than one per
      // step: a screen reader should hear that the console is loading, not
      // narrate a progress list item by item.
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="loadseq-radar" aria-hidden="true">
        <Radar size={26} strokeWidth={1.6} />
      </div>

      <ol className="loadseq-steps">
        {steps.map((step) => (
          <li key={step.id} className="loadseq-step" data-state={step.state}>
            <span className="loadseq-step-icon" aria-hidden="true">
              {step.state === "done" ? (
                <Check size={13} strokeWidth={2.5} />
              ) : (
                <span className="loadseq-step-dot" />
              )}
            </span>
            <span>{step.label}</span>
          </li>
        ))}
      </ol>

      {note && <p className="loadseq-note">{note}</p>}
    </div>
  );
}

/**
 * Builds the step list from the two facts a view actually knows: whether
 * the registry fetch has come back, and how many of the cameras it returned
 * carry a stream endpoint.
 *
 * Kept here so the wording of a phase lives next to the component that
 * renders it, and so every view that loads cameras describes the same work
 * in the same words.
 */
export function cameraLoadSteps({ registryDone, cameraCount, streamCount }) {
  return [
    {
      id: "registry",
      label: registryDone
        ? `Camera registry read — ${cameraCount} camera${cameraCount === 1 ? "" : "s"}`
        : "Contacting camera registry…",
      state: registryDone ? "done" : "active",
    },
    {
      id: "endpoints",
      label: registryDone
        ? `Stream endpoints resolved — ${streamCount} with live feed`
        : "Resolving stream endpoints",
      state: registryDone ? "done" : "pending",
    },
    {
      id: "wall",
      label: "Rendering camera wall",
      state: registryDone ? "active" : "pending",
    },
  ];
}
