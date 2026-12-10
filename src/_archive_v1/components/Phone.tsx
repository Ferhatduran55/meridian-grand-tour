"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  IconCamera,
  IconCar,
  IconMap,
  IconRadio,
  IconSettings,
  IconSignal,
  IconSliders,
  IconUsers,
  MeridianMark,
} from "@/components/icons";
import {
  clampTuning,
  effectiveStats,
  EMOTES,
  GRAPHICS_PRESETS,
  PLACES,
  SEAT_LABELS,
  TUNING_PRESETS,
  VEHICLES,
  type Action,
  type AudioSettings,
  type GraphicsPreset,
  type GraphicsSettings,
  type LobbyState,
  type Place,
  type TuningSetup,
  type WearState,
} from "@/lib/types";
import { WEAR_ROWS, wearEffects, wearLabel } from "@/lib/wear";
import { shiftLabel } from "@/lib/drivetrain";
import { formatHour, WEATHERS, type WeatherKey } from "@/lib/atmosphere";
import {
  ACTION_LABELS,
  contrastScore,
  type AccessibilitySettings,
  type InputAction,
} from "@/lib/accessibility";
import type { DynamicsSummary } from "@/lib/telemetryreport";
import type { StyleReport } from "@/lib/drivingstyle";
import { REACTIONS } from "@/lib/social";
import ReactionFeed from "@/components/ReactionFeed";
import type { ReactionFeedController } from "@/lib/reactions-client";
import type { ReactionFeedItem } from "@/lib/reaction-feed";
import { formatBytes } from "@/lib/streaming";
import type { LocalIdentity, ProfileCard, RoadbookState, TripsState } from "@/lib/client";
import { formatDistance } from "@/lib/client";
import { haversineKm, formatDms } from "@/lib/sim/geo";
import type { SimTelemetry } from "@/lib/sim/engine";
import { usePlaceSearch } from "@/lib/usePlaceSearch";

export type AppId = "ridelink" | "carsync" | "navmap" | "snapcam" | "automate" | "settings";

const APPS: { id: AppId; label: string; icon: (p: { size?: number }) => React.ReactElement }[] = [
  { id: "ridelink", label: "RideLink", icon: (p) => <IconUsers {...p} /> },
  { id: "carsync", label: "CarSync", icon: (p) => <IconRadio {...p} /> },
  { id: "navmap", label: "NavMap", icon: (p) => <IconMap {...p} /> },
  { id: "snapcam", label: "SnapCam", icon: (p) => <IconCamera {...p} /> },
  { id: "automate", label: "AutoMate", icon: (p) => <IconCar {...p} /> },
  { id: "settings", label: "Settings", icon: (p) => <IconSliders {...p} /> },
];

