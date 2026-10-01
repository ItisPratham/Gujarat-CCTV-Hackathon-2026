import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

// Native <dialog> instead of a div/.modal-backdrop pair (DESIGN.md §8): a
// focus trap, Esc-to-close, a real backdrop, and an inert rest-of-page all
// come from showModal(). Portaled to <body> so the dialog's DOM position --
// and with it which descendant selectors can reach it -- is the same no
// matter which view opens it.
export default function Modal({ open, onClose, children, wide = false }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="modal"
      style={wide ? { width: 720 } : undefined}
      // "close" fires for every close path -- Esc, the backdrop click below,
      // or a caller-driven close -- so this is the one place React state syncs.
      onClose={onClose}
      onClick={(e) => {
        // A click on ::backdrop bubbles with the dialog itself as target;
        // a click on any real child stops there. Same "click outside
        // closes" behaviour as the old backdrop div, no extra element.
        if (e.target === dialogRef.current) dialogRef.current.close();
      }}
    >
      {open && children}
    </dialog>,
    document.body,
  );
}
