import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";

import { API } from "../../api.js";
import Button from "../../components/Button.jsx";

export default function GapAnalysisView() {
  const [nonce, setNonce] = useState(0);

  return (
    <>
      <div className="toolbar">
        <Button icon={RefreshCw} onClick={() => setNonce((n) => n + 1)}>
          Refresh report
        </Button>
        <Button
          icon={Download}
          onClick={() => window.open(`${API}/gap-analysis/export?format=pdf`, "_blank")}
        >
          Download PDF
        </Button>
        <div className="spacer" />
        {/* The report is rendered by the backend and arrives with its own
            light styling. Framing it as an embedded document, and saying
            so, is more honest than making the console look inconsistent
            for one view or pretending the iframe is native chrome. */}
        <span className="hint">Rendered by the backend and embedded as-is.</span>
      </div>

      <iframe
        className="gap-frame"
        title="Gap analysis report"
        src={`${API}/gap-analysis/export?format=html&_=${nonce}`}
      />
    </>
  );
}
