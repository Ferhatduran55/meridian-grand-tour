"use client";

import { useState } from "react";
import { MeridianMark, VehicleSilhouette } from "@/components/icons";
import type { AvatarConfig, VehicleArchetypeId } from "@/contracts";
import {
  ATMOSPHERES,
  PAINTS,
  PLACES,
  type AtmospherePreset,
  type Place,
} from "@/lib/types";
import { formatDms } from "@/lib/sim/geo";
import { usePlaceSearch } from "@/lib/usePlaceSearch";

interface StudioVehicleCard {
  id: VehicleArchetypeId;
  marque: string;
  model: string;
  klass: string;
  silhouette: "hatch" | "suv" | "gt";
  powerKw: number;
  zeroToHundred: number;
  drive: "FWD" | "AWD" | "RWD";
  topSpeedKmh: number;
  blurb: string;
}

const STUDIO_VEHICLES: StudioVehicleCard[] = [
  {
    id: "sedan",
    marque: "Kadre",
    model: "1.4 Touring",
    klass: "Urban Sedan",
    silhouette: "hatch",
    powerKw: 110,
    zeroToHundred: 8.6,
    drive: "FWD",
    topSpeedKmh: 205,
    blurb: "Balanced everyday grand tourer with crisp steering feel and panoramic cabin glass.",
  },
  {
    id: "suv",
    marque: "Meridian",
    model: "Atlas Crossover",
    klass: "Touring SUV",
    silhouette: "suv",
    powerKw: 185,
    zeroToHundred: 7.4,
    drive: "AWD",
    topSpeedKmh: 218,
    blurb: "Elevated driving posture, long-travel suspension, and generous cabin sightlines.",
  },
  {
    id: "sports",
    marque: "Veloce",
    model: "GT-6 Berlinetta",
    klass: "Grand Tourer",
    silhouette: "gt",
    powerKw: 312,
    zeroToHundred: 4.1,
    drive: "RWD",
    topSpeedKmh: 288,
    blurb: "Low-slung twin-turbo coupe built for coastal sweepers and alpine switchbacks.",
  },
  {
    id: "offroad",
    marque: "Terrano",
    model: "X8 Expedition",
    klass: "4x4 Overland",
    silhouette: "suv",
    powerKw: 224,
    zeroToHundred: 8.2,
    drive: "AWD",
    topSpeedKmh: 185,
    blurb: "High-clearance chassis with knobby terrain tires, roof rack, and rear-mounted spare.",
  },
];

const QUICK_PLACES: Place[] = [
  PLACES[0], // Kyoto
  PLACES[1], // Reykjavik
  PLACES[2], // Queenstown
  PLACES[3], // Moab
  PLACES[4], // Interlaken
  PLACES[5], // Cape Town
  PLACES[7], // Big Sur — Cabrillo Highway 1
  {
    name: "Istanbul Bosphorus",
    region: "Turkey",
    latitude: 41.0451,
    longitude: 29.0341,
    road: "15 July Martyrs Bridge",
    elevation: 64,
  },
];

const HAIRSTYLES: AvatarConfig["hairstyle"][] = [
  "short",
  "long",
  "buzz",
  "curly",
  "ponytail",
  "none",
];
const FACIAL_HAIRS: AvatarConfig["facialHair"][] = [
  "none",
  "stubble",
  "beard",
  "mustache",
];
const HATS: AvatarConfig["hat"][] = ["none", "cap", "beanie", "bucket"];
const GLASSES: AvatarConfig["glasses"][] = ["none", "round", "aviator", "sport"];
const OUTFITS: { id: AvatarConfig["outfit"]; label: string; color: string }[] = [
  { id: "jacket", label: "Canvas Parka", color: "#6E6A50" },
  { id: "casual", label: "Wool Crew", color: "#3B4440" },
  { id: "racing", label: "Rally Gilet", color: "#2FA97F" },
  { id: "formal", label: "Tech Anorak", color: "#26303A" },
];

export interface StudioProps {
  driverHandle: string;
  driverAge: number;
  driverPronouns: string;
  avatar: AvatarConfig;
  archetype: VehicleArchetypeId;
  paintHex: string;
  atmosphere: AtmospherePreset;
  selectedPlace: Place;
  onDriverMetaChange: (patch: { handle?: string; age?: number; pronouns?: string }) => void;
  onAvatarChange: (avatar: AvatarConfig) => void;
  onVehicleChange: (archetype: VehicleArchetypeId) => void;
  onPaintChange: (hex: string) => void;
  onAtmosphereChange: (preset: AtmospherePreset) => void;
  onSelectPlace: (place: Place) => void;
  onStart: (place: Place) => void;
}

