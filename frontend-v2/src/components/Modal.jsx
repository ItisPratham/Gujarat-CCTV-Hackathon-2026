// Generic modal shell, ported from the vanilla app's .modal-backdrop/.modal
// pattern (style.css already has both). Closes on backdrop click, per the
// vanilla behaviour.
export default function Modal({ open, onClose, children, wide = false }) {
  if (!open) return null;
  return (
    <div
      className="modal-backdrop active"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" style={wide ? { width: 720 } : undefined}>
        {children}
      </div>
    </div>
  );
}
