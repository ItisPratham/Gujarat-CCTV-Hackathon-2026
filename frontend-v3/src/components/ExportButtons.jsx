import { useState } from "react";

import { api } from "../api.js";
import { useToast } from "./Toast.jsx";

// The backend builds all four from one report, so they cannot disagree with
// each other or with the API.
const EXPORT_FORMATS = ["csv", "json", "html", "pdf"];

// Fetched through api() rather than opened as a link, so a refused or
// failed export raises a toast instead of replacing the console with the
// error body, and an expired session still reaches the sign-in form.
// `path` is a backend export endpoint taking `?format=`; `fallbackName` is the
// filename stem used when the response carries no Content-Disposition.
export default function ExportButtons({ path, fallbackName, label = "Export" }) {
  const [exporting, setExporting] = useState(false);
  const showToast = useToast();

  async function download(format) {
    setExporting(true);
    try {
      const resp = await api(`${path}?format=${format}`, { raw: true });
      const url = URL.createObjectURL(await resp.blob());
      const a = document.createElement("a");
      a.href = url;
      // The backend names the csv, json and pdf files. html comes back inline
      // with no filename, so it gets the same shape here.
      // ponytail: html is saved like the others, not opened in a tab -- a tab
      // opened after the await is popup-blocked in some browsers. To read it
      // in place, open the tab before the request and point it at the blob.
      a.download =
        resp.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        `${fallbackName}-${new Date().toISOString().slice(0, 10)}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      showToast("Export failed: " + e.message);
    } finally {
      setExporting(false);
    }
  }

  return EXPORT_FORMATS.map((format) => (
    <button key={format} type="button" className="secondary" disabled={exporting} onClick={() => download(format)}>
      {label} {format.toUpperCase()}
    </button>
  ));
}
