import { formatDms } from "@/lib/sim/geo";

/**
 * Trip card model — the text that goes on a photo journal card.
 * Shared by the canvas compositor (which draws the plate onto the frame)
 * and the journal list (which shows the caption), so a card and its
 * caption can never disagree.
 */

export type PhotoMeta = {
  route: string;
  distanceKm: number;
  topSpeedKmh: number;
  weather: string;
  clock: string;
  latitude: number;
  longitude: number;
  driver: string;
  vehicle: string;
  camera: string;
  mood: string;
};

export type CardLine = { label: string; value: string; wide?: boolean };

export function formatCaption(meta: PhotoMeta): string {
  const distance = `${meta.distanceKm.toFixed(1)} km`;
  const peak = `${Math.round(meta.topSpeedKmh)} km/h peak`;
  return `${meta.route} · ${distance} · ${peak} · ${meta.weather.toLowerCase()} at ${meta.clock}`;
}

export function formatCardTitle(meta: PhotoMeta): string {
  return meta.route || "Uncharted road";
}

/** The rows drawn onto the card plate — labels are tracked small caps. */
export function cardLines(meta: PhotoMeta): CardLine[] {
  return [
    { label: "Route", value: meta.route || "Uncharted road", wide: true },
    { label: "Distance", value: `${meta.distanceKm.toFixed(1)} km` },
    { label: "Peak", value: `${Math.round(meta.topSpeedKmh)} km/h` },
    { label: "Conditions", value: `${meta.weather} · ${meta.clock}` },
    { label: "Position", value: `${formatDms(meta.latitude, "lat")}  ${formatDms(meta.longitude, "lon")}` },
    { label: "Driver", value: `${meta.driver} · ${meta.vehicle}`, wide: true },
    { label: "Camera", value: meta.camera },
    { label: "Grade", value: meta.mood },
  ];
}

export const CARD_WIDTH = 1280;
export const CARD_HEIGHT = 860;
export const CARD_PLATE_HEIGHT = 296;

export function emptyPhotoMeta(): PhotoMeta {
  return {
    route: "",
    distanceKm: 0,
    topSpeedKmh: 0,
    weather: "Clear",
    clock: "00:00",
    latitude: 0,
    longitude: 0,
    driver: "Traveller",
    vehicle: "Vehicle",
    camera: "Chase",
    mood: "golden-hour",
  };
}
