"use client";

import React, { useEffect, useState } from "react";
import {
  Camera,
  Car,
  MapPin,
  Radio,
  Sliders,
  Tv,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  CarSyncState,
  GeoCoordinate,
  PhoneAppId,
  RoomLobbyState,
  ShadowQualityTier,
  SimulationSettingsState,
  TrafficLaneSpline,
  VehicleTelemetry,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";
import { globalSettingsStore } from "@/core/SettingsStore";
import { MinimapCanvas } from "@/components/MinimapCanvas";

export interface PhoneOSProps {
  getRoadLanes?: () => TrafficLaneSpline[];
  getBuildings?: () => Array<{
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
  }>;
  onTeleport?: (coord: GeoCoordinate) => void;
  onCapturePhoto?: () => void;
  onCastYoutube?: (videoId: string, title: string, playing: boolean) => void;
  onToggleRoomPrivacy?: (isPublic: boolean) => void;
  onAcceptHitchhike?: (requestId: string) => void;
  onDeclineHitchhike?: (requestId: string) => void;
}

const QUICK_DESTINATIONS: { name: string; coord: GeoCoordinate }[] = [
  { name: "Big Sur · Hwy 1", coord: { lat: 36.2704, lon: -121.8081, altitudeM: 42 } },
  { name: "Kyoto", coord: { lat: 35.0116, lon: 135.7681, altitudeM: 56 } },
  { name: "Interlaken", coord: { lat: 46.6863, lon: 7.8632, altitudeM: 568 } },
  { name: "Istanbul Bosphorus", coord: { lat: 41.0451, lon: 29.0341, altitudeM: 64 } },
];

const APP_TABS: { id: PhoneAppId; label: string; Icon: React.ComponentType<{ size?: number }> }[] = [
  { id: "ridelink", label: "RideLink", Icon: Users },
  { id: "carsync", label: "CarSync", Icon: Radio },
  { id: "navmap", label: "NavMap", Icon: MapPin },
  { id: "snapcam", label: "SnapCam", Icon: Camera },
  { id: "automate", label: "AutoMate", Icon: Car },
  { id: "settings", label: "Settings", Icon: Sliders },
];

const EMPTY_LANES = (): TrafficLaneSpline[] => [];

/**
 * Diegetic Smartphone OS Cartridge (React CSS3DRenderer & 3rd-Person Docked UI).
 * Communicates strictly via `EventBus` and `globalSettingsStore`.
 */
export function PhoneOS({
  getRoadLanes = EMPTY_LANES,
  getBuildings,
  onTeleport,
  onCapturePhoto,
  onCastYoutube,
  onToggleRoomPrivacy,
  onAcceptHitchhike,
  onDeclineHitchhike,
}: PhoneOSProps) {
  const [activeApp, setActiveApp] = useState<PhoneAppId>("navmap");
  const [telemetry, setTelemetry] = useState<VehicleTelemetry | null>(null);
  const [carSync, setCarSync] = useState<CarSyncState | null>(null);
  const [room, setRoom] = useState<RoomLobbyState | null>(null);
  const [settings, setSettings] = useState<SimulationSettingsState>(() =>
    globalSettingsStore.getState(),
  );
  const [ytInput, setYtInput] = useState("jfKfPfyJRdk");

  useEffect(() => {
    const unsubTelemetry = EventBus.on("telemetry:update", (t) => setTelemetry(t));
    const unsubCarSync = EventBus.on("carsync:update", (c) => setCarSync(c));
    const unsubRoom = EventBus.on("room:update", (r) => setRoom(r));
    const unsubSettings = globalSettingsStore.subscribe((s) => setSettings(s));
    return () => {
      unsubTelemetry();
      unsubCarSync();
      unsubRoom();
      unsubSettings();
    };
  }, []);

  return (
    <div className="flex h-[680px] w-[320px] flex-col overflow-hidden rounded-[34px] border-[3px] border-zinc-700 bg-zinc-950 text-zinc-100 shadow-2xl select-none">
      {/* Status Bar */}
      <div className="flex items-center justify-between bg-zinc-900/90 px-5 py-2.5 text-[11px] font-medium text-zinc-300">
        <span>MERIDIAN OS</span>
        <span>{telemetry ? `${Math.round(telemetry.speedKmh)} km/h` : "READY"}</span>
      </div>

      {/* App Viewport */}
      <div className="flex-1 overflow-y-auto p-3.5 text-xs">
        {activeApp === "navmap" && (
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-amber-400">NavMap // Live Road Vectors</h3>
            <MinimapCanvas
              telemetry={telemetry}
              getRoadLanes={getRoadLanes}
              getBuildings={getBuildings}
              width={286}
              height={196}
              rangeMeters={360}
            />
            <div className="rounded-xl bg-zinc-900 px-3 py-2 text-[11px] text-zinc-400">
              {telemetry?.coordinate
                ? `LAT ${telemetry.coordinate.lat.toFixed(4)} · LON ${telemetry.coordinate.lon.toFixed(4)}`
                : "ENU Local Origin Active"}
            </div>
            <div className="space-y-1.5">
              {QUICK_DESTINATIONS.map((dest) => (
                <button
                  key={dest.name}
                  type="button"
                  onClick={() => onTeleport?.(dest.coord)}
                  className="flex w-full items-center justify-between rounded-xl bg-zinc-900 px-3 py-2 text-left hover:bg-zinc-800"
                >
                  <span className="font-medium">{dest.name}</span>
                  <span className="text-[10px] text-amber-400">TELEPORT</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {activeApp === "carsync" && (
          <div className="space-y-3">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-rose-400">
              <Tv size={15} /> CarSync Media
            </h3>
            <input
              value={ytInput}
              onChange={(e) => setYtInput(e.target.value)}
              placeholder="YouTube Video ID"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-white outline-none"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onCastYoutube?.(ytInput.trim(), "CarSync Stream", true)}
                className="flex-1 rounded-lg bg-rose-600 py-2 font-semibold text-white hover:bg-rose-500"
              >
                Cast & Sync
              </button>
              <button
                type="button"
                onClick={() => onCastYoutube?.(ytInput.trim(), "CarSync Stream", false)}
                className="rounded-lg bg-zinc-800 px-3 py-2 font-medium hover:bg-zinc-700"
              >
                Pause
              </button>
            </div>
            <div className="rounded-xl bg-zinc-900 p-2.5 text-[11px] text-zinc-400">
              {carSync?.videoId
                ? `Synced: ${carSync.videoId} (${carSync.playing ? "Playing" : "Paused"})`
                : "No active stream in room"}
            </div>
          </div>
        )}

        {activeApp === "ridelink" && (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-emerald-400">RideLink // Vehicle Room</h3>
            <div className="flex items-center justify-between rounded-xl bg-zinc-900 p-3">
              <div>
                <div className="font-medium">{room?.isPublic ? "Public Ride" : "Private Room"}</div>
                <div className="text-[10px] text-zinc-400">
                  Invite: {room?.inviteCode ?? "LOCAL-01"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onToggleRoomPrivacy?.(!(room?.isPublic ?? true))}
                className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold"
              >
                Toggle
              </button>
            </div>
            <div className="text-[11px] text-zinc-400">
              Occupants: {room?.occupants.length ?? 1} / {room?.maxSeats ?? 4}
            </div>
            {room && room.hitchhikeRequests.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase text-emerald-400">
                  Proximity Hitchhike Requests
                </div>
                {room.hitchhikeRequests.map((req) => (
                  <div
                    key={req.requestId}
                    className="flex items-center justify-between rounded-lg bg-zinc-900 p-2 text-[11px]"
                  >
                    <div>
                      <div className="font-medium">{req.displayName}</div>
                      <div className="text-[10px] text-zinc-400">
                        {Math.round(req.distanceMeters)}m away
                      </div>
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => onAcceptHitchhike?.(req.requestId)}
                        className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold"
                      >
                        Pick Up
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeclineHitchhike?.(req.requestId)}
                        className="rounded bg-zinc-700 px-2 py-1 text-[10px]"
                      >
                        Pass
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeApp === "snapcam" && (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-sky-400">SnapCam // Photo Mode</h3>
            <button
              type="button"
              onClick={() => onCapturePhoto?.()}
              className="w-full rounded-xl bg-sky-600 py-3 font-semibold text-white hover:bg-sky-500"
            >
              Capture 3D Frame
            </button>
          </div>
        )}

        {activeApp === "automate" && (
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-indigo-400">AutoMate // Telemetry</h3>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-zinc-900 p-2.5">
                <div className="text-[10px] text-zinc-400">SPEED</div>
                <div className="text-base font-bold">{Math.round(telemetry?.speedKmh ?? 0)} km/h</div>
              </div>
              <div className="rounded-xl bg-zinc-900 p-2.5">
                <div className="text-[10px] text-zinc-400">RPM / GEAR</div>
                <div className="text-base font-bold">
                  {Math.round(telemetry?.rpm ?? 820)} · G{telemetry?.gear ?? 0}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeApp === "settings" && (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-amber-400">Graphics &amp; Audio</h3>
            <div>
              <div className="mb-1 text-[11px] text-zinc-300">Tree &amp; Foliage Density</div>
              <div className="grid grid-cols-4 gap-1">
                {[
                  { label: "Off", val: 0 },
                  { label: "Low", val: 0.25 },
                  { label: "Med", val: 0.6 },
                  { label: "High", val: 1 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => globalSettingsStore.updateGraphics({ foliageDensity: opt.val })}
                    className={`rounded-lg py-1.5 text-[10px] font-semibold ${
                      Math.abs(settings.graphics.foliageDensity - opt.val) < 0.05
                        ? "bg-amber-500 text-black"
                        : "bg-zinc-900 text-zinc-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] text-zinc-300">Shadows</div>
              <div className="grid grid-cols-3 gap-1">
                {(["off", "medium", "high"] as ShadowQualityTier[]).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => globalSettingsStore.updateGraphics({ shadowQuality: tier })}
                    className={`rounded-lg py-1.5 text-[10px] font-semibold uppercase ${
                      settings.graphics.shadowQuality === tier
                        ? "bg-amber-500 text-black"
                        : "bg-zinc-900 text-zinc-300"
                    }`}
                  >
                    {tier}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="flex justify-between text-[11px] text-zinc-300">
                <span>Streaming Radius</span>
                <span>{(settings.graphics.streamingRadiusMeters / 1000).toFixed(1)} km</span>
              </span>
              <input
                type="range"
                min={1000}
                max={6000}
                step={500}
                value={Math.min(6000, settings.graphics.streamingRadiusMeters)}
                onChange={(e) =>
                  globalSettingsStore.updateGraphics({
                    streamingRadiusMeters: Number(e.target.value),
                  })
                }
                className="w-full accent-amber-400"
              />
            </label>

            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-[11px] text-zinc-300">
                {settings.audio.muted ? <VolumeX size={13} /> : <Volume2 size={13} />} Audio Output
              </span>
              <button
                type="button"
                onClick={() =>
                  globalSettingsStore.updateAudio({ muted: !settings.audio.muted })
                }
                className={`rounded-lg px-2.5 py-1 text-[10px] font-semibold ${
                  settings.audio.muted ? "bg-rose-600 text-white" : "bg-zinc-800 text-zinc-200"
                }`}
              >
                {settings.audio.muted ? "MUTED" : "ACTIVE"}
              </button>
            </div>

            <label className="block space-y-1">
              <span className="flex justify-between text-[11px] text-zinc-300">
                <span>Master Volume</span>
                <span>{Math.round(settings.audio.master * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.audio.master}
                onChange={(e) =>
                  globalSettingsStore.updateAudio({ master: Number(e.target.value) })
                }
                className="w-full accent-amber-400"
              />
            </label>
          </div>
        )}
      </div>

      {/* Bottom Dock */}
      <div className="grid grid-cols-6 border-t border-zinc-800 bg-zinc-900/95 px-1 py-2">
        {APP_TABS.map(({ id, label, Icon }) => {
          const active = activeApp === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveApp(id)}
              className={`flex flex-col items-center gap-1 py-1 text-[9px] ${
                active ? "text-amber-400" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
