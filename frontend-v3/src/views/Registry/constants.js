export const OWNERSHIPS = ["government", "private"];
export const CAMERA_TYPES = ["fixed", "ptz", "analog", "ip"];

// The registry list and map share these dropdown filters; "" means any.
export function matchesCameraFilters(c, { dept, cameraType, anpr, live }) {
  if (dept && c.department !== dept) return false;
  if (cameraType && c.camera_type !== cameraType) return false;
  if (anpr === "true" && c.anpr_viable !== true) return false;
  if (anpr === "false" && c.anpr_viable !== false) return false;
  if (anpr === "null" && c.anpr_viable !== null) return false;
  if (live === "true" && c.is_live !== true) return false;
  if (live === "false" && c.is_live !== false) return false;
  if (live === "null" && c.is_live != null) return false;
  return true;
}