export default function Studio({
  driverHandle,
  driverAge,
  driverPronouns,
  avatar,
  archetype,
  paintHex,
  atmosphere,
  selectedPlace,
  onDriverMetaChange,
  onAvatarChange,
  onVehicleChange,
  onPaintChange,
  onAtmosphereChange,
  onSelectPlace,
  onStart,
}: StudioProps) {
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [section, setSection] = useState<"driver" | "vehicle" | "world">("driver");

  const search = usePlaceSearch(searchTerm);
  const spec = STUDIO_VEHICLES.find((v) => v.id === archetype) ?? STUDIO_VEHICLES[0];
  const worldList = searchTerm.length >= 2 ? search.places : QUICK_PLACES;

  return (
    <div className="absolute inset-0 z-40 flex">
      <div className="relative flex h-full w-full max-w-[840px] flex-col justify-between overflow-y-auto border-r border-[var(--rule)] bg-[linear-gradient(100deg,rgba(14,18,17,0.97)_62%,rgba(14,18,17,0.86))] px-8 py-8 backdrop-blur-[6px] scroll-thin sm:px-12">
        <header className="animate-rise">
          <div className="flex items-center gap-4">
            <MeridianMark size={44} className="text-[var(--amber)]" />
            <div>
              <p className="label">Studio 01 · Vehicle &amp; avatar</p>
              <h1 className="font-display text-[clamp(2.2rem,5.2vw,3.5rem)] leading-[0.92] font-extrabold tracking-[-0.02em]">
                MERIDIAN
                <span className="block text-[var(--amber)]">{"// GRAND TOUR"}</span>
              </h1>
            </div>
          </div>
          <p className="mt-5 max-w-[48ch] text-[0.95rem] leading-relaxed text-[color-mix(in_srgb,var(--paper)_72%,transparent)]">
            A worldwide roadtrip and social companion simulation powered by OpenFreeMap, Overpass OSM, and Rapier3D.
            Configure your driver, car, and atmosphere, then spawn anywhere on Earth.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            {(["driver", "vehicle", "world"] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setSection(key)}
                className={`btn ${section === key ? "btn-primary" : ""}`}
              >
                {key === "driver" ? "01 · Driver" : key === "vehicle" ? "02 · Vehicle" : "03 · World"}
              </button>
            ))}
          </div>
        </header>

        <div className="my-7 flex-1">
          {section === "driver" && (
            <div className="animate-rise space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1.6fr_0.6fr_1fr]">
                <label className="block">
                  <span className="label">Driver handle</span>
                  <input
                    className="field mt-2"
                    value={driverHandle}
                    onChange={(e) => onDriverMetaChange({ handle: e.target.value })}
                  />
                </label>
                <label className="block">
                  <span className="label">Age</span>
                  <input
                    className="field mt-2"
                    type="number"
                    min={16}
                    max={99}
                    value={driverAge}
                    onChange={(e) => onDriverMetaChange({ age: Number(e.target.value) })}
                  />
                </label>
                <label className="block">
                  <span className="label">Pronouns</span>
                  <select
                    className="field mt-2"
                    value={driverPronouns}
                    onChange={(e) => onDriverMetaChange({ pronouns: e.target.value })}
                  >
                    <option>they/them</option>
                    <option>she/her</option>
                    <option>he/him</option>
                    <option>ze/zir</option>
                  </select>
                </label>
              </div>

              <div>
                <p className="label">Skin tone</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {["#F3D3B8", "#E8B891", "#C98F63", "#A9714B", "#8D5A3B", "#603B28"].map((tone) => (
                    <button
                      key={tone}
                      type="button"
                      onClick={() => onAvatarChange({ ...avatar, skinTone: tone })}
                      className="h-9 w-9 border transition-transform hover:scale-105"
                      style={{
                        background: tone,
                        borderColor: avatar.skinTone === tone ? "var(--amber)" : "var(--rule)",
                      }}
                      aria-label={`Skin tone ${tone}`}
                    />
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <p className="label">Hairstyle</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {HAIRSTYLES.map((hairstyle) => (
                      <button
                        key={hairstyle}
                        type="button"
                        onClick={() => onAvatarChange({ ...avatar, hairstyle })}
                        className={`btn px-3 py-2 ${avatar.hairstyle === hairstyle ? "btn-primary" : ""}`}
                      >
                        {hairstyle}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="label">Facial hair</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {FACIAL_HAIRS.map((facialHair) => (
                      <button
                        key={facialHair}
                        type="button"
                        onClick={() => onAvatarChange({ ...avatar, facialHair })}
                        className={`btn px-3 py-2 ${avatar.facialHair === facialHair ? "btn-primary" : ""}`}
                      >
                        {facialHair}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="label">Headwear</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {HATS.map((hat) => (
                      <button
                        key={hat}
                        type="button"
                        onClick={() => onAvatarChange({ ...avatar, hat })}
                        className={`btn px-3 py-2 ${avatar.hat === hat ? "btn-primary" : ""}`}
                      >
                        {hat}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="label">Eyewear · Outfit</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {GLASSES.map((glasses) => (
                      <button
                        key={glasses}
                        type="button"
                        onClick={() => onAvatarChange({ ...avatar, glasses })}
                        className={`btn px-2.5 py-2 ${avatar.glasses === glasses ? "btn-primary" : ""}`}
                      >
                        {glasses === "none" ? "No glasses" : glasses}
                      </button>
                    ))}
                    <select
                      className="field w-auto"
                      value={avatar.outfit}
                      onChange={(e) => {
                        const chosen = OUTFITS.find((o) => o.id === e.target.value);
                        onAvatarChange({
                          ...avatar,
                          outfit: (chosen?.id ?? "jacket") as AvatarConfig["outfit"],
                          outfitColor: chosen?.color ?? avatar.outfitColor,
                        });
                      }}
                    >
                      {OUTFITS.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {section === "vehicle" && (
            <div className="animate-rise space-y-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {STUDIO_VEHICLES.map((v) => {
                  const active = archetype === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => onVehicleChange(v.id)}
                      className={`panel group flex flex-col items-start gap-3 p-4 text-left transition-colors ${
                        active ? "panel-amber" : "hover:border-[color-mix(in_srgb,var(--amber)_40%,transparent)]"
                      }`}
                    >
                      <VehicleSilhouette kind={v.silhouette} className="h-14 w-full" active={active} />
                      <div>
                        <p className="label">{v.klass}</p>
                        <p className="font-display text-lg leading-tight font-semibold">
                          {v.marque} {v.model}
                        </p>
                      </div>
                      <dl className="font-mono grid w-full grid-cols-2 gap-x-3 gap-y-1 text-[0.68rem] text-[color-mix(in_srgb,var(--paper)_66%,transparent)]">
                        <div className="flex justify-between border-t border-[var(--rule-soft)] pt-1">
                          <dt>PWR</dt>
                          <dd className="text-[var(--amber-soft)]">{v.powerKw} kW</dd>
                        </div>
                        <div className="flex justify-between border-t border-[var(--rule-soft)] pt-1">
                          <dt>0–100</dt>
                          <dd className="text-[var(--amber-soft)]">{v.zeroToHundred}s</dd>
                        </div>
                        <div className="flex justify-between border-t border-[var(--rule-soft)] pt-1">
                          <dt>DRV</dt>
                          <dd className="text-[var(--amber-soft)]">{v.drive}</dd>
                        </div>
                        <div className="flex justify-between border-t border-[var(--rule-soft)] pt-1">
                          <dt>TOP</dt>
                          <dd className="text-[var(--amber-soft)]">{v.topSpeedKmh}</dd>
                        </div>
                      </dl>
                    </button>
                  );
                })}
              </div>

              <p className="max-w-[52ch] text-sm text-[color-mix(in_srgb,var(--paper)_68%,transparent)]">
                {spec.blurb}
              </p>

              <div>
                <p className="label">Paint finish</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {PAINTS.map((paint) => (
                    <button
                      key={paint.id}
                      type="button"
                      onClick={() => onPaintChange(paint.hex)}
                      className="flex items-center gap-2 border px-3 py-2 transition-colors"
                      style={{
                        borderColor: paintHex.toLowerCase() === paint.hex.toLowerCase() ? "var(--amber)" : "var(--rule)",
                        background:
                          paintHex.toLowerCase() === paint.hex.toLowerCase()
                            ? "rgba(255,178,92,0.1)"
                            : "transparent",
                      }}
                    >
                      <span className="h-5 w-5 rounded-full" style={{ background: paint.hex }} />
                      <span className="font-mono text-[0.68rem] tracking-[0.12em] uppercase">{paint.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="label">Atmosphere</p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {(Object.keys(ATMOSPHERES) as AtmospherePreset[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onAtmosphereChange(key)}
                      className="border p-3 text-left transition-colors"
                      style={{
                        borderColor: atmosphere === key ? "var(--amber)" : "var(--rule)",
                        background: atmosphere === key ? "rgba(255,178,92,0.1)" : "transparent",
                      }}
                    >
                      <span className="font-mono block text-[0.62rem] tracking-[0.18em] text-[var(--muted)]">
                        {ATMOSPHERES[key].clock}
                      </span>
                      <span className="mt-1 block text-[0.78rem] leading-tight">{ATMOSPHERES[key].label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {section === "world" && (
            <div className="animate-rise space-y-5">
              <div>
                <span className="label">Global spawn — search a city, road or region</span>
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setSearchTerm(query.trim());
                  }}
                >
                  <input
                    className="field"
                    placeholder="City, road or region"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      if (!e.target.value.trim()) setSearchTerm("");
                    }}
                    aria-label="Search a place to start driving"
                  />
                  <button className="btn shrink-0" type="submit" disabled={query.trim().length < 2}>
                    Search
                  </button>
                </form>
                <p className="label mt-2">
                  Search data ©{" "}
                  <a
                    className="text-[var(--amber-soft)] underline"
                    href="https://www.openstreetmap.org/copyright"
                    target="_blank"
                    rel="noreferrer"
                  >
                    OpenStreetMap contributors
                  </a>
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {worldList.map((p) => (
                  <button
                    key={`${p.name}:${p.latitude}:${p.longitude}`}
                    type="button"
                    onClick={() => onSelectPlace(p)}
                    className="flex items-start justify-between gap-3 border p-3 text-left transition-colors"
                    style={{
                      borderColor:
                        selectedPlace.latitude === p.latitude && selectedPlace.longitude === p.longitude
                          ? "var(--amber)"
                          : "var(--rule)",
                      background:
                        selectedPlace.latitude === p.latitude && selectedPlace.longitude === p.longitude
                          ? "rgba(255,178,92,0.1)"
                          : "transparent",
                    }}
                  >
                    <span>
                      <span className="block text-[0.92rem] leading-tight">{p.name}</span>
                      <span className="label mt-1 block">{p.region}</span>
                    </span>
                    <span className="font-mono text-right text-[0.62rem] leading-relaxed text-[var(--muted)]">
                      {formatDms(p.latitude, "lat")}
                      <br />
                      {formatDms(p.longitude, "lon")}
                    </span>
                  </button>
                ))}
              </div>
              {search.isLoading && <p className="label">Searching OpenStreetMap…</p>}
              {search.error && <p className="text-xs text-[var(--amber-soft)]">{search.error}</p>}

              <div className="panel p-4">
                <p className="label">Selected route card</p>
                <p className="font-display mt-1 text-2xl font-semibold">{selectedPlace.road}</p>
                <div className="font-mono mt-3 grid grid-cols-2 gap-y-2 text-[0.72rem] sm:grid-cols-4">
                  <div>
                    <p className="label">Latitude</p>
                    <p className="mt-1 text-[var(--amber-soft)]">{formatDms(selectedPlace.latitude, "lat")}</p>
                  </div>
                  <div>
                    <p className="label">Longitude</p>
                    <p className="mt-1 text-[var(--amber-soft)]">{formatDms(selectedPlace.longitude, "lon")}</p>
                  </div>
                  <div>
                    <p className="label">Elevation</p>
                    <p className="mt-1 text-[var(--amber-soft)]">
                      {selectedPlace.elevation === undefined ? "—" : `${selectedPlace.elevation} m`}
                    </p>
                  </div>
                  <div>
                    <p className="label">Light</p>
                    <p className="mt-1 text-[var(--amber-soft)]">{ATMOSPHERES[atmosphere].label}</p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <footer className="animate-rise">
          <div className="rule-line" />
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn btn-primary px-7 py-4 text-[0.72rem]"
              onClick={() => onStart(selectedPlace)}
            >
              Ignition — start the drive
            </button>
            <p className="font-mono max-w-[40ch] text-[0.66rem] leading-relaxed text-[var(--muted)]">
              W/S throttle &amp; brake · A/D steer · SPACE handbrake · C camera · TAB phone · M mount · H horn · L lights · B hazards · ESC studio
            </p>
          </div>
        </footer>
      </div>
    </div>
  );
}
