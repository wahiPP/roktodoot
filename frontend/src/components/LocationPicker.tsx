"use client";

import "leaflet/dist/leaflet.css";
import { useEffect } from "react";
import { Circle, CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";

function ClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

/** Flies to the point whenever `focus` changes (current location found, profile loaded). */
function FlyTo({ lat, lng, focus }: { lat: number | null; lng: number | null; focus: number }) {
  const map = useMap();
  useEffect(() => {
    if (focus && lat != null && lng != null) map.flyTo([lat, lng], Math.max(map.getZoom(), 15), { duration: 1.2 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
  return null;
}

/** Tap the map to set your approximate area. */
export default function LocationPicker({
  lat,
  lng,
  onPick,
  className = "h-64",
  focus = 0,
  accuracy = null,
}: {
  className?: string;
  focus?: number;
  accuracy?: number | null;
  lat: number | null;
  lng: number | null;
  onPick: (lat: number, lng: number) => void;
}) {
  const center: [number, number] = [lat ?? 23.7805, lng ?? 90.4];
  return (
    <MapContainer center={center} zoom={12} scrollWheelZoom={false} className={`${className} w-full`}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <ClickHandler onPick={onPick} />
      <FlyTo lat={lat} lng={lng} focus={focus} />
      {lat != null && lng != null && accuracy != null && (
        <Circle center={[lat, lng]} radius={Math.min(accuracy, 2000)} pathOptions={{ color: "#B3261E", weight: 1, fillOpacity: 0.08 }} />
      )}
      {lat != null && lng != null && (
        <CircleMarker key={`${lat},${lng}`} className="donor-dot" center={[lat, lng]} radius={10} pathOptions={{ color: "#fff", weight: 2, fillColor: "#B3261E", fillOpacity: 1 }} />
      )}
    </MapContainer>
  );
}
