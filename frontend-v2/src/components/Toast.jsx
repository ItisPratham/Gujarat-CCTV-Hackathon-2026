import { createContext, useCallback, useContext, useRef, useState } from "react";
import { CircleAlert, CircleCheck } from "lucide-react";

// Single-toast, class-toggled pattern -- context-based so any view or
// provider (AlertsContext included) can raise one without prop drilling.
const ToastCtx = createContext(null);

const DISMISS_MS = 3200;

export function ToastProvider({ children }) {
  const [toast, setToast] = useState({ message: "", tone: "info" });
  const [show, setShow] = useState(false);
  const timerRef = useRef(null);

  /**
   * `showToast(message)` or `showToast(message, "error")`.
   *
   * The tone is a second channel on purpose: a failure and a confirmation
   * used to render identically, so the only thing distinguishing "ANPR
   * running" from "Failed: 429" was reading the sentence. Now the icon and
   * the border carry it too.
   */
  const showToast = useCallback((message, tone = "info") => {
    setToast({ message, tone });
    setShow(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setShow(false), DISMISS_MS);
  }, []);

  const Icon = toast.tone === "error" ? CircleAlert : CircleCheck;

  return (
    <ToastCtx.Provider value={showToast}>
      {children}
      <div
        className={[
          "toast",
          show ? "show" : "",
          toast.tone === "error" ? "toast-error" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        // Polite, and never focused: a toast that steals focus interrupts
        // whatever the operator was typing when it fired.
        role="status"
        aria-live="polite"
      >
        <span className="toast-icon" aria-hidden="true">
          <Icon size={16} strokeWidth={2} />
        </span>
        <span>{toast.message}</span>
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error("useToast must be used within a ToastProvider");
  return ctx;
}
