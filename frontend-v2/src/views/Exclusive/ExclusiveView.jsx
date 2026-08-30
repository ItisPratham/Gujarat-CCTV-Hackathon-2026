import { useRef } from "react";
import { Sparkles } from "lucide-react";

import PageHead from "../../components/PageHead.jsx";
import { DUR, EASE, gsap, prefersReducedMotion, useGSAP } from "../../motion/gsap.js";

/**
 * Reserved surface. The route, the nav slot and the frame exist; the
 * feature does not yet.
 *
 * It is a designed placeholder rather than an empty route because those
 * read very differently to anyone using the console: a nav item that opens
 * a blank page looks like a build that broke, while one that states its own
 * status looks like a roadmap. Nothing here fakes functionality -- there
 * are no dummy charts or disabled controls implying features that have not
 * been designed.
 */
export default function ExclusiveView() {
  const scope = useRef(null);

  useGSAP(
    () => {
      if (prefersReducedMotion()) return;
      gsap
        .timeline()
        .from(".exclusive-mark", { scale: 0.7, opacity: 0, duration: DUR.slower, ease: EASE.spring })
        .from(
          ".exclusive-inner > :not(.exclusive-mark)",
          { y: 14, opacity: 0, duration: DUR.slow, ease: EASE.out, stagger: 0.08 },
          "-=0.25",
        );
    },
    { scope },
  );

  return (
    <>
      <PageHead
        title="Exclusive"
        subtitle="A reserved area of the console. Nothing is wired up here yet."
      />

      <section className="exclusive" ref={scope}>
        <div className="exclusive-inner">
          <div className="exclusive-mark" aria-hidden="true">
            <Sparkles size={26} strokeWidth={1.7} />
          </div>
          <h2>Reserved for what comes next</h2>
          <p>
            This surface is claimed and routed, but intentionally empty. It will be filled in
            a later pass — until then it holds its place in the navigation so the shape of the
            console does not change when the feature lands.
          </p>
          <div className="exclusive-tags">
            <span className="badge badge-muted">route ready</span>
            <span className="badge badge-muted">no data source</span>
            <span className="badge badge-warn">not implemented</span>
          </div>
        </div>
      </section>
    </>
  );
}
