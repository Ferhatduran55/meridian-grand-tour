"use client";

import React, { useEffect, useState } from "react";
import { MeridianMark, IconCompass, IconCamera } from "@/components/icons";
import { MinimapCanvas } from "@/components/MinimapCanvas";
import type {
  ShadowQualityTier,
  SimulationSettingsState,
  TrafficLaneSpline,
  VehicleTelemetry,
} from "@/contracts";
import { globalSettingsStore } from "@/core/SettingsStore";
import type { HostCameraMode, HostPerformanceSnapshot } from "@/core/SimulationHost";
import { compassLabel, formatDms } from "@/lib/sim/geo";
import { ATMOSPHERES, type AtmospherePreset, type Place } from "@/lib/types";

export interface HudProps {
  telemetry: VehicleTelemetry | null;
  perf: HostPerformanceSnapshot;
  driverHandle: string;
  cameraMode: HostCameraMode;
  atmosphere: AtmospherePreset;
  place: Place;
  phoneOpen: boolean;
  phoneMounted: boolean;
  headlightsOn: boolean;
  hazardsOn: boolean;
  settingsOpen: boolean;
  getRoadLanes: () => TrafficLaneSpline[];
  getBuildings?: () => Array<{
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
  }>;
  onCycleCamera: () => void;
  onTogglePhone: () => void;
  onToggleMount: () => void;
  onToggleLights: () => void;
  onToggleHazards: () => void;
  onToggleSettings: () => void;
  onHornStart: () => void;
  onHornEnd: () => void;
  onOpenStudio: () => void;
}

const CAMERA_LABELS: Record<HostCameraMode, string> = {
  chase: "03rd person · chase orbit",
  driverEye: "01st person · driver cockpit",
  passengerEye: "Passenger seat",
  infotainmentFocus: "Infotainment focus",
};

function RpmBar({ rpm, redline = 6800 }: { rpm: number; redline?: number }) {
  const segments = 30;
  const ratio = Math.min(1, rpm / redline);
  return (
    <div className="flex h-[9px] w-full gap-[2px]">
      {Array.from({ length: segments }).map((_, i) => {
        const on = i / segments < ratio;
        const hot = i / segments > 0.82;
        return (
          <span
            key={i}
            className="flex-1 transition-colors duration-100"
            style={{
              background: on ? (hot ? "var(--tail)" : "var(--amber)") : "rgba(255,224,182,0.12)",
              boxShadow: on
                ? `0 0 6px ${hot ? "rgba(255,75,54,0.5)" : "rgba(255,178,92,0.45)"}`
                : "none",
            }}
          />
        );
      })}
    </div>
  );
}

function CompassDial({ headingDeg }: { headingDeg: number }) {
  return (
    <svg viewBox="0 0 64 64" className="h-16 w-16">
      <circle cx="32" cy="32" r="27" fill="none" stroke="var(--rule)" strokeWidth="1" />
      {Array.from({ length: 12 }).map((_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return (
          <line
            key={i}
            x1={32 + Math.cos(a) * 23}
            y1={32 + Math.sin(a) * 23}
            x2={32 + Math.cos(a) * 27}
            y2={32 + Math.sin(a) * 27}
            stroke="var(--rule)"
            strokeWidth="1"
          />
        );
      })}
      <g transform={`rotate(${headingDeg} 32 32)`}>
        <path d="M32 10 L37 34 L32 30 L27 34 Z" fill="var(--amber)" />
        <path d="M32 54 L36 34 L32 37 L28 34 Z" fill="color-mix(in srgb, var(--paper) 42%, transparent)" />
      </g>
      <text x="32" y="35" textAnchor="middle" className="font-mono" fontSize="9" fill="var(--amber-soft)">
        {compassLabel(headingDeg)}
      </text>
    </svg>
  );
}

