import { haversineKm } from "@/lib/sim/geo";
import {
  clampTuning,
  DEFAULT_TUNING,
  PLACES,
  TUNING_PRESETS,
  VEHICLES,
  type AvatarSpec,
  type AtmospherePreset,
  type Place,
  type TuningSetup,
  type VehicleArchetype,
  type WearState,
} from "@/lib/types";
import { clampWear, wearEffects } from "@/lib/wear";

/**
 * Driver profiles — named slots that remember who you are, what you drive,
 * how it is set up and where you left off. Pure model: validation, derived
 * summary and place lookup all run identically on the server and the client.
 */

export type DriverProfile = {
  id: string;
  name: string;
  handle: string;
  avatar: AvatarSpec;
  vehicle: VehicleArchetype;
  paint: string;
  mood: AtmospherePreset;
  tuning: TuningSetup;
  wear: WearState;
  homeLatitude: number;
  homeLongitude: number;
  updatedAt: string;
};

export type ProfileSummary = {
  vehicle: string;
  klass: string;
  condition: number;
  home: string;
  tuningLabel: string;
};

const clampLatLon = (latitude: number, longitude: number) => ({
  latitude: Math.max(-85, Math.min(85, Number(latitude) || 0)),
  longitude: (((Number(longitude) || 0) + 540) % 360) - 180,
});

/** Nearest known place to a coordinate — used for the profile's home base. */
export function nearestPlace(latitude: number, longitude: number): Place {
  let best = PLACES[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const place of PLACES) {
    const distance = haversineKm(
      { latitude, longitude },
      { latitude: place.latitude, longitude: place.longitude },
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      best = place;
    }
  }
  return best;
}

/** Which setup a tuning most closely matches, or "custom". */
export function describeTuning(tuning: TuningSetup | null | undefined): string {
  const value = clampTuning(tuning);
  for (const [name, preset] of Object.entries(TUNING_PRESETS)) {
    const keys = Object.keys(preset) as (keyof TuningSetup)[];
    const matches = keys.every((key) => Math.abs(preset[key] - value[key]) < 0.03);
    if (matches) return name;
  }
  return "custom";
}

export function profileSummary(profile: DriverProfile): ProfileSummary {
  const spec = VEHICLES[profile.vehicle] ?? VEHICLES.hatchback;
  const wear = wearEffects(clampWear(profile.wear));
  return {
    vehicle: `${spec.marque} ${spec.model}`,
    klass: spec.klass,
    condition: Math.round(wear.health * 100),
    home: nearestPlace(profile.homeLatitude, profile.homeLongitude).name,
    tuningLabel: describeTuning(profile.tuning),
  };
}

/** Clamp every field into its legal range — nothing hostile reaches storage. */
export type ProfileInput = {
  name?: string;
  handle?: string;
  avatar?: AvatarSpec;
  /** stored as text — validated into the archetype union below */
  vehicle?: string;
  paint?: string;
  mood?: string;
  tuning?: TuningSetup | null;
  wear?: WearState | null;
  homeLatitude?: number;
  homeLongitude?: number;
};

export function validateProfile(input: ProfileInput): {
  name: string;
  handle: string;
  avatar: AvatarSpec;
  vehicle: VehicleArchetype;
  paint: string;
  mood: AtmospherePreset;
  tuning: TuningSetup;
  wear: WearState;
  homeLatitude: number;
  homeLongitude: number;
} {
  const vehicle = (["hatchback", "gt", "offroad"] as VehicleArchetype[]).includes(
    input.vehicle as VehicleArchetype,
  )
    ? (input.vehicle as VehicleArchetype)
    : "hatchback";
  const home = clampLatLon(input.homeLatitude ?? 0, input.homeLongitude ?? 0);
  return {
    name: (input.name ?? "").trim().slice(0, 42) || "Untitled driver",
    handle: (input.handle ?? "").trim().slice(0, 42) || "Traveller",
    avatar: {
      name: (input.avatar?.name ?? input.handle ?? "Traveller").slice(0, 42),
      age: Math.max(16, Math.min(99, Number(input.avatar?.age ?? 30) || 30)),
      pronouns: (input.avatar?.pronouns ?? "they/them").slice(0, 16),
      skin: (input.avatar?.skin ?? "#E8B891").slice(0, 12),
      eyes: (input.avatar?.eyes ?? "#4A3728").slice(0, 12),
      hair: (input.avatar?.hair ?? "crop").slice(0, 20),
      facialHair: (input.avatar?.facialHair ?? "none").slice(0, 20),
      glasses: Boolean(input.avatar?.glasses),
      hat: (input.avatar?.hat ?? "none").slice(0, 20),
      outfit: (input.avatar?.outfit ?? "wool-crew").slice(0, 28),
    },
    vehicle,
    paint: (input.paint ?? "amber").slice(0, 20),
    mood: (["golden-hour", "daylight", "dusk", "night", "mist"].includes(input.mood ?? "")
      ? input.mood
      : "golden-hour") as AtmospherePreset,
    tuning: clampTuning(input.tuning ?? DEFAULT_TUNING),
    wear: clampWear(input.wear),
    homeLatitude: home.latitude,
    homeLongitude: home.longitude,
  };
}