export type PhoneContext = {
  open: boolean;
  mounted: boolean;
  activeApp: AppId;
  setActiveApp: (app: AppId) => void;
  onClose: () => void;
  onMount: () => void;
  telemetry: SimTelemetry | null;
  identity: LocalIdentity;
  lobby: LobbyState | null;
  send: (action: Action) => Promise<void>;
  myRoomId: string | null;
  media: { videoId: string | null; title: string | null; playing: boolean; seconds: number } | null;
  castMedia: (videoId: string | null, title: string | null, playing: boolean, seconds: number) => void;
  onTeleport: (place: Place) => void;
  onCapture: () => string | null;
  onCaptureCard: () => Promise<string | null>;
  selfie: boolean;
  setSelfie: (on: boolean) => void;
  graphics: GraphicsSettings;
  setGraphics: (g: GraphicsSettings) => void;
  audio: AudioSettings;
  setAudio: (a: AudioSettings) => void;
  notify: (message: string) => void;
  onEmote: (id: number) => void;
  reactionFeed: ReactionFeedController;
  reactionLive: boolean;
  selectedReactionMoment: ReactionFeedItem | null;
  openReactionMoment: (item: ReactionFeedItem) => void;
  dismissReactionMoment: () => void;
  tuning: TuningSetup;
  setTuning: (patch: Partial<TuningSetup>) => void;
  trips: TripsState | null;
  refreshTrips: () => void;
  wear: WearState;
  serviceVehicle: () => void;
  accessibility: AccessibilitySettings;
  setAccessibility: (patch: Partial<AccessibilitySettings>) => void;
  rebinding: InputAction | null;
  setRebinding: (action: InputAction | null) => void;
  dynamics: { text: string; summary: DynamicsSummary } | null;
  style: StyleReport | null;
  downloadDynamics: () => void;
  react: (targetType: "photo" | "leg" | "trip", targetId: string, kind: string) => void;
  annotate: (targetType: "photo" | "leg" | "waypoint", targetId: string, note: string) => void;
  watchReplay: (legId: string) => void;
  roadbook: RoadbookState | null;
  copyRoadbook: () => void;
  downloadRoadbook: () => void;
  profiles: ProfileCard[];
  saveProfile: (name: string) => void;
  switchProfile: (id: string) => void;
  deleteProfile: (id: string) => void;
  hour: number;
  weather: WeatherKey;
  setConditions: (hour: number, weather: WeatherKey) => void;
  syncSky: () => void;
  sim: {
    toggleLights: () => void;
    toggleHazards: () => void;
    setIndicator: (mode: number) => void;
    setCabinLight: (hex: string) => void;
    setRideHeight: (scale: number) => void;
    honk: (down: boolean) => void;
    lights: boolean;
    hazards: boolean;
    cabinColor: string;
  };
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[var(--rule-soft)] py-2.5 last:border-0">
      <span className="label">{label}</span>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

function SectionTitle({ kicker, title }: { kicker: string; title: string }) {
  return (
    <div className="mb-3">
      <p className="label">{kicker}</p>
      <p className="font-display mt-1 text-[1.15rem] leading-tight font-semibold">{title}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Apps                                                                */
/* ------------------------------------------------------------------ */

function RideLinkApp({ ctx }: { ctx: PhoneContext }) {
  const [name, setName] = useState("Sunset convoy");
  const [privacy, setPrivacy] = useState<"public" | "private">("public");
  const [message, setMessage] = useState("Happy to take any seat.");
  const [profileName, setProfileName] = useState("");
  const lobby = ctx.lobby;

  const myRoom = lobby?.rooms.find((r) => r.seats.some((s) => s.playerId === ctx.identity.id)) ?? null;
  const openRooms = (lobby?.rooms ?? []).filter((r) => r.privacy === "public" && r.id !== myRoom?.id);
  const pending = (lobby?.requests ?? []).filter((r) => r.status === "pending" && r.roomId === myRoom?.id);
  const isHost = myRoom?.hostId === ctx.identity.id;

  // Held in a local so the effect depends on a stable callback, not on a
  // member expression that changes identity with every render.
  const markFeedRead = ctx.reactionFeed.markRead;
  useEffect(() => {
    if (ctx.open || ctx.mounted) markFeedRead();
  }, [ctx.open, ctx.mounted, markFeedRead]);

  return (
    <div className="space-y-5">
      <SectionTitle kicker="Social lobby" title="RideLink" />

      <ReactionFeed
        controller={ctx.reactionFeed}
        live={ctx.reactionLive}
        playerId={ctx.identity.id}
        onReact={ctx.react}
        onOpenMoment={ctx.openReactionMoment}
        onWatchLeg={ctx.watchReplay}
      />
      <div className="rule-line" />

      {myRoom ? (
        <div className="panel-amber p-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="label">Aboard · {myRoom.privacy === "private" ? "invite only" : "public"}</p>
              <p className="mt-1 text-[0.92rem] leading-tight">{myRoom.name}</p>
            </div>
            <div className="text-right">
              <p className="label">Code</p>
              <p className="font-mono text-[0.95rem] tracking-[0.18em] text-[var(--amber)]">{myRoom.code}</p>
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            {[0, 1, 2, 3].map((seat) => {
              const occupant = myRoom.seats.find((s) => s.seatIndex === seat);
              return (
                <div key={seat} className="flex items-center justify-between border border-[var(--rule-soft)] px-2.5 py-1.5">
                  <span className="font-mono text-[0.66rem] tracking-[0.14em] text-[var(--muted)] uppercase">
                    {SEAT_LABELS[seat]}
                  </span>
                  <span className="flex items-center gap-2 text-[0.72rem]">
                    {occupant?.player?.handle ?? "Empty"}
                    {isHost && occupant && seat !== 0 && (
                      <button
                        className="label text-[var(--tail)]"
                        onClick={() => void ctx.send({ type: "kickSeat", roomId: myRoom.id, seatIndex: seat })}
                      >
                        kick
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="btn"
              onClick={() =>
                void ctx.send({ type: "setPrivacy", roomId: myRoom.id, privacy: myRoom.privacy === "public" ? "private" : "public" })
              }
            >
              Make {myRoom.privacy === "public" ? "private" : "public"}
            </button>
            <button
              className="btn"
              onClick={() => {
                if (ctx.identity.id) void ctx.send({ type: "leaveRoom", roomId: myRoom.id, playerId: ctx.identity.id });
              }}
            >
              Leave vehicle
            </button>
          </div>
        </div>
      ) : (
        <div className="panel p-3.5">
          <SectionTitle kicker="Host a vehicle" title="Open your doors" />
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Room name" />
          <div className="mt-2 flex gap-2">
            {(["public", "private"] as const).map((key) => (
              <button
                key={key}
                className={`btn flex-1 ${privacy === key ? "btn-primary" : ""}`}
                onClick={() => setPrivacy(key)}
              >
                {key}
              </button>
            ))}
          </div>
          <button
            className="btn btn-primary mt-3 w-full"
            onClick={() => {
              if (!ctx.identity.id) return;
              void ctx.send({
                type: "createRoom",
                hostId: ctx.identity.id,
                name,
                privacy,
                vehicle: ctx.identity.vehicle,
                paint: ctx.identity.paint,
              });
              ctx.notify("Ride room created — invite code generated");
            }}
          >
            Create ride room
          </button>
        </div>
      )}

      <div>
        <p className="label mb-2">Quick emotes · sent to the cabin</p>
        <div className="flex flex-wrap gap-2">
          {EMOTES.filter((emote) => emote.id > 0).map((emote) => (
            <button
              key={emote.id}
              className="btn px-3 py-2"
              onClick={() => {
                ctx.onEmote(emote.id);
                ctx.notify(`${emote.label} — ${emote.hint}`);
              }}
            >
              <span className="text-[var(--amber)]">{emote.key}</span>
              {emote.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="label mb-2">Hitchhike requests</p>
        {pending.length === 0 ? (
          <p className="text-[0.72rem] text-[var(--muted)]">No requests waiting.</p>
        ) : (
          <div className="space-y-2">
            {pending.map((req) => (
              <div key={req.id} className="panel p-3">
                <p className="text-[0.8rem]">{req.fromHandle ?? "Traveller"}</p>
                <p className="mt-1 text-[0.7rem] leading-relaxed text-[color-mix(in_srgb,var(--paper)_70%,transparent)]">
                  “{req.message}”
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    className="btn btn-primary flex-1"
                    onClick={() => void ctx.send({ type: "respondRide", requestId: req.id, accept: true })}
                  >
                    Accept
                  </button>
                  <button
                    className="btn flex-1"
                    onClick={() => void ctx.send({ type: "respondRide", requestId: req.id, accept: false })}
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <p className="label mb-2">Public rooms · {openRooms.length} online</p>
        <div className="space-y-2">
          {openRooms.map((room) => (
            <div key={room.id} className="panel p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[0.82rem] leading-tight">{room.name}</p>
                  <p className="label mt-1">
                    {VEHICLES[room.vehicle].marque} {VEHICLES[room.vehicle].model} · {room.seats.length}/4 seats
                  </p>
                </div>
                <span className="font-mono text-[0.62rem] tracking-[0.16em] text-[var(--amber)]">{room.code}</span>
              </div>
              <div className="mt-2.5 flex gap-2">
                <button
                  className="btn flex-1"
                  onClick={() => {
                    if (!ctx.identity.id) return;
                    void ctx.send({ type: "joinRoom", roomId: room.id, playerId: ctx.identity.id });
                    ctx.notify(`Joined ${room.name}`);
                  }}
                >
                  Take a seat
                </button>
                <button
                  className="btn flex-1"
                  onClick={() => {
                    if (!ctx.identity.id) return;
                    void ctx.send({
                      type: "requestRide",
                      fromPlayerId: ctx.identity.id,
                      roomId: room.id,
                      seatIndex: 1,
                      message,
                    });
                    ctx.notify("Ride request sent");
                  }}
                >
                  Request ride
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <p className="label mb-2">
          Travellers online · {(lobby?.players ?? []).length} · interest band{" "}
          {((lobby?.players ?? []).filter((p) => (p.distanceKm ?? 0) <= 45).length || 0).toString().padStart(2, "0")} nearby
        </p>
        <div className="space-y-1.5">
          {(lobby?.players ?? [])
            .slice()
            .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0))
            .slice(0, 12)
            .map((player) => {
            const distance = player.distanceKm ?? 0;
            return (
              <div key={player.id} className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5">
                <div>
                  <p className="text-[0.76rem] leading-tight">{player.handle}</p>
                  <p className="label mt-1">
                    {VEHICLES[player.vehicle].marque} · {player.avatar.pronouns}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-[0.7rem] text-[var(--amber-soft)]">{formatDistance(distance * 1000)}</p>
                  <p className="label mt-0.5">{player.isLocal ? "you" : player.isNpc ? "on tour" : "online"}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <p className="label mb-2">Driver profiles · {ctx.profiles.length}</p>
        <div className="flex gap-2">
          <input
            className="field"
            placeholder="Profile name"
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
          />
          <button
            className="btn"
            onClick={() => {
              ctx.saveProfile(profileName || `${ctx.identity.handle} · setup`);
              setProfileName("");
            }}
          >
            Save current
          </button>
        </div>
        <div className="mt-2 space-y-1.5">
          {ctx.profiles.map((profile) => (
            <div key={profile.id} className="panel p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[0.78rem] leading-tight">{profile.name}</p>
                  <p className="label mt-1">
                    {profile.handle} · {profile.summary.vehicle}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-[0.72rem] text-[var(--amber-soft)]">
                    {profile.summary.condition}% cond
                  </p>
                  <p className="label mt-1">
                    {profile.summary.tuningLabel} · {profile.summary.home}
                  </p>
                </div>
              </div>
              <div className="mt-2 flex gap-2">
                <button className="btn flex-1" onClick={() => ctx.switchProfile(profile.id)}>
                  Switch driver
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    ctx.deleteProfile(profile.id);
                    ctx.notify(`Profile “${profile.name}” deleted`);
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
          {ctx.profiles.length === 0 && (
            <p className="text-[0.72rem] leading-relaxed text-[var(--muted)]">
              No profiles yet. Save the current driver to keep their car, setup, wear and home base
              ready to switch back to.
            </p>
          )}
        </div>
      </div>

      <div>
        <p className="label mb-2">Replay · drive a logged leg again</p>
        <div className="space-y-1.5">
          {(ctx.trips?.legs ?? [])
            .filter((leg) => leg.distanceKm > 0.05)
            .slice(0, 4)
            .map((leg) => (
              <div
                key={leg.id}
                className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5"
              >
                <div>
                  <p className="text-[0.76rem] leading-tight">{leg.roadName || "Unnamed road"}</p>
                  <p className="label mt-1">
                    {leg.distanceKm.toFixed(1)} km · peak {Math.round(leg.topSpeedKmh)} km/h · {leg.weather}
                  </p>
                </div>
                <button className="btn px-2.5 py-1.5" onClick={() => ctx.watchReplay(leg.id)}>
                  Watch
                </button>
              </div>
            ))}
          {(ctx.trips?.legs ?? []).filter((leg) => leg.distanceKm > 0.05).length === 0 && (
            <p className="text-[0.72rem] leading-relaxed text-[var(--muted)]">
              Nothing to replay yet — drive a leg and it will be recorded for the ghost.
            </p>
          )}
        </div>
      </div>

      <div>
        <p className="label mb-2">Trip log · {ctx.trips?.summary.legs ?? 0} legs</p>
        <div className="panel-amber px-3 py-2.5">
          <div className="font-mono grid grid-cols-2 gap-y-1.5 text-[0.68rem]">
            <span className="text-[var(--muted)]">Distance</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.trips?.summary.distanceKm ?? 0).toFixed(1)} km
            </span>
            <span className="text-[var(--muted)]">Moving</span>
            <span className="text-right text-[var(--amber-soft)]">
              {Math.round(ctx.trips?.summary.movingMinutes ?? 0)} min
            </span>
            <span className="text-[var(--muted)]">Top speed</span>
            <span className="text-right text-[var(--amber-soft)]">
              {Math.round(ctx.trips?.summary.topSpeedKmh ?? 0)} km/h
            </span>
            <span className="text-[var(--muted)]">Current leg</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.trips?.summary.openLegs ?? 0) > 0 ? "in progress" : "idle"}
            </span>
          </div>
        </div>

        <div className="mt-2 space-y-1.5">
          {(ctx.trips?.legs ?? []).slice(0, 6).map((leg) => (
            <div
              key={leg.id}
              className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5"
            >
              <div>
                <p className="text-[0.76rem] leading-tight">{leg.roadName || "Unnamed road"}</p>
                <p className="label mt-1">
                  {leg.weather} · {leg.vehicle} · {leg.handle}
                </p>
              </div>
              <div className="text-right">
                <p className="font-mono text-[0.72rem] text-[var(--amber-soft)]">
                  {leg.distanceKm.toFixed(1)} km
                </p>
                <p className="label mt-1">{Math.round(leg.topSpeedKmh)} km/h</p>
              </div>
            </div>
          ))}
          {(ctx.trips?.legs ?? []).length === 0 && (
            <p className="text-[0.72rem] text-[var(--muted)]">
              No legs recorded yet — the log fills as you drive.
            </p>
          )}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <p className="label">Dynamics</p>
          <p className="label">{ctx.dynamics?.summary.samples ?? 0} samples</p>
        </div>
        <div className="panel mt-2 px-3 py-3">
          <div className="font-mono grid grid-cols-2 gap-y-1.5 text-[0.68rem]">
            <span className="text-[var(--muted)]">Peak speed</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.dynamics?.summary.maxSpeedKmh ?? 0).toFixed(0)} km/h
            </span>
            <span className="text-[var(--muted)]">Average</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.dynamics?.summary.avgSpeedKmh ?? 0).toFixed(0)} km/h
            </span>
            <span className="text-[var(--muted)]">Peak lateral</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.dynamics?.summary.maxGLateral ?? 0).toFixed(2)} g
            </span>
            <span className="text-[var(--muted)]">Braking events</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.dynamics?.summary.brakeEvents ?? 0}</span>
            <span className="text-[var(--muted)]">Shifts</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.dynamics?.summary.shifts ?? 0}</span>
            <span className="text-[var(--muted)]">Distance</span>
            <span className="text-right text-[var(--amber-soft)]">
              {(ctx.dynamics?.summary.distanceKm ?? 0).toFixed(2)} km
            </span>
          </div>

          <p className="label mt-3 mb-1.5">Speed distribution</p>
          <div className="flex h-[54px] items-end gap-[3px]">
            {(ctx.dynamics?.summary.speedBuckets ?? []).map((count, index) => {
              const peak = Math.max(1, ...(ctx.dynamics?.summary.speedBuckets ?? [1]));
              return (
                <span
                  key={index}
                  className="flex-1 bg-[var(--amber)]"
                  style={{
                    height: `${Math.max(2, (count / peak) * 100)}%`,
                    opacity: 0.35 + (count / peak) * 0.65,
                  }}
                />
              );
            })}
          </div>
          <div className="font-mono mt-1 flex justify-between text-[0.58rem] text-[var(--muted)]">
            <span>{(ctx.dynamics?.summary.speedRange[0] ?? 0).toFixed(0)} km/h</span>
            <span>{(ctx.dynamics?.summary.speedRange[1] ?? 0).toFixed(0)} km/h</span>
          </div>

          <button className="btn btn-primary mt-3 w-full" onClick={ctx.downloadDynamics}>
            Download telemetry .csv
          </button>
        </div>

        <div className="panel-amber mt-2 px-3 py-3">
          <div className="flex items-center justify-between">
            <p className="label">Mechanical sympathy</p>
            <p className="font-mono text-[0.86rem] text-[var(--amber)]">
              {ctx.style?.score ?? "—"}/100
            </p>
          </div>
          <p className="mt-1.5 text-[0.82rem] leading-tight">{ctx.style?.label ?? "Not enough driving yet"}</p>
          <p className="label mt-1 leading-relaxed">{ctx.style?.note ?? "the score appears once you are moving"}</p>

          <div className="mt-3 space-y-1.5">
            {(
              [
                ["smoothness", "Smoothness"],
                ["rpmDiscipline", "Rpm discipline"],
                ["braking", "Braking"],
                ["cornering", "Cornering"],
              ] as const
            ).map(([key, label]) => {
              const level = ctx.style?.breakdown[key] ?? 0;
              return (
                <div key={key}>
                  <div className="flex items-center justify-between">
                    <span className="label">{label}</span>
                    <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                      {Math.round(level * 100)}%
                    </span>
                  </div>
                  <div className="mt-1 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                    <div
                      className="h-full transition-[width] duration-500"
                      style={{
                        width: `${Math.max(2, level * 100)}%`,
                        background:
                          level > 0.7 ? "var(--route)" : level > 0.45 ? "var(--amber)" : "var(--tail)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-3 text-[0.72rem] leading-relaxed text-[color-mix(in_srgb,var(--paper)_78%,transparent)]">
            {ctx.style?.advice ?? ""}
          </p>
          <p className="label mt-2">
            {ctx.style ? `${ctx.style.hardBrakes} hard brakes · ${ctx.style.limiterTimeS.toFixed(1)} s on the limiter · avg ${ctx.style.avgRpm} rpm` : ""}
          </p>
        </div>
      </div>

      <div id="ride-roadbook">
        <div className="flex items-center justify-between">
          <p className="label">Roadbook</p>
          <p className="label">{ctx.roadbook?.summary.grade.label ?? "—"}</p>
        </div>
        <pre className="panel scroll-thin mt-2 max-h-[210px] overflow-auto p-3 font-mono text-[0.56rem] leading-[1.5] whitespace-pre-wrap text-[color-mix(in_srgb,var(--paper)_78%,transparent)]">
          {ctx.roadbook?.text ?? "No journey yet — the roadbook fills as you drive."}
        </pre>
        <div className="mt-2 flex gap-2">
          <button className="btn flex-1" onClick={ctx.copyRoadbook}>
            Copy
          </button>
          <button className="btn flex-1" onClick={ctx.downloadRoadbook}>
            Download .txt
          </button>
        </div>
      </div>

      <div>
        <p className="label mb-2">World board</p>
        <div className="space-y-1.5">
          {(ctx.trips?.board ?? []).map((entry) => (
            <div
              key={entry.key}
              className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5"
            >
              <div>
                <p className="text-[0.76rem] leading-tight">{entry.handle}</p>
                <p className="label mt-1">{entry.label}</p>
              </div>
              <p className="font-mono text-[0.8rem] text-[var(--amber)]">{entry.value}</p>
            </div>
          ))}
          {(ctx.trips?.board ?? []).length === 0 && (
            <p className="text-[0.72rem] text-[var(--muted)]">The board fills once someone drives.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function CarSyncApp({ ctx }: { ctx: PhoneContext }) {
  const [url, setUrl] = useState("");
  const room = ctx.lobby?.rooms.find((r) => r.id === ctx.myRoomId) ?? null;
  const media = ctx.media;

  const presets = [
    { id: "jfKfPfyJRdk", title: "Late night lo-fi radio — continuous mix" },
    { id: "5qap5aO4i9A", title: "Ambient drift — rain on the windscreen" },
    { id: "DWcJtnfHI9g", title: "Highway tapes — golden hour synth" },
  ];

  const parse = (value: string): string | null => {
    const match = value.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,})/);
    return match ? match[1] : value.trim().length === 11 ? value.trim() : null;
  };

  return (
    <div className="space-y-5">
      <SectionTitle kicker="Wireless carplay" title="CarSync" />
      <div className="panel p-3.5">
        <p className="label">Now casting</p>
        <p className="mt-2 text-[0.86rem] leading-tight">{media?.title ?? "Nothing playing"}</p>
        <p className="font-mono mt-1 text-[0.68rem] text-[var(--muted)]">
          {media?.videoId ? `video id ${media.videoId}` : "paste a youtube url below"}
          {media ? ` · t+${Math.floor(media.seconds / 60)}:${String(Math.floor(media.seconds % 60)).padStart(2, "0")}` : ""}
        </p>
        <div className="mt-3 flex gap-2">
          <button
            className="btn flex-1"
            onClick={() => ctx.castMedia(media?.videoId ?? null, media?.title ?? null, !media?.playing, media?.seconds ?? 0)}
          >
            {media?.playing ? "Pause for cabin" : "Resume"}
          </button>
          <button className="btn flex-1" onClick={() => ctx.castMedia(null, null, false, 0)}>
            Stop casting
          </button>
        </div>
      </div>

      <div>
        <p className="label mb-2">Cast a YouTube video or playlist</p>
        <input
          className="field"
          placeholder="https://youtu.be/jfKfPfyJRdk"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          className="btn btn-primary mt-2 w-full"
          onClick={() => {
            const id = parse(url);
            if (!id) {
              ctx.notify("That doesn't look like a YouTube link");
              return;
            }
            ctx.castMedia(id, `YouTube · ${id}`, true, 0);
            ctx.notify("Casting to the dashboard screen");
            setUrl("");
          }}
        >
          Cast to dashboard
        </button>
      </div>

      <div>
        <p className="label mb-2">Built-in streams</p>
        <div className="space-y-2">
          {presets.map((preset) => (
            <button
              key={preset.id}
              className="panel w-full p-3 text-left transition-colors hover:border-[color-mix(in_srgb,var(--amber)_45%,transparent)]"
              onClick={() => ctx.castMedia(preset.id, preset.title, true, 0)}
            >
              <p className="text-[0.8rem] leading-tight">{preset.title}</p>
              <p className="label mt-1.5">stream · {preset.id}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="panel p-3">
        <p className="label">Sync authority</p>
        <p className="mt-2 text-[0.72rem] leading-relaxed text-[color-mix(in_srgb,var(--paper)_72%,transparent)]">
          {room
            ? `Room ${room.code} holds the master timestamp. Joining passengers seek to the exact second — drift is corrected every poll.`
            : "Host a ride room to synchronise playback across every seat."}
        </p>
      </div>
    </div>
  );
}

function NavMapApp({ ctx }: { ctx: PhoneContext }) {
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [waypoint, setWaypoint] = useState("");
  const [zoom, setZoom] = useState(16);
  const telemetry = ctx.telemetry;
  const lobby = ctx.lobby;
  const search = usePlaceSearch(searchTerm);
  const mapLatitude = telemetry?.latitude ?? PLACES[7].latitude;
  const mapLongitude = telemetry?.longitude ?? PLACES[7].longitude;

  const tiles = useMemo(() => {
    const latitude = Math.max(-85.0511, Math.min(85.0511, mapLatitude));
    const count = 2 ** zoom;
    const x = ((mapLongitude + 180) / 360) * count;
    const latitudeRadians = (latitude * Math.PI) / 180;
    const y = ((1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2) * count;
    const tileX = Math.floor(x);
    const tileY = Math.floor(y);
    const fractionX = x - tileX;
    const fractionY = y - tileY;
    const visible = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const rawX = tileX + dx;
        const tileColumn = (rawX % count + count) % count;
        const tileRow = tileY + dy;
        if (tileRow < 0 || tileRow >= count) continue;
        visible.push({
          key: `${zoom}/${tileColumn}/${tileRow}`,
          x: tileColumn,
          y: tileRow,
          left: (dx - fractionX) * 256,
          top: (dy - fractionY) * 256,
        });
      }
    }
    return visible;
  }, [mapLatitude, mapLongitude, zoom]);

  const pins = useMemo(() => {
    if (!telemetry) return [];
    return (lobby?.waypoints ?? []).map((w) => {
      const east = (w.longitude - telemetry.longitude) * 111320 * Math.cos((telemetry.latitude * Math.PI) / 180);
      const north = (w.latitude - telemetry.latitude) * 110540;
      return { ...w, east, north };
    });
  }, [lobby?.waypoints, telemetry]);

  // Nearby vehicles from the spatial interest band, plotted in ENU metres.
  const traffic = useMemo(() => {
    if (!telemetry) return [];
    return (lobby?.players ?? [])
      .filter((player) => !player.isLocal && (player.distanceKm ?? 999) < 40)
      .map((player) => {
        const east =
          (player.telemetry.longitude - telemetry.longitude) *
          111320 *
          Math.cos((telemetry.latitude * Math.PI) / 180);
        const north = (player.telemetry.latitude - telemetry.latitude) * 110540;
        return {
          id: player.id,
          handle: player.handle,
          east,
          north,
          heading: player.telemetry.heading,
          speed: player.telemetry.speed,
          distanceKm: player.distanceKm ?? 0,
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 8);
  }, [lobby?.players, telemetry]);

  const mapLatitudeForScale = Math.max(-85.0511, Math.min(85.0511, mapLatitude));
  const metersPerPixel = (156543.03392 * Math.cos((mapLatitudeForScale * Math.PI) / 180)) / 2 ** zoom;
  const mapOffset = (east: number, north: number) => ({
    left: east / metersPerPixel,
    top: -north / metersPerPixel,
  });

  return (
    <div className="space-y-5">
      <SectionTitle kicker="Live gps" title="NavMap" />

      <div className="panel overflow-hidden p-3">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <p className="label">{telemetry?.roadName ?? "Live road map"}</p>
            <p className="font-mono mt-1 text-[0.62rem] text-[var(--muted)]">
              {mapLatitude.toFixed(5)}, {mapLongitude.toFixed(5)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <p className="label hidden sm:block">{traffic.length} nearby · {pins.length} pins</p>
            <button className="btn px-2 py-1" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(12, value - 1))}>
              −
            </button>
            <button className="btn px-2 py-1" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(18, value + 1))}>
              +
            </button>
          </div>
        </div>
        <div className="relative h-[218px] w-full overflow-hidden rounded-sm bg-[#e7e5df]" aria-label="OpenStreetMap live map">
          {tiles.map((tile) => (
            <Image
              key={tile.key}
              src={`/api/world-data/tiles?z=${zoom}&x=${tile.x}&y=${tile.y}`}
              alt=""
              width={256}
              height={256}
              unoptimized
              draggable={false}
              className="pointer-events-none absolute h-64 w-64 max-w-none"
              style={{
                left: `calc(50% + ${tile.left}px - 128px)`,
                top: `calc(50% + ${tile.top}px - 128px)`,
              }}
            />
          ))}
          {pins.slice(0, 8).map((pin) => {
            const offset = mapOffset(pin.east, pin.north);
            if (Math.abs(offset.left) > 130 || Math.abs(offset.top) > 105) return null;
            return (
              <span
                key={pin.id}
                title={pin.label}
                className="absolute z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--route)] shadow"
                style={{ left: `calc(50% + ${offset.left}px)`, top: `calc(50% + ${offset.top}px)` }}
              />
            );
          })}
          {traffic.map((vehicle) => {
            const offset = mapOffset(vehicle.east, vehicle.north);
            if (Math.abs(offset.left) > 130 || Math.abs(offset.top) > 105) return null;
            return (
              <span
                key={vehicle.id}
                title={`${vehicle.handle} · ${vehicle.speed} km/h`}
                className="absolute z-10 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-sm border border-white bg-emerald-600 shadow"
                style={{ left: `calc(50% + ${offset.left}px)`, top: `calc(50% + ${offset.top}px)` }}
              />
            );
          })}
          <svg
            viewBox="0 0 24 24"
            className="absolute left-1/2 top-1/2 z-20 h-8 w-8 -translate-x-1/2 -translate-y-1/2 drop-shadow"
            style={{ transform: `translate(-50%, -50%) rotate(${telemetry?.heading ?? 0}deg)` }}
            aria-label="Your vehicle location"
          >
            <path d="M12 2 20 21 12 17 4 21Z" fill="#ff9f3f" stroke="white" strokeWidth="1.5" />
          </svg>
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className="absolute bottom-1 right-1 z-30 rounded bg-white/90 px-1.5 py-0.5 text-[0.58rem] text-slate-700"
          >
            © OpenStreetMap contributors
          </a>
        </div>
        <p className="label mt-2">Real map tiles · procedural 3D road</p>
      </div>

      <div>
        <p className="label mb-2">Search anywhere on Earth</p>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setSearchTerm(query.trim());
          }}
        >
          <input
            className="field"
            placeholder="City, region or road"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchTerm("");
            }}
            aria-label="Search places anywhere on Earth"
          />
          <button className="btn shrink-0" type="submit" disabled={query.trim().length < 2}>
            Search
          </button>
        </form>
        {query.trim().length >= 2 && !searchTerm && <p className="label mt-2">Press Search to look up this place.</p>}
        {search.isLoading && <p className="label mt-2">Searching OpenStreetMap…</p>}
        {search.error && <p className="mt-2 text-xs text-[var(--amber-soft)]">{search.error}</p>}
        <div className="mt-2 space-y-1.5">
          {search.places.map((place) => (
            <div
              key={`${place.name}:${place.latitude}:${place.longitude}`}
              className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5"
            >
              <div>
                <p className="text-[0.78rem] leading-tight">{place.name}</p>
                <p className="label mt-1">
                  {place.region} · {place.road}
                </p>
              </div>
              <button className="btn px-2.5 py-1.5" onClick={() => ctx.onTeleport(place)}>
                Teleport
              </button>
            </div>
          ))}
          {!search.isLoading && search.places.length === 0 && !search.error && (
            <p className="label">No places found. Try a road, town or region.</p>
          )}
        </div>
      </div>

      <div>
        <p className="label mb-2">Waypoints · {(lobby?.waypoints ?? []).length}</p>
        <div className="flex gap-2">
          <input className="field" placeholder="Label this spot" value={waypoint} onChange={(e) => setWaypoint(e.target.value)} />
          <button
            className="btn"
            onClick={() => {
              if (!telemetry) return;
              void ctx.send({
                type: "addWaypoint",
                label: waypoint || "Unmarked pin",
                latitude: telemetry.latitude,
                longitude: telemetry.longitude,
                note: telemetry.roadName,
              });
              setWaypoint("");
              ctx.notify("Waypoint saved");
            }}
          >
            Drop
          </button>
        </div>
        <div className="mt-2 space-y-1.5">
          {(lobby?.waypoints ?? []).map((w) => (
            <div key={w.id} className="flex items-center justify-between border-b border-[var(--rule-soft)] pb-1.5">
              <div>
                <p className="text-[0.76rem] leading-tight">{w.label}</p>
                <p className="font-mono mt-1 text-[0.62rem] text-[var(--muted)]">
                  {formatDms(w.latitude, "lat")} {formatDms(w.longitude, "lon")}
                </p>
              </div>
              <button className="label text-[var(--tail)]" onClick={() => void ctx.send({ type: "removeWaypoint", id: w.id })}>
                remove
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SnapCamApp({ ctx }: { ctx: PhoneContext }) {
  const [shot, setShot] = useState<string | null>(null);
  const [flashing, setFlashing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const gallery = ctx.lobby?.photos ?? [];

  return (
    <div className="space-y-5">
      <SectionTitle kicker="Roadtrip camera" title="SnapCam" />
      {ctx.selectedReactionMoment?.target.type === "photo" && (
        <aside className="panel-amber p-3" aria-label="Photo from the world feed">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="label">From the world feed</p>
            <button className="label text-[var(--amber)]" onClick={ctx.dismissReactionMoment}>
              Close ×
            </button>
          </div>
          {ctx.selectedReactionMoment.target.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={ctx.selectedReactionMoment.target.imageUrl}
              alt={ctx.selectedReactionMoment.target.title}
              className="max-h-[230px] w-full object-cover"
            />
          )}
          <p className="font-display mt-2 text-base leading-tight font-semibold">
            {ctx.selectedReactionMoment.target.title}
          </p>
          <p className="mt-1 text-[0.72rem] leading-relaxed text-[var(--muted)]">
            {ctx.selectedReactionMoment.target.detail}
          </p>
          <p className="label mt-2">
            {ctx.selectedReactionMoment.actor.handle} · {ctx.selectedReactionMoment.target.location ?? "On the road"}
          </p>
          <div className="mt-2 flex flex-wrap gap-1">
            {REACTIONS.map((reaction) => (
              <button
                key={reaction.id}
                className="btn px-2 py-1 text-[0.56rem]"
                onClick={() =>
                  ctx.react("photo", ctx.selectedReactionMoment!.target.id, reaction.id)
                }
              >
                {reaction.label}
              </button>
            ))}
          </div>
        </aside>
      )}
      <div className="panel relative overflow-hidden">
        <div className="relative h-[190px] w-full bg-[linear-gradient(140deg,#1b2422,#0e1211)]">
          {shot ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={shot} alt="Last capture" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--muted)]">
              <IconCamera size={26} />
              <p className="label">Viewfinder armed · press the shutter</p>
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 border-[6px] border-[rgba(255,224,182,0.08)]" />
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              d="M33.3 0V100M66.6 0V100M0 33.3H100M0 66.6H100"
              stroke="rgba(255,224,182,0.18)"
              strokeWidth="0.25"
            />
          </svg>
          {flashing && <div className="animate-flash absolute inset-0 bg-white" />}
        </div>
        <div className="flex items-center justify-between p-3">
          <div>
            <p className="label">{ctx.selfie ? "Cabin selfie" : "Forward view"}</p>
            <p className="font-mono mt-1 text-[0.72rem] text-[var(--amber-soft)]">
              {ctx.telemetry ? `${ctx.telemetry.latitude.toFixed(3)}, ${ctx.telemetry.longitude.toFixed(3)}` : "—"}
            </p>
            <button className="btn mt-2 px-3 py-1.5" onClick={() => ctx.setSelfie(!ctx.selfie)}>
              {ctx.selfie ? "Flip to road" : "Flip to cabin"}
            </button>
          </div>
          <button
            className="btn btn-primary h-12 w-12 rounded-full p-0"
            aria-label="Shutter"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFlashing(true);
              window.setTimeout(() => setFlashing(false), 420);
              const card = await ctx.onCaptureCard();
              if (card) setShot(card);
              setBusy(false);
              ctx.notify(card ? "Trip card filed in the journal" : "Capture failed — try again");
            }}
          />
        </div>
      </div>

      <div>
        <p className="label mb-2">Trip journal · {gallery.length} cards</p>
        <div className="space-y-2">
          {gallery.slice(0, 8).map((photo) => (
            <figure key={photo.id} className="panel overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.src} alt={photo.title} className="h-[122px] w-full object-cover" />
              <figcaption className="p-2.5">
                <p className="text-[0.74rem] leading-tight">{photo.title}</p>
                <p className="label mt-1.5 leading-relaxed">{photo.caption}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {REACTIONS.map((reaction) => (
                    <button
                      key={reaction.id}
                      className="btn px-2 py-1 text-[0.56rem]"
                      title={reaction.note}
                      onClick={() => ctx.react("photo", photo.id, reaction.id)}
                    >
                      {reaction.label}
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex gap-1">
                  <input
                    className="field flex-1 py-1 text-[0.62rem]"
                    placeholder="note · #tag it"
                    value={noteDrafts[photo.id] ?? ""}
                    onChange={(e) => setNoteDrafts((drafts) => ({ ...drafts, [photo.id]: e.target.value }))}
                  />
                  <button
                    className="btn px-2 py-1"
                    onClick={() => {
                      const note = (noteDrafts[photo.id] ?? "").trim();
                      if (!note) {
                        ctx.notify("Write a note first");
                        return;
                      }
                      ctx.annotate("photo", photo.id, note);
                      setNoteDrafts((drafts) => ({ ...drafts, [photo.id]: "" }));
                    }}
                  >
                    note
                  </button>
                </div>
                <button
                  className="label mt-2 text-[var(--tail)]"
                  onClick={() => {
                    void ctx.send({ type: "removePhoto", id: photo.id });
                    ctx.notify("Card removed from the journal");
                  }}
                >
                  remove card
                </button>
              </figcaption>
            </figure>
          ))}
          {gallery.length === 0 && (
            <p className="text-[0.72rem] leading-relaxed text-[var(--muted)]">
              The journal is empty. Frame a view, press the shutter, and the trip card is filed with
              its route, distance and conditions.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function AutoMateApp({ ctx }: { ctx: PhoneContext }) {
  const colors = ["#FFB25C", "#2FA97F", "#FF4B36", "#7FA8FF", "#E46BD8", "#F5E9C8"];
  return (
    <div className="space-y-5">
      <SectionTitle kicker="Vehicle remote" title="AutoMate" />
      <div className="panel px-3.5">
        <Row label="Headlights">
          <button className={`btn px-3 py-1.5 ${ctx.sim.lights ? "btn-primary" : ""}`} onClick={ctx.sim.toggleLights}>
            {ctx.sim.lights ? "On" : "Off"}
          </button>
        </Row>
        <Row label="Hazard flashers">
          <button className={`btn px-3 py-1.5 ${ctx.sim.hazards ? "btn-primary" : ""}`} onClick={ctx.sim.toggleHazards}>
            {ctx.sim.hazards ? "Flashing" : "Off"}
          </button>
        </Row>
        <Row label="Indicators">
          <div className="flex gap-1.5">
            <button
              className={`btn px-3 py-1.5 ${ctx.telemetry?.indicator === -1 ? "btn-primary" : ""}`}
              aria-pressed={ctx.telemetry?.indicator === -1}
              onClick={() => ctx.sim.setIndicator(-1)}
            >
              ‹ Left
            </button>
            <button
              className={`btn px-3 py-1.5 ${ctx.telemetry?.indicator === 1 ? "btn-primary" : ""}`}
              aria-pressed={ctx.telemetry?.indicator === 1}
              onClick={() => ctx.sim.setIndicator(1)}
            >
              Right ›
            </button>
          </div>
        </Row>
        <Row label="Horn">
          <button
            className="btn px-3 py-1.5"
            onPointerDown={() => ctx.sim.honk(true)}
            onPointerUp={() => ctx.sim.honk(false)}
            onPointerLeave={() => ctx.sim.honk(false)}
          >
            Hold to sound
          </button>
        </Row>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <p className="label">Mechanical state</p>
          <span className="font-mono text-[0.68rem] text-[var(--amber-soft)]">
            {Math.round((wearEffects(ctx.wear).health ?? 1) * 100)}% condition
          </span>
        </div>
        <div className="panel mt-2 space-y-2.5 px-3 py-3">
          {WEAR_ROWS.map((row) => {
            const value = ctx.wear[row.key] ?? 0;
            const state = wearLabel(value);
            const tone =
              state.severity === "critical"
                ? "var(--tail)"
                : state.severity === "worn"
                  ? "var(--amber)"
                  : "var(--route)";
            return (
              <div key={row.key}>
                <div className="flex items-center justify-between">
                  <span className="label">{row.label}</span>
                  <span className="font-mono text-[0.66rem]" style={{ color: tone }}>
                    {Math.round(value * 100)}% worn
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                  <div
                    className="h-full transition-[width] duration-500"
                    style={{ width: `${Math.max(1.5, value * 100)}%`, background: tone }}
                  />
                </div>
                <p className="label mt-1">{row.hint}</p>
              </div>
            );
          })}
          <button className="btn btn-primary w-full" onClick={ctx.serviceVehicle}>
            Service vehicle · reset wear
          </button>
        </div>
      </div>

      <div>
        <p className="label mb-2">Cabin ambient LED</p>
        <div className="flex flex-wrap gap-2">
          {colors.map((color) => (
            <button
              key={color}
              className="h-10 w-10 border transition-transform hover:scale-105"
              style={{ background: color, borderColor: ctx.sim.cabinColor === color ? "var(--amber)" : "var(--rule)" }}
              aria-label={`Cabin light ${color}`}
              onClick={() => {
                ctx.sim.setCabinLight(color);
                ctx.notify("Cabin ambience updated");
              }}
            />
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <p className="label">Workshop · live setup</p>
          <span className="font-mono text-[0.68rem] text-[var(--amber-soft)]">
            {VEHICLES[ctx.identity.vehicle].model}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {Object.keys(TUNING_PRESETS).map((name) => (
            <button
              key={name}
              className="btn px-2.5 py-1.5"
              onClick={() => {
                ctx.setTuning(TUNING_PRESETS[name]);
                ctx.notify(`${name} setup applied`);
              }}
            >
              {name}
            </button>
          ))}
          <button className="btn px-2.5 py-1.5" onClick={() => ctx.setTuning(clampTuning(null))}>
            stock
          </button>
        </div>

        <div className="panel mt-2.5 space-y-3 px-3 py-3">
          {(
            [
              ["rideHeight", "Ride height", 0.85, 1.25, 0.01],
              ["suspension", "Damper · soft → firm", 0, 1, 0.01],
              ["grip", "Tyre grip", 0.85, 1.2, 0.01],
              ["brakeBias", "Front brake bias", 0.45, 0.75, 0.01],
              ["finalDrive", "Final drive", 0.85, 1.25, 0.01],
              ["steeringRatio", "Steering ratio", 0.8, 1.3, 0.01],
              ["exhaust", "Exhaust · quiet → track", 0, 2, 0.05],
            ] as const
          ).map(([key, label, min, max, step]) => (
            <div key={key}>
              <div className="flex items-center justify-between">
                <span className="label">{label}</span>
                <span className="font-mono text-[0.68rem] text-[var(--amber-soft)]">
                  {ctx.tuning[key].toFixed(2)}
                </span>
              </div>
              <div className="mt-1.5">
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={ctx.tuning[key]}
                  onChange={(e) => ctx.setTuning({ [key]: Number(e.target.value) } as Partial<TuningSetup>)}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="panel-amber mt-2 px-3 py-2.5">
          <p className="label">Effective</p>
          <div className="font-mono mt-2 grid grid-cols-2 gap-y-1.5 text-[0.68rem]">
            {(() => {
              const stats = effectiveStats(VEHICLES[ctx.identity.vehicle], ctx.tuning);
              return (
                <>
                  <span className="text-[var(--muted)]">Top speed</span>
                  <span className="text-right text-[var(--amber-soft)]">{stats.topSpeedKmh} km/h</span>
                  <span className="text-[var(--muted)]">0–100</span>
                  <span className="text-right text-[var(--amber-soft)]">{stats.zeroToHundred} s</span>
                  <span className="text-[var(--muted)]">Grip index</span>
                  <span className="text-right text-[var(--amber-soft)]">{stats.grip}</span>
                  <span className="text-[var(--muted)]">Ride height</span>
                  <span className="text-right text-[var(--amber-soft)]">{stats.rideHeightMm} mm</span>
                  <span className="text-[var(--muted)]">Brake bias</span>
                  <span className="text-right text-[var(--amber-soft)]">{stats.brakeBias}% front</span>
                </>
              );
            })()}
          </div>
        </div>
      </div>

      <div className="panel p-3">
        <p className="label">Vehicle</p>
        <p className="mt-2 text-[0.82rem] leading-tight">
          {VEHICLES[ctx.identity.vehicle].marque} {VEHICLES[ctx.identity.vehicle].model}
        </p>
        <p className="font-mono mt-1.5 text-[0.66rem] text-[var(--muted)]">
          {VEHICLES[ctx.identity.vehicle].powerKw} kW · {VEHICLES[ctx.identity.vehicle].drive} ·{" "}
          {VEHICLES[ctx.identity.vehicle].gearCount}-speed
        </p>
      </div>
    </div>
  );
}

function SettingsApp({ ctx }: { ctx: PhoneContext }) {
  const g = ctx.graphics;
  const a = ctx.audio;
  const slider = (value: number, min: number, max: number, step: number, onChange: (v: number) => void) => (
    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
  );

  return (
    <div className="space-y-5">
      <SectionTitle kicker="Real-time" title="Settings" />

      <div>
        <p className="label mb-2">Graphics preset</p>
        <div className="grid grid-cols-4 gap-1.5">
          {(Object.keys(GRAPHICS_PRESETS) as GraphicsPreset[]).map((preset) => (
            <button
              key={preset}
              className={`btn px-2 py-2 ${g.preset === preset ? "btn-primary" : ""}`}
              onClick={() => ctx.setGraphics(GRAPHICS_PRESETS[preset])}
            >
              {preset}
            </button>
          ))}
        </div>
      </div>

      <div className="panel px-3.5">
        <Row label="Render scale">
          <span className="font-mono text-[0.7rem] text-[var(--amber-soft)]">{g.renderScale.toFixed(2)}×</span>
        </Row>
        {slider(g.renderScale, 0.5, 1.5, 0.05, (v) => ctx.setGraphics({ ...g, renderScale: v, preset: "custom" as GraphicsPreset }))}
        <Row label="Streaming radius">
          <span className="font-mono text-[0.7rem] text-[var(--amber-soft)]">{g.streamingRadius.toFixed(1)} km</span>
        </Row>
        {slider(g.streamingRadius, 1, 8, 0.5, (v) => ctx.setGraphics({ ...g, streamingRadius: v }))}
        <Row label="Foliage density">
          <span className="font-mono text-[0.7rem] text-[var(--amber-soft)]">{Math.round(g.foliageDensity * 100)}%</span>
        </Row>
        {slider(g.foliageDensity, 0, 1, 0.05, (v) => ctx.setGraphics({ ...g, foliageDensity: v }))}
        <Row label="Shadow quality">
          <div className="flex gap-1">
            {["off", "low", "med", "high"].map((label, i) => (
              <button
                key={label}
                className={`btn px-2 py-1 ${g.shadowQuality === i ? "btn-primary" : ""}`}
                onClick={() => ctx.setGraphics({ ...g, shadowQuality: i as 0 | 1 | 2 | 3 })}
              >
                {label}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Paint reflections">
          <button
            className={`btn px-3 py-1.5 ${g.reflections ? "btn-primary" : ""}`}
            onClick={() => ctx.setGraphics({ ...g, reflections: !g.reflections })}
          >
            {g.reflections ? "PMREM on" : "Off"}
          </button>
        </Row>
        <Row label="Anti-aliasing">
          <div className="flex gap-1">
            {(["off", "fxaa", "smaa"] as const).map((mode) => (
              <button
                key={mode}
                className={`btn px-2 py-1 ${g.antiAliasing === mode ? "btn-primary" : ""}`}
                onClick={() => ctx.setGraphics({ ...g, antiAliasing: mode })}
              >
                {mode}
              </button>
            ))}
          </div>
        </Row>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <p className="label">Streaming budget</p>
          <span
            className="font-mono text-[0.66rem]"
            style={{
              color:
                ctx.telemetry?.streaming.pressure === "critical"
                  ? "var(--tail)"
                  : ctx.telemetry?.streaming.pressure === "high"
                    ? "var(--amber)"
                    : "var(--route)",
            }}
          >
            {ctx.telemetry?.streaming.pressure ?? "comfortable"}
          </span>
        </div>
        <div className="panel mt-2 space-y-1.5 px-3 py-3">
          <div className="font-mono grid grid-cols-2 gap-y-1.5 text-[0.68rem]">
            <span className="text-[var(--muted)]">Streaming radius</span>
            <span className="text-right text-[var(--amber-soft)]">
              {((ctx.telemetry?.streaming.radius ?? 0) / 1000).toFixed(1)} km
            </span>
            <span className="text-[var(--muted)]">Chunks resident</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.telemetry?.streaming.chunks ?? 0}</span>
            <span className="text-[var(--muted)]">Trees</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.telemetry?.streaming.trees ?? 0}</span>
            <span className="text-[var(--muted)]">Grass tufts</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.telemetry?.streaming.grass ?? 0}</span>
            <span className="text-[var(--muted)]">Buildings</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.telemetry?.streaming.buildings ?? 0}</span>
            <span className="text-[var(--muted)]">Fade-in</span>
            <span className="text-right text-[var(--amber-soft)]">{ctx.telemetry?.streaming.fadeMs ?? 0} ms</span>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <span className="label">Pool memory</span>
              <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                {formatBytes(ctx.telemetry?.streaming.bytes ?? 0)} / {formatBytes(ctx.telemetry?.streaming.budgetBytes ?? 0)}
              </span>
            </div>
            <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
              <div
                className="h-full transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, ((ctx.telemetry?.streaming.bytes ?? 0) / Math.max(1, ctx.telemetry?.streaming.budgetBytes ?? 1)) * 100)}%`,
                  background:
                    ctx.telemetry?.streaming.pressure === "critical"
                      ? "var(--tail)"
                      : ctx.telemetry?.streaming.pressure === "high"
                        ? "var(--amber)"
                        : "var(--route)",
                }}
              />
            </div>
          </div>
          <p className="text-[0.66rem] leading-relaxed text-[var(--muted)]">
            Detail fades through the LOD rings and chunks grow in as they arrive — nothing pops.
          </p>
        </div>
      </div>

      <div>
        <p className="label mb-2">Weather &amp; time</p>
        <div className="panel space-y-3 px-3 py-3">
          <div>
            <div className="flex items-center justify-between">
              <span className="label">Time of day</span>
              <span className="font-mono text-[0.72rem] text-[var(--amber-soft)]">
                {formatHour(ctx.hour)}
              </span>
            </div>
            <div className="mt-2">
              <input
                type="range"
                min={0}
                max={23.75}
                step={0.25}
                value={ctx.hour}
                onChange={(e) => ctx.setConditions(Number(e.target.value), ctx.weather)}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(WEATHERS) as WeatherKey[]).map((key) => (
              <button
                key={key}
                className={`btn px-2.5 py-1.5 ${ctx.weather === key ? "btn-primary" : ""}`}
                onClick={() => ctx.setConditions(ctx.hour, key)}
              >
                {WEATHERS[key].label}
              </button>
            ))}
          </div>
          <button className="btn w-full" onClick={ctx.syncSky}>
            Sync to shared sky
          </button>
          <p className="text-[0.68rem] leading-relaxed text-[var(--muted)]">
            Sun, sky, fog, lamp glow, wet tarmac, tyre audio and available grip all interpolate
            together — nothing snaps between conditions.
          </p>
        </div>
      </div>

      <div>
        <p className="label mb-2">Accessibility</p>
        <div className="panel space-y-2.5 px-3 py-3">
          <Row label="Phone">
            {(["hold", "toggle"] as const).map((mode) => (
              <button
                key={mode}
                className={`btn px-2.5 py-1.5 ${ctx.accessibility.phoneMode === mode ? "btn-primary" : ""}`}
                onClick={() => ctx.setAccessibility({ phoneMode: mode })}
              >
                {mode}
              </button>
            ))}
          </Row>
          <Row label="Headlights">
            {(["hold", "toggle"] as const).map((mode) => (
              <button
                key={mode}
                className={`btn px-2.5 py-1.5 ${ctx.accessibility.lightsMode === mode ? "btn-primary" : ""}`}
                onClick={() => ctx.setAccessibility({ lightsMode: mode })}
              >
                {mode}
              </button>
            ))}
          </Row>
          <Row label="Indicators">
            {(["standard", "protanopia", "deuteranopia", "tritanopia"] as const).map((mode) => (
              <button
                key={mode}
                className={`btn px-2 py-1.5 ${ctx.accessibility.colourMode === mode ? "btn-primary" : ""}`}
                onClick={() => ctx.setAccessibility({ colourMode: mode })}
              >
                {mode.slice(0, 6)}
              </button>
            ))}
          </Row>
          <Row label="Motion">
            <button
              className={`btn px-2.5 py-1.5 ${ctx.accessibility.reducedMotion ? "btn-primary" : ""}`}
              onClick={() => ctx.setAccessibility({ reducedMotion: !ctx.accessibility.reducedMotion })}
            >
              {ctx.accessibility.reducedMotion ? "reduced" : "full"}
            </button>
          </Row>
          <p className="text-[0.64rem] leading-relaxed text-[var(--muted)]">
            Text on the instrument surface reads {contrastScore("#E8E2D4", "#0E1211").toFixed(1)}:1 —
            well past the WCAG AA threshold of 4.5:1.
          </p>
        </div>

        <p className="label mt-4 mb-2">Controls · click a key to remap</p>
        <div className="panel scroll-thin max-h-[230px] space-y-1 overflow-auto px-3 py-2.5">
          {(Object.keys(ACTION_LABELS) as InputAction[]).map((action) => (
            <div key={action} className="flex items-center justify-between border-b border-[var(--rule-soft)] py-1.5 last:border-0">
              <span className="label">{ACTION_LABELS[action]}</span>
              <button
                className="btn px-2.5 py-1"
                onClick={() => ctx.setRebinding(ctx.rebinding === action ? null : action)}
              >
                {ctx.rebinding === action
                  ? "press a key…"
                  : (ctx.accessibility.bindings[action][0] ?? "unbound").replace("Key", "").replace("Digit", "#").replace("Arrow", "↑↓←→".slice(0, 1))}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div>
        <p className="label mb-2">Soundscape layers</p>
        <div className="panel space-y-2 px-3 py-3">
          {(
            [
              ["wind", "Wind bed"],
              ["rain", "Rain bed"],
              ["birds", "Birdsong"],
              ["crickets", "Night insects"],
              ["thunder", "Storm rumble"],
            ] as const
          ).map(([key, label]) => {
            const level = ctx.telemetry?.soundscape?.[key] ?? 0;
            return (
              <div key={key}>
                <div className="flex items-center justify-between">
                  <span className="label">{label}</span>
                  <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                    {Math.round(level * 100)}%
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                  <div
                    className="h-full bg-[var(--route)] transition-[width] duration-500"
                    style={{ width: `${Math.min(100, level * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
          <p className="text-[0.66rem] leading-relaxed text-[var(--muted)]">
            Derived from the shared sky model — rain damps the birds, night brings the insects,
            and CarSync ducks the whole bed while it plays.
          </p>
        </div>

        <div className="panel mt-2 space-y-2 px-3 py-3">
          <div className="flex items-center justify-between">
            <span className="label">Drivetrain</span>
            <span className="font-mono text-[0.62rem] text-[var(--amber-soft)]">
              {shiftLabel(ctx.telemetry?.drivetrain ?? {
                load: 0,
                overrun: 0,
                whine: 0,
                whineHz: 0,
                engineBrake: 0,
                shiftShock: 0,
                shiftDirection: 0,
                revMatch: 1,
              })}
            </span>
          </div>
          {(
            [
              ["voiceGain", "Cabin voices"],
              ["phoneGain", "Phone speaker"],
            ] as const
          ).map(([key, label]) => {
            const level = ctx.telemetry?.cabin?.[key] ?? 0;
            return (
              <div key={key}>
                <div className="flex items-center justify-between">
                  <span className="label">{label}</span>
                  <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                    {Math.round(level * 100)}%
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                  <div
                    className="h-full bg-[var(--route)] transition-[width] duration-300"
                    style={{ width: `${Math.min(100, level * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
          {(
            [
              ["traffic", "Passing traffic"],
              ["glassIntensity", "Rain on glass"],
              ["birdsong", "Birdsong"],
              ["presence", "Roadside presence"],
            ] as const
          ).map(([key, label]) => {
            const level = key === "birdsong" ? (ctx.telemetry?.world?.birdsong ?? 0) / 3 : (ctx.telemetry?.world?.[key] ?? 0);
            return (
              <div key={key}>
                <div className="flex items-center justify-between">
                  <span className="label">{label}</span>
                  <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                    {Math.round(level * 100)}%
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                  <div
                    className="h-full bg-[var(--route)] transition-[width] duration-500"
                    style={{ width: `${Math.min(100, level * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
          {(
            [
              ["load", "Combustion load"],
              ["overrun", "Overrun crackle"],
              ["whine", "Gearbox whine"],
              ["engineBrake", "Engine braking"],
            ] as const
          ).map(([key, label]) => {
            const level = ctx.telemetry?.drivetrain?.[key] ?? 0;
            return (
              <div key={key}>
                <div className="flex items-center justify-between">
                  <span className="label">{label}</span>
                  <span className="font-mono text-[0.66rem] text-[var(--amber-soft)]">
                    {Math.round(level * 100)}%
                  </span>
                </div>
                <div className="mt-1.5 h-[3px] w-full bg-[rgba(255,224,182,0.12)]">
                  <div
                    className="h-full bg-[var(--amber)] transition-[width] duration-300"
                    style={{ width: `${Math.min(100, level * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <p className="label mb-2">Audio mixer</p>
        <div className="panel space-y-3 px-3.5 py-3">
          {(
            [
              ["master", "Master"],
              ["engine", "Engine & exhaust"],
              ["road", "Road & tyres"],
              ["foley", "Horn & cockpit"],
              ["environment", "Weather & ambience"],
              ["media", "In-car media"],
            ] as const
          ).map(([key, label]) => (
            <div key={key}>
              <div className="flex items-center justify-between">
                <span className="label">{label}</span>
                <span className="font-mono text-[0.68rem] text-[var(--amber-soft)]">
                  {Math.round(a[key] * 100)}%
                </span>
              </div>
              <div className="mt-2">{slider(a[key], 0, 1, 0.01, (v) => ctx.setAudio({ ...a, [key]: v }))}</div>
            </div>
          ))}
          <button
            className={`btn w-full ${a.muted ? "btn-primary" : ""}`}
            onClick={() => ctx.setAudio({ ...a, muted: !a.muted })}
          >
            {a.muted ? "Muted" : "Mute all"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

export default function Phone({ ctx }: { ctx: PhoneContext }) {
  const [now, setNow] = useState(() => new Date());
  const screenRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const visible = ctx.open || ctx.mounted;
  const docked = !ctx.open && ctx.mounted;

  return (
    <div
      className="pointer-events-auto fixed right-[2.2vw] bottom-[3vh] z-30 transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
      style={{
        transform: visible ? (docked ? "translateY(0) scale(0.68)" : "translateY(0) scale(1)") : "translateY(120%) scale(0.96)",
        opacity: visible ? 1 : 0,
        transformOrigin: "bottom right",
      }}
      aria-hidden={!visible}
    >
      <div className="relative h-[min(72vh,700px)] w-[min(92vw,348px)] rounded-[38px] border-[9px] border-[#090c0b] bg-[#0b0f0e] shadow-[0_40px_90px_rgba(0,0,0,0.65),inset_0_0_0_1px_rgba(255,224,182,0.09)]">
        <div className="absolute top-[9px] left-1/2 z-10 h-[18px] w-[86px] -translate-x-1/2 rounded-full bg-[#090c0b]" />
        <div ref={screenRef} className="flex h-full w-full flex-col overflow-hidden rounded-[29px] bg-[var(--vinyl)]">
          {/* status bar */}
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <span className="font-mono text-[0.68rem] text-[var(--amber-soft)]">
              {ctx.telemetry?.clock ??
                `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`}
            </span>
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <IconSignal size={13} />
              <span className="font-mono text-[0.6rem] tracking-[0.14em]">5G</span>
              <span className="ml-1 flex h-[9px] w-[18px] items-center border border-[var(--muted)] p-[1.5px]">
                <span className="h-full w-[68%] bg-[var(--amber)]" />
              </span>
            </div>
          </div>

          {/* screen */}
          <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-3">
            {ctx.activeApp === "ridelink" && <RideLinkApp ctx={ctx} />}
            {ctx.activeApp === "carsync" && <CarSyncApp ctx={ctx} />}
            {ctx.activeApp === "navmap" && <NavMapApp ctx={ctx} />}
            {ctx.activeApp === "snapcam" && <SnapCamApp ctx={ctx} />}
            {ctx.activeApp === "automate" && <AutoMateApp ctx={ctx} />}
            {ctx.activeApp === "settings" && <SettingsApp ctx={ctx} />}
          </div>

          {/* dock */}
          <div className="border-t border-[var(--rule)] bg-[var(--vinyl-2)] px-3 pt-2.5 pb-3">
            <div className="flex items-center justify-between gap-1">
              {APPS.map((app) => {
                const active = ctx.activeApp === app.id;
                return (
                  <button
                    key={app.id}
                    onClick={() => ctx.setActiveApp(app.id)}
                    className={`flex flex-1 flex-col items-center gap-1.5 rounded-md px-1 py-1.5 transition-colors ${
                      active ? "bg-[rgba(255,178,92,0.14)] text-[var(--amber)]" : "text-[var(--muted)] hover:text-[var(--paper)]"
                    }`}
                    aria-label={
                      app.id === "ridelink" && ctx.reactionFeed.unread > 0
                        ? `${app.label}, ${ctx.reactionFeed.unread} new world reactions`
                        : app.label
                    }
                  >
                    <span className="relative">
                      {app.icon({ size: 17 })}
                      {app.id === "ridelink" && ctx.reactionFeed.unread > 0 && (
                        <span
                          aria-hidden="true"
                          className="font-mono absolute -top-2 -right-3 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--amber)] px-0.5 text-[0.5rem] font-bold text-[var(--vinyl)]"
                        >
                          {ctx.reactionFeed.unread > 9 ? "9+" : ctx.reactionFeed.unread}
                        </span>
                      )}
                    </span>
                    <span className="text-[0.52rem] tracking-[0.12em] uppercase">{app.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="mt-2.5 flex items-center justify-between">
              <button className="label hover:text-[var(--amber-soft)]" onClick={ctx.onMount}>
                {ctx.mounted ? "unmount" : "mount on dash"}
              </button>
              <button className="label hover:text-[var(--amber-soft)]" onClick={ctx.onClose}>
                lower phone
              </button>
              <MeridianMark size={16} className="text-[var(--rule)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
