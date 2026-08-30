import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/**
 * Generic modal shell.
 *
 * Beyond the visual pass this fixes three things the ported version never
 * had, all of which are the difference between a dialog and a div that
 * looks like one: Escape closes it, focus moves into it on open and returns
 * to whatever opened it on close, and the page behind it stops scrolling.
 * Without the last one a wheel gesture over the backdrop scrolls the view
 * underneath, which makes the dialog feel like a sticker rather than a
 * layer.
 *
 * It renders through a portal to <body>, and that is load-bearing rather
 * than stylistic. `position: fixed` resolves against the nearest ancestor
 * that has a transform, filter or active transform animation -- not against
 * the viewport -- and the route wrapper this modal would otherwise live
 * inside has exactly that (see .route-enter). Rendered in place, the
 * backdrop sized itself to the route container instead of the screen: the
 * scrim did not cover the page and the dialog centred against the wrong
 * box. A portal puts it above every such ancestor, permanently.
 */
export default function Modal({ open, onClose, children, wide = false, labelledBy }) {
  const panelRef = useRef(null);
  const returnFocusTo = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    returnFocusTo.current = document.activeElement;

    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Prefer the first data entry field, then any focusable control, then
    // the panel itself -- focus must never stay behind on the page
    // underneath. `preventScroll` matters: focusing a field lower down
    // would otherwise scroll the dialog's own overflow container to reach
    // it, opening the modal already scrolled past its title.
    const panel = panelRef.current;
    const focusTarget =
      panel?.querySelector("input:not([type=hidden]):not(:disabled), select, textarea") ??
      panel?.querySelector("button, [href]") ??
      panel;
    focusTarget?.focus?.({ preventScroll: true });

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      returnFocusTo.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={wide ? "modal modal-wide" : "modal"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Standard modal heading: title, optional supporting line, and a close
 * control that is always in the same corner.
 */
export function ModalHead({ id, title, hint, onClose }) {
  return (
    <div className="modal-head">
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id={id}>{title}</h2>
        {hint && <p className="hint">{hint}</p>}
      </div>
      <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
        <X size={16} strokeWidth={2} />
      </button>
    </div>
  );
}
