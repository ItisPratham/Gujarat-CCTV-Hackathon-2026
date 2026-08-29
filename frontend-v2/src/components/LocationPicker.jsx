import { useEffect } from "react";
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from "react-leaflet";

// Roughly centred on Gujarat -- same default as the vanilla app's picker.
const GUJARAT_CENTER = [22.6, 71.6];

function ClickToPlace({ onChange }) {
  useMapEvents({
    click(e) {
      onChange(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

function Recenter({ latitude, longitude }) {
  const map = useMap();
  useEffect(() => {
    if (latitude != null && longitude != null) map.setView([latitude, longitude], 14);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latitude, longitude]);
  return null;
}

/**
 * Click the map or drag the pin to set (latitude, longitude); typing into
 * the paired number inputs elsewhere in the form re-centres this map via
 * the `latitude`/`longitude` props -- same bidirectional behaviour as the
 * vanilla app's createLocationPicker, rebuilt on react-leaflet idioms
 * instead of raw Leaflet calls against manually-queried <input> elements.
 */
export default function LocationPicker({ latitude, longitude, onChange }) {
  const hasPosition = latitude != null && longitude != null;

  return (
    <MapContainer
      center={hasPosition ? [latitude, longitude] : GUJARAT_CENTER}
      zoom={hasPosition ? 14 : 7}
      className="location-picker"
    >
      <TileLayer
        attribution="&copy; OpenStreetMap contributors"
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <Recenter latitude={latitude} longitude={longitude} />
      <ClickToPlace onChange={onChange} />
      {hasPosition && (
        <Marker
          position={[latitude, longitude]}
          draggable
          eventHandlers={{
            dragend: (e) => {
              const pos = e.target.getLatLng();
              onChange(pos.lat, pos.lng);
            },
          }}
        />
      )}
    </MapContainer>
  );
}