export default function Hud({
  telemetry,
  perf,
  driverHandle,
  cameraMode,
  atmosphere,
  place,
  phoneOpen,
  phoneMounted,
  headlightsOn,
  hazardsOn,
  settingsOpen,
  getRoadLanes,
  getBuildings,
  onCycleCamera,
  onTogglePhone,
  onToggleMount,
  onToggleLights,
  onToggleHazards,
  onToggleSettings,
  onHornStart,
  onHornEnd,
  onOpenStudio,
}: HudProps) {
  const [settings, setSettings] = useState<SimulationSettingsState>(() =>
    globalSettingsStore.getState(),
  );

  useEffect(() => {
    return globalSettingsStore.subscribe((s) => setSettings(s));
  }, []);

  const speed = telemetry ? Math.round(telemetry.speedKmh) : 0;
  const gearLabel =
    !telemetry || telemetry.gear === 0
      ? "N"
      : telemetry.gear < 0
        ? "R"
        : String(telemetry.gear);

  const rawHeading = telemetry?.headingRad !== undefined ? (-telemetry.headingRad * 180) / Math.PI : 0;
  const headingDeg = ((rawHeading % 360) + 360) % 360;

  const lat = telemetry?.coordinate?.lat ?? place.latitude;
  const lon = telemetry?.coordinate?.lon ?? place.longitude;
  const elev = telemetry?.position?.y ?? place.elevation ?? 0;
  const atmosSpec = ATMOSPHERES[atmosphere];
  const mirrorHealthy = !perf.activeMirror.toLowerCase().includes("unavailable");

  return (
    <div className="pointer-events-none absolute inset-0 z-20 select-none">
      {/* Top-left brand, geospatial mirror chip & camera mode */}
      <div className="animate-rise absolute top-5 left-5 flex flex-wrap items-center gap-3 sm:top-6 sm:left-7 sm:gap-4">
        <MeridianMark size={32} className="text-[var(--amber)]" />
        <div>
          <p className="font-display text-[0.98rem] leading-none font-bold tracking-[0.12em]">MERIDIAN</p>
          <p className="label mt-1.5">Grand Tour · {driverHandle}</p>
        </div>
        <div className="flex items-center gap-2 border border-[var(--rule)] bg-zinc-950/65 px-2.5 py-1.5 backdrop-blur-sm">
          <span
            className="h-[7px] w-[7px] rounded-full"
            style={{
              background: mirrorHealthy ? "var(--route)" : "var(--amber)",
              boxShadow: mirrorHealthy ? "0 0 0 3px rgba(47,169,127,0.18)" : "none",
            }}
          />
          <span className="font-mono text-[0.58rem] tracking-[0.16em] uppercase">
            {perf.activeMirror.replace(/^https?:\/\//, "").split("/")[0]} · {perf.latencyMs} ms
          </span>
        </div>
        <div className="hidden items-center gap-2 border border-[var(--rule)] bg-zinc-950/65 px-3 py-2 backdrop-blur-sm sm:flex">
          <IconCamera size={14} className="text-[var(--amber)]" />
          <span className="font-mono text-[0.62rem] tracking-[0.16em] uppercase">
            {CAMERA_LABELS[cameraMode]}
          </span>
        </div>
      </div>

      {/* Vertical route strip */}
      <div className="absolute top-1/2 left-2 hidden -translate-y-1/2 flex-col items-center gap-4 lg:flex">
        <span className="h-16 w-px bg-[var(--rule)]" />
        <span className="vertical-strip label whitespace-nowrap">Route card 001 · {driverHandle}</span>
        <span className="h-16 w-px bg-[var(--rule)]" />
      </div>

      {/* Bottom-left instrument cluster */}
      <div className="animate-rise panel absolute bottom-6 left-6 hidden w-[min(92vw,420px)] p-5 lg:block">
        <div className="flex items-end justify-between">
          <div className="flex items-baseline gap-3">
            <span className="font-mono text-[4.2rem] leading-[0.82] font-semibold tracking-[-0.03em] text-[var(--amber-soft)]">
              {String(speed).padStart(3, "0")}
            </span>
            <span className="label pb-2">km/h</span>
          </div>
          <div className="text-right">
            <p className="label">Gear</p>
            <p className="font-mono text-3xl leading-none text-[var(--amber)]">{gearLabel}</p>
          </div>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="label">Engine · rpm</span>
            <span className="font-mono text-[0.72rem] text-[var(--amber-soft)]">
              {telemetry ? Math.round(telemetry.rpm).toLocaleString() : "820"} / 6,800
            </span>
          </div>
          <RpmBar rpm={telemetry?.rpm ?? 820} redline={6800} />
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between">
            <span className="label">Fuel · {Math.round(perf.fuelFraction * 100)}%</span>
            <span className="font-mono text-[0.64rem] text-[var(--amber-soft)]">
              {(perf.fuelFraction * 58).toFixed(1)}/58 L · {Math.round(perf.fuelFraction * 620)} km
            </span>
          </div>
          <div className="mt-1.5 h-[5px] w-full bg-[rgba(255,224,182,0.12)]">
            <div
              className="h-full bg-[var(--route)] transition-[width] duration-500"
              style={{ width: `${Math.max(2, perf.fuelFraction * 100)}%` }}
            />
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <div className="flex justify-between">
              <span className="label">Throttle</span>
              <span className="font-mono text-[0.66rem] text-[var(--muted)]">
                {Math.round((telemetry?.throttle ?? 0) * 100)}%
              </span>
            </div>
            <div className="mt-1 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
              <div
                className="h-full bg-[var(--route)] transition-[width] duration-100"
                style={{ width: `${(telemetry?.throttle ?? 0) * 100}%` }}
              />
            </div>
          </div>
          <div>
            <div className="flex justify-between">
              <span className="label">Brake</span>
              <span className="font-mono text-[0.66rem] text-[var(--muted)]">
                {Math.round((telemetry?.brake ?? 0) * 100)}%
              </span>
            </div>
            <div className="mt-1 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
              <div
                className="h-full bg-[var(--tail)] transition-[width] duration-100"
                style={{ width: `${(telemetry?.brake ?? 0) * 100}%` }}
              />
            </div>
          </div>
        </div>

        <div className="rule-line my-4" />
        <div className="font-mono grid grid-cols-4 gap-2 text-[0.66rem]">
          <div>
            <p className="label">Surface</p>
            <p className="mt-1 text-[var(--amber-soft)] uppercase">{telemetry?.surface ?? "asphalt"}</p>
          </div>
          <div>
            <p className="label">Trip</p>
            <p className="mt-1 text-[var(--amber-soft)]">{perf.tripKm.toFixed(2)} km</p>
          </div>
          <div>
            <p className="label">Render</p>
            <p className="mt-1 text-[var(--amber-soft)]">
              {perf.fps} fps · {perf.frameMs.toFixed(1)} ms
            </p>
          </div>
          <div>
            <p className="label">Chunks</p>
            <p className="mt-1 text-[var(--amber-soft)]">
              {String(perf.activeChunks).padStart(2, "0")} active
            </p>
          </div>
        </div>
      </div>

      {/* Top-right navigation card + Live Road Vector Radar */}
      <div className="animate-rise panel absolute top-6 right-6 hidden w-[min(88vw,304px)] p-4 md:block">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="label">Now driving · {place.region}</p>
            <p className="font-display mt-1 text-[1.12rem] leading-tight font-semibold">
              {place.road}
            </p>
          </div>
          <CompassDial headingDeg={headingDeg} />
        </div>

        <div className="mt-3">
          <MinimapCanvas
            telemetry={telemetry}
            getRoadLanes={getRoadLanes}
            getBuildings={getBuildings}
            width={270}
            height={140}
            rangeMeters={340}
          />
        </div>

        <div className="rule-line my-3" />

        <div className="font-mono space-y-1.5 text-[0.66rem]">
          <div className="flex items-center justify-between gap-3">
            <span className="label">Lat / Lon</span>
            <span className="text-[var(--amber-soft)]">
              {formatDms(lat, "lat")} · {formatDms(lon, "lon")}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="label">Elevation · Heading</span>
            <span className="text-[var(--amber-soft)]">
              {elev.toFixed(1)} m · {Math.round(headingDeg).toString().padStart(3, "0")}° {compassLabel(headingDeg)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="label">Local time · Light</span>
            <span className="text-[var(--amber-soft)]">
              {atmosSpec.clock} · {atmosSpec.label}
            </span>
          </div>
        </div>
      </div>

      {/* Live Graphics & Performance Settings Drawer (O) */}
      {settingsOpen && (
        <div className="pointer-events-auto absolute bottom-20 left-1/2 z-30 w-[min(92vw,480px)] -translate-x-1/2 rounded-2xl border border-[var(--rule)] bg-zinc-950/90 p-5 text-xs shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-3">
            <div>
              <p className="label">Live Graphics &amp; Audio</p>
              <h3 className="font-display text-base font-semibold text-[var(--amber-soft)]">
                Performance &amp; Mixer Drawer
              </h3>
            </div>
            <button type="button" onClick={onToggleSettings} className="btn px-3 py-1.5">
              Close (O)
            </button>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <p className="label mb-1.5">Tree &amp; Foliage Density</p>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: "Off (0%)", val: 0 },
                  { label: "Low (25%)", val: 0.25 },
                  { label: "Med (60%)", val: 0.6 },
                  { label: "High (100%)", val: 1 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => globalSettingsStore.updateGraphics({ foliageDensity: opt.val })}
                    className={`btn py-2 text-[0.66rem] ${
                      Math.abs(settings.graphics.foliageDensity - opt.val) < 0.05 ? "btn-primary" : ""
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="label mb-1.5">Resolution (DPR)</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { label: "0.85x", val: 0.85 },
                    { label: "1.0x", val: 1.0 },
                    { label: "1.5x", val: 1.5 },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => globalSettingsStore.updateGraphics({ dpr: opt.val })}
                      className={`btn py-1.5 text-[0.65rem] ${
                        Math.abs(settings.graphics.dpr - opt.val) < 0.05 ? "btn-primary" : ""
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className="label mb-1.5">Shadows</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { label: "Off", tier: "off" },
                      { label: "1024", tier: "medium" },
                      { label: "2048", tier: "high" },
                    ] as { label: string; tier: ShadowQualityTier }[]
                  ).map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => globalSettingsStore.updateGraphics({ shadowQuality: opt.tier })}
                      className={`btn py-1.5 text-[0.65rem] ${
                        settings.graphics.shadowQuality === opt.tier ? "btn-primary" : ""
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="flex justify-between font-mono text-[0.68rem]">
                <span className="label">Streaming Radius</span>
                <span className="text-[var(--amber-soft)]">
                  {(settings.graphics.streamingRadiusMeters / 1000).toFixed(1)} km
                </span>
              </span>
              <input
                type="range"
                min={1000}
                max={6000}
                step={500}
                value={Math.min(6000, settings.graphics.streamingRadiusMeters)}
                onChange={(e) =>
                  globalSettingsStore.updateGraphics({ streamingRadiusMeters: Number(e.target.value) })
                }
                className="w-full accent-amber-400"
              />
            </label>

            <div className="rule-line" />

            <div className="flex items-center justify-between">
              <span className="label">Audio Mixer</span>
              <button
                type="button"
                onClick={() => globalSettingsStore.updateAudio({ muted: !settings.audio.muted })}
                className={`btn px-3 py-1 text-[0.65rem] ${settings.audio.muted ? "btn-primary" : ""}`}
              >
                {settings.audio.muted ? "Unmute Audio" : "Mute All"}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ["Master", "master"],
                  ["Engine", "engine"],
                  ["Road & Tire", "road"],
                  ["Media", "media"],
                ] as const
              ).map(([label, key]) => (
                <label key={key} className="block space-y-1">
                  <span className="flex justify-between font-mono text-[0.64rem] text-zinc-300">
                    <span>{label}</span>
                    <span>{Math.round(settings.audio[key] * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.audio[key]}
                    onChange={(e) =>
                      globalSettingsStore.updateAudio({ [key]: Number(e.target.value) })
                    }
                    className="w-full accent-amber-400"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Bottom quick-action bar */}
      <div className="pointer-events-auto absolute bottom-6 left-1/2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2">
        <button type="button" className="btn" onClick={onCycleCamera}>
          <IconCompass size={14} /> Camera (C)
        </button>
        <button
          type="button"
          className={`btn ${phoneOpen && !phoneMounted ? "btn-primary" : ""}`}
          onClick={onTogglePhone}
        >
          Phone (TAB)
        </button>
        <button
          type="button"
          className={`btn ${phoneOpen && phoneMounted ? "btn-primary" : ""}`}
          onClick={onToggleMount}
        >
          Mount (M)
        </button>
        <button
          type="button"
          className={`btn ${headlightsOn ? "btn-primary" : ""}`}
          onClick={onToggleLights}
        >
          Lights (L)
        </button>
        <button
          type="button"
          className={`btn ${hazardsOn ? "btn-primary" : ""}`}
          onClick={onToggleHazards}
        >
          Hazards (B)
        </button>
        <button
          type="button"
          className="btn"
          onPointerDown={onHornStart}
          onPointerUp={onHornEnd}
          onPointerLeave={onHornEnd}
        >
          Horn (H)
        </button>
        <button
          type="button"
          className={`btn ${settingsOpen ? "btn-primary" : ""}`}
          onClick={onToggleSettings}
        >
          Settings (O)
        </button>
        <button type="button" className="btn" onClick={onOpenStudio}>
          Studio (ESC)
        </button>
      </div>
    </div>
  );
}
