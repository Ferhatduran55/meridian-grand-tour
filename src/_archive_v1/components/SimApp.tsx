"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Hud from "@/components/Hud";
import Phone, { type AppId, type PhoneContext } from "@/components/Phone";
import type { SocketStatusBadge } from "@/components/Hud";
import Studio from "@/components/Studio";
import TouchControls from "@/components/TouchControls";
import {
  DEFAULT_IDENTITY,
  loadIdentity,
  postAction,
  saveIdentity,
  useLobby,
  useMediaSync,
  useProfiles,
  useRoadbook,
  useTrips,
  type LobbyNotice,
  type LocalIdentity,
} from "@/lib/client";
import { SimulationEngine, type Hotkey, type SimTelemetry } from "@/lib/sim/engine";
import {
  clampTuning,
  DEFAULT_AUDIO,
  DEFAULT_TUNING,
  EMOTES,
  GRAPHICS_PRESETS,
  PLACES,
  SEAT_LABELS,
  VEHICLES,
  type AudioSettings,
  type GraphicsSettings,
  type LobbyState,
  type Place,
  type TuningSetup,
} from "@/lib/types";
import { FRESH_WEAR } from "@/lib/wear";
import {
  ACTION_LABELS,
  colourBlindPalette,
  DEFAULT_BINDINGS,
  remap,
  type AccessibilitySettings,
  type InputAction,
} from "@/lib/accessibility";
import { composeTripCard } from "@/lib/sim/tripcard";
import { DEFAULT_BUDGET_BYTES, throttleFor } from "@/lib/transport";
import {
  dynamicsSummary,
  formatDynamics,
  toCsv,
  type DynamicsSummary,
  type TelemetrySample,
} from "@/lib/telemetryreport";
import { reactionLabel, statusMessage, waveReply } from "@/lib/social";
import { annotate } from "@/lib/annotations";
import { formatReplayClock, downsample } from "@/lib/replay";
import { mechanicalSympathy, type StyleReport } from "@/lib/drivingstyle";
import { useReactionFeed } from "@/lib/reactions-client";
import { NetworkClient, type NetworkStatus } from "@/lib/net/NetworkClient";
import { isReactionFeedItem, type ReactionFeedItem } from "@/lib/reaction-feed";
import type { PhotoMeta } from "@/lib/journal";
import type { WeatherKey } from "@/lib/atmosphere";

const GRAPHICS_KEY = "meridian.graphics.v1";
const AUDIO_KEY = "meridian.audio.v1";

export default function SimApp({ initialState }: { initialState: LobbyState }) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<SimulationEngine | null>(null);
  const originRef = useRef<Place>(PLACES[7]);
  const prevCameraRef = useRef<"chase" | "cockpit" | "passenger" | "phone" | "infotainment">("chase");
  const playerIdRef = useRef<string | null>(null);
  const telemetryRef = useRef<SimTelemetry | null>(null);

  const [identity, setIdentity] = useState<LocalIdentity>(DEFAULT_IDENTITY);
  const [started, setStarted] = useState(false);
  const [telemetry, setTelemetry] = useState<SimTelemetry | null>(null);
  const [cameraMode, setCameraMode] = useState<"chase" | "cockpit" | "passenger" | "phone" | "infotainment">("chase");
  const cameraModeRef = useRef(cameraMode);
  const changeCameraMode = useCallback((mode: typeof cameraMode) => {
    cameraModeRef.current = mode;
    setCameraMode(mode);
  }, []);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneMounted, setPhoneMounted] = useState(false);
  const [activeApp, setActiveApp] = useState<AppId>("navmap");
  const [selectedReactionMoment, setSelectedReactionMoment] = useState<ReactionFeedItem | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [graphics, setGraphicsState] = useState<GraphicsSettings>({ ...GRAPHICS_PRESETS.high });
  const [audio, setAudioState] = useState<AudioSettings>({ ...DEFAULT_AUDIO });
  const [lights, setLights] = useState(true);
  const [hazards, setHazards] = useState(false);
  const [cabinColor, setCabinColor] = useState("#FFB25C");
  const [coarse, setCoarse] = useState(false);
  const [tuning, setTuningState] = useState<TuningSetup>(DEFAULT_TUNING);
  const tuningPost = useRef<number | null>(null);
  const [hour, setHour] = useState(18.9);
  const [weather, setWeather] = useState<WeatherKey>("clear");
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [selfie, setSelfie] = useState(false);
  const [accessibility, setAccessibilityState] = useState<AccessibilitySettings>({
    bindings: DEFAULT_BINDINGS,
    phoneMode: "toggle",
    lightsMode: "toggle",
    colourMode: "standard",
    reducedMotion: false,
  });
  const accessibilityRef = useRef(accessibility);
  const [rebinding, setRebinding] = useState<InputAction | null>(null);

  const noticeHandlerRef = useRef<(notice: LobbyNotice) => void>(() => undefined);
  const identityRef = useRef(identity);
  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  const getOrigin = useCallback(() => {
    const t = telemetryRef.current;
    return t ? { latitude: t.latitude, longitude: t.longitude } : null;
  }, []);

  const { state: liveStateFromHook, send, refresh, live } = useLobby(
    30000,
    getOrigin,
    (notice) => noticeHandlerRef.current(notice),
    (packet) => engineRef.current?.applyTick(packet),
  );
  const reactionFeed = useReactionFeed();
  const reactionReceive = reactionFeed.receive;
  const [socketStatus, setSocketStatus] = useState<NetworkStatus>({ state: "idle" });
  const networkRef = useRef<NetworkClient | null>(null);
  const [socketBaseline, setSocketBaseline] = useState<LobbyState | null>(null);
  const liveState = socketBaseline ?? liveStateFromHook;
  const lobby = liveState ?? initialState;

  const myRoom = useMemo(
    () => lobby.rooms.find((room) => room.seats.some((seat) => seat.playerId === playerId)) ?? null,
    [lobby.rooms, playerId],
  );
  const { media, refresh: refreshMedia } = useMediaSync(myRoom?.id ?? null);
  const { state: tripsState, refresh: refreshTrips } = useTrips(playerId);
  const { profiles, refresh: refreshProfiles } = useProfiles();
  const { roadbook, refresh: refreshRoadbook } = useRoadbook(playerId);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast((current) => (current === message ? null : current)), 3400);
  }, []);

  const handleNotice = useCallback(
    (notice: LobbyNotice) => {
      switch (notice.kind) {
        case "reaction":
          if (isReactionFeedItem(notice.item)) {
            reactionReceive(notice.item, notice.item.actor.id === playerIdRef.current);
          }
          break;
        case "ride-request":
          notify(`Ride request — ${notice.fromHandle}`);
          engineRef.current?.audio.notification();
          break;
        case "ride-response":
          notify(notice.accepted ? "Seat confirmed — board the vehicle" : "Ride request declined");
          engineRef.current?.audio.notification();
          break;
        case "media":
          notify(`CarSync — ${notice.title ?? "playback updated"}`);
          engineRef.current?.audio.click(660, 0.08, 0.14, "sine");
          break;
        case "honk":
          if (notice.on) {
            engineRef.current?.remoteHonk(
              String(notice.playerId),
              Number(notice.latitude),
              Number(notice.longitude),
              String(notice.vehicle) as "hatchback" | "gt" | "offroad",
            );
          }
          break;
        case "seat-change":
          notify(
            notice.handle
              ? `${notice.handle} took ${SEAT_LABELS[Number(notice.seatIndex)] ?? "a seat"}`
              : "Seat assignment updated",
          );
          break;
        case "room-closed":
          notify("A ride room closed");
          break;
      }
    },
    [notify, reactionReceive],
  );
  useEffect(() => {
    noticeHandlerRef.current = handleNotice;
  }, [handleNotice]);

  // The authoritative tick socket. It feeds the same interpolation buffer
  // the SSE path uses, so the two transports are interchangeable; SSE stays
  // as the fallback if the socket cannot be opened.
  useEffect(() => {
    if (!started) return;
    const client = new NetworkClient({
      onTick: (packet) => engineRef.current?.applyTick(packet),
      onNotice: (notice) => noticeHandlerRef.current(notice),
      onBaseline: (state) => setSocketBaseline(state),
      onGap: (missing) => {
        notify(`World stream resyncing — ${missing} frame${missing === 1 ? "" : "s"} lost`);
        void refresh();
      },
      onStatus: (status) => setSocketStatus(status),
      origin: getOrigin(),
    });
    networkRef.current = client;
    void client.connect();
    return () => {
      client.disconnect();
      networkRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  const setAccessibility = useCallback((patch: Partial<AccessibilitySettings>) => {
    const next = { ...accessibilityRef.current, ...patch };
    accessibilityRef.current = next;
    setAccessibilityState(next);
    engineRef.current?.setBindings(next.bindings);
    engineRef.current?.setReducedMotion(next.reducedMotion);
    const palette = colourBlindPalette(next.colourMode);
    if (typeof document !== "undefined") {
      const root = document.documentElement.style;
      root.setProperty("--route", palette.ok);
      root.setProperty("--amber", palette.warn);
      root.setProperty("--tail", palette.bad);
    }
    try {
      window.localStorage.setItem("meridian.a11y.v1", JSON.stringify(next));
    } catch {
      /* preferences are a convenience, not a requirement */
    }
  }, []);

  /* ---- persisted settings ------------------------------------- */
  useEffect(() => {
    try {
      const rawGraphics = window.localStorage.getItem(GRAPHICS_KEY);
      const rawAudio = window.localStorage.getItem(AUDIO_KEY);
      // These setters hydrate external preferences after the client mounts.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (rawGraphics) setGraphicsState({ ...GRAPHICS_PRESETS.high, ...JSON.parse(rawGraphics) });
      if (rawAudio) setAudioState({ ...DEFAULT_AUDIO, ...JSON.parse(rawAudio) });
    } catch {
      /* defaults are fine */
    }
    const stored = loadIdentity();
    setIdentity(stored);
    if (stored.tuning) setTuningState(clampTuning(stored.tuning));
    try {
      const savedA11y = window.localStorage.getItem("meridian.a11y.v1");
      if (savedA11y) {
        const parsed = JSON.parse(savedA11y) as Partial<AccessibilitySettings>;
        setAccessibility({ ...DEFAULT_BINDINGS, ...parsed } as unknown as Partial<AccessibilitySettings>);
      }
    } catch {
      /* defaults are fine */
    }
    if (typeof window.matchMedia === "function") {
      const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
      setCoarse(coarsePointer || window.innerWidth < 1024);
    }
  }, [setAccessibility]);

  const setGraphics = useCallback((next: GraphicsSettings) => {
    setGraphicsState(next);
    engineRef.current?.setGraphics(next);
    try {
      window.localStorage.setItem(GRAPHICS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, []);

  const setAudio = useCallback((next: AudioSettings) => {
    setAudioState(next);
    engineRef.current?.setAudioSettings(next);
    try {
      window.localStorage.setItem(AUDIO_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, []);

  /* ---- engine bootstrap --------------------------------------- */
  useEffect(() => {
    if (!canvasRef.current) return;
    const engine = new SimulationEngine(
      canvasRef.current,
      {
        onTelemetry: (t) => {
          telemetryRef.current = t;
          setTelemetry(t);
        },
        onHotkey: (key: Hotkey) => {
          switch (key) {
            case "togglePhone":
              setPhoneOpen((open) => {
                const next = !open;
                if (next) {
                  prevCameraRef.current = engineRef.current?.cycleCamera ? cameraModeRef.current : "chase";
                  engineRef.current?.setCameraMode("phone");
                } else {
                  engineRef.current?.setCameraMode(prevCameraRef.current);
                }
                engineRef.current?.setPhoneRaised(next);
                return next;
              });
              break;
            case "phoneMount":
              setPhoneMounted((mounted) => {
                const next = !mounted;
                if (next) engineRef.current?.setCameraMode("infotainment");
                return next;
              });
              break;
            case "cycleCamera": {
              const mode = engineRef.current?.cycleCamera() ?? "chase";
              changeCameraMode(mode);
              break;
            }
            case "toggleLights":
              setLights(Boolean(engineRef.current?.toggleLights()));
              break;
            case "toggleHazards":
              setHazards(Boolean(engineRef.current?.toggleHazards()));
              break;
            case "indicatorLeft":
              engineRef.current?.setIndicator(-1);
              break;
            case "indicatorRight":
              engineRef.current?.setIndicator(1);
              break;
            case "emote": {
              const id = telemetryRef.current?.ik.emote ?? 0;
              const label = EMOTES.find((emote) => emote.id === id)?.label ?? "Emote";
              notify(`${label} — sent to the cabin`);
              break;
            }
            case "pickup": {
              const result = engineRef.current?.pickUpTraveller();
              if (result) {
                notify(result.message);
                if (result.ok) engineRef.current?.audio.notification();
              }
              break;
            }
            case "dropoff": {
              const result = engineRef.current?.dropOffPassenger();
              if (result) notify(result.message);
              break;
            }
            case "refuel": {
              const result = engineRef.current?.setRefuelling(true);
              if (result) {
                notify(result.message);
                if (result.ok) engineRef.current?.audio.notification();
              }
              break;
            }
            case "refuelEnd":
              notify("Out of fuel — coast to the nearest forecourt");
              break;
            case "reset":
              engineRef.current?.teleportTo(originRef.current);
              notify("Vehicle reset to the road");
              break;
            case "horn":
            case "hornEnd": {
              const t = telemetryRef.current;
              const id = playerIdRef.current;
              if (id && t) {
                void postAction({
                  type: "honk",
                  playerId: id,
                  latitude: t.latitude,
                  longitude: t.longitude,
                  on: key === "horn",
                  vehicle: identityRef.current.vehicle,
                });
              }
              break;
            }
          }
        },
      },
      identity.avatar,
    );
    engineRef.current = engine;
    engine.setGraphics(graphics);
    engine.setAudioSettings(audio);
    engine.setAtmosphere(identity.mood);
    engine.start();
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- trip legs: started on ignition, rolled over every 2.5 km -- */
  const [leg, setLeg] = useState({
    distanceKm: 0,
    topSpeed: 0,
    movingSeconds: 0,
    lastTripKm: null as number | null,
  });
  const legRef = useRef(leg);
  const wearTicks = useRef(0);
  const samplesRef = useRef<TelemetrySample[]>([]);
  const tripStartRef = useRef<number | null>(null);
  const [dynamics, setDynamics] = useState<{ text: string; summary: DynamicsSummary } | null>(null);
  const [style, setStyle] = useState<StyleReport | null>(null);
  const playerCountRef = useRef(1);
  useEffect(() => {
    playerCountRef.current = Math.max(1, lobby.players.length);
  }, [lobby.players.length]);

  const openLeg = useCallback(() => {
    const id = playerIdRef.current;
    const t = telemetryRef.current;
    if (!id || !t) return;
    legRef.current = { distanceKm: 0, topSpeed: 0, movingSeconds: 0, lastTripKm: t.tripKm };
    setLeg(legRef.current);
    tripStartRef.current = Date.now();
    void postAction({
      type: "startLeg",
      playerId: id,
      latitude: t.latitude,
      longitude: t.longitude,
      roadName: t.roadName,
      weather: t.weather,
      vehicle: identityRef.current.vehicle,
    });
  }, []);

  const closeLeg = useCallback(
    (restart: boolean) => {
      const id = playerIdRef.current;
      const t = telemetryRef.current;
      const leg = legRef.current;
      if (!id || !t || leg.distanceKm < 0.02) {
        if (restart) openLeg();
        return;
      }
      void postAction({
        type: "endLeg",
        playerId: id,
        latitude: t.latitude,
        longitude: t.longitude,
        distanceKm: leg.distanceKm,
        topSpeedKmh: leg.topSpeed,
        avgSpeedKmh: leg.movingSeconds > 0 ? (leg.distanceKm / leg.movingSeconds) * 3600 : 0,
        movingSeconds: leg.movingSeconds,
        weather: t.weather,
        samples: downsample(
          samplesRef.current.map((sample) => ({
            t: sample.t,
            latitude: sample.latitude,
            longitude: sample.longitude,
            altitude: sample.altitude,
            heading: sample.heading,
            speedKmh: sample.speedKmh,
            gear: sample.gear,
            throttle: sample.throttle,
            brake: sample.brake,
            rpm: sample.rpm,
            gLateral: sample.gLateral,
            gLongitudinal: sample.gLongitudinal,
          })),
          120,
        ),
      });
      legRef.current = { distanceKm: 0, topSpeed: 0, movingSeconds: 0, lastTripKm: t.tripKm };
      setLeg(legRef.current);
      if (restart) openLeg();
    },
    [openLeg],
  );

  // Flush the open leg if the tab goes away mid-drive.
  useEffect(() => {
    const flush = () => {
      const id = playerIdRef.current;
      const t = telemetryRef.current;
      const leg = legRef.current;
      if (!id || !t || leg.distanceKm < 0.02) return;
      const payload = {
        type: "endLeg",
        playerId: id,
        latitude: t.latitude,
        longitude: t.longitude,
        distanceKm: leg.distanceKm,
        topSpeedKmh: leg.topSpeed,
        avgSpeedKmh: leg.movingSeconds > 0 ? (leg.distanceKm / leg.movingSeconds) * 3600 : 0,
        movingSeconds: leg.movingSeconds,
        weather: t.weather,
      };
      try {
        navigator.sendBeacon?.("/api/actions", JSON.stringify(payload));
      } catch {
        /* beacon unavailable — the leg is closed by the next ignition */
      }
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, []);

  /* ---- telemetry broadcast to the lobby ------------------------ */
  useEffect(() => {
    if (!started) return;
    let timer = 0;
    let stopped = false;
    const tick = () => {
      const id = playerIdRef.current;
      const t = telemetryRef.current;
      if (!id || !t) return;
      void postAction({
        type: "telemetry",
        playerId: id,
        telemetry: {
          latitude: t.latitude,
          longitude: t.longitude,
          altitude: t.altitude,
          heading: t.heading,
          speed: t.speedKmh,
          rpm: t.rpm,
          gear: t.gear,
          surface: t.surface,
          lights: t.lights,
          hazards: t.hazards,
          indicator: t.indicator,
          steering: t.steering,
          throttle: t.throttle,
          brake: t.brake,
          lookYaw: t.ik.lookYaw,
          lookPitch: t.ik.lookPitch,
          phoneRaised: t.ik.phoneRaised,
          grip: t.ik.grip,
          emote: t.ik.emote,
        },
      });

      // trip accounting — distance, speed and rolling leg handover
      const leg = legRef.current;
      if (leg.lastTripKm === null) leg.lastTripKm = t.tripKm;
      const delta = t.tripKm - leg.lastTripKm;
      if (delta > 0 && delta < 2) {
        leg.distanceKm += delta;
        leg.movingSeconds += 0.25;
      }
      leg.lastTripKm = t.tripKm;
      if (t.speedKmh > leg.topSpeed) leg.topSpeed = t.speedKmh;
      if (leg.distanceKm >= 2.5) closeLeg(true);
      else setLeg({ ...leg });

      // mechanical wear is persisted at a low rate — it changes slowly
      wearTicks.current += 1;
      if (wearTicks.current >= 60) {
        wearTicks.current = 0;
        void postAction({ type: "setWear", playerId: id, wear: t.wear });
        setIdentity((prev) => {
          const next = { ...prev, wear: t.wear };
          saveIdentity(next);
          return next;
        });
      }

      // dynamics recording — a rolling window of what the car is doing
      samplesRef.current.push({
        t: (Date.now() - (tripStartRef.current ?? Date.now())) / 1000,
        speedKmh: t.speedKmh,
        rpm: t.rpm,
        gear: t.gear,
        throttle: t.throttle,
        brake: t.brake,
        steering: t.steering,
        heading: t.heading,
        gLateral: t.gLateral,
        gLongitudinal: t.gLongitudinal,
        altitude: t.altitude,
        latitude: t.latitude,
        longitude: t.longitude,
        surface: t.surface,
      });
      if (samplesRef.current.length > 3000) samplesRef.current.shift();
      wearTicks.current += 0;
      if (samplesRef.current.length % 16 === 0) {
        const summary = dynamicsSummary(samplesRef.current);
        setDynamics({ text: formatDynamics(summary), summary });
        setStyle(mechanicalSympathy(samplesRef.current, telemetryRef.current?.redline ?? 6400));
      }

      // The post rate adapts to the lobby: a busy world spends the same
      // bandwidth budget at a lower tick rate instead of flooding the wire.
      const rate = throttleFor(playerCountRef.current, DEFAULT_BUDGET_BYTES);
      if (!stopped) timer = window.setTimeout(tick, Math.max(200, Math.round(1000 / rate)));
    };
    timer = window.setTimeout(tick, 250);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [started, closeLeg]);

  const lastSyncRef = useRef(0);
  useEffect(() => {
    const now = performance.now();
    if (telemetry && engineRef.current && now - lastSyncRef.current > 420) {
      lastSyncRef.current = now;
      engineRef.current.syncRemote(lobby.players.filter((p) => !p.isLocal));
    }
  }, [telemetry, lobby.players]);

  /* ---- studio selections are live on the 3D scene --------------- */
  const studioVehicle = identity.vehicle;
  const studioPaint = identity.paint;
  const studioMood = identity.mood;
  useEffect(() => {
    if (started) return;
    engineRef.current?.setVehicle(studioVehicle, studioPaint);
  }, [studioVehicle, studioPaint, started]);

  useEffect(() => {
    engineRef.current?.setAtmosphere(studioMood);
  }, [studioMood]);

  // Capture the next key when rebinding.
  useEffect(() => {
    if (!rebinding) return;
    const capture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const result = remap(accessibility.bindings, rebinding, event.code);
      setAccessibility({ bindings: result.bindings });
      notify(
        `${ACTION_LABELS[rebinding]} → ${event.code}${result.cleared ? ` (took it from ${ACTION_LABELS[result.cleared]})` : ""}`,
      );
      setRebinding(null);
    };
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [rebinding, accessibility.bindings, setAccessibility, notify]);

  // Tuning applies to the solver immediately, whatever else is happening.
  useEffect(() => {
    engineRef.current?.setTuning(tuning);
  }, [tuning]);



  /* ---- CarSync mirrors onto the dashboard screen ---------------- */
  const passengerKey = (telemetry?.passengers ?? []).map((p) => `${p.seatIndex}:${p.handle}`).join("|");
  const occupants = useMemo(
    () =>
      (myRoom?.seats ?? [])
        .slice()
        .sort((a, b) => a.seatIndex - b.seatIndex)
        .map((seat) => {
          const player = lobby.players.find((p) => p.id === seat.playerId);
          return {
            seatIndex: seat.seatIndex,
            handle: player?.handle ?? "Traveller",
            lookYaw: player?.telemetry.lookYaw ?? 0,
            phone: Boolean(player?.telemetry.phoneRaised),
            isLocal: Boolean(player?.isLocal),
            status: statusMessage({
              seatIndex: seat.seatIndex,
              pose: "seated",
              phone: Boolean(player?.telemetry.phoneRaised),
              emote: player?.telemetry.emote ?? 0,
              speedKmh: player?.telemetry.speed ?? 0,
            }),
          };
        }),
    [myRoom, lobby.players],
  );

  // Travellers picked up at the verge ride in the manifest too — one row per
  // seat, so a room-mate and a hitchhiker never claim the same seat twice.
  const cabinRows = useMemo(() => {
    const taken = new Set(occupants.map((row) => row.seatIndex));
    const riders = (telemetry?.passengers ?? [])
      .filter((passenger) => !taken.has(passenger.seatIndex))
      .map((passenger) => ({
        seatIndex: passenger.seatIndex,
        handle: passenger.handle,
        lookYaw: 0,
        phone: false,
        isLocal: false,
        status: `riding along · ${passenger.destination}`,
      }));
    return [...occupants, ...riders].sort((a, b) => a.seatIndex - b.seatIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [occupants, passengerKey]);

  // Who is in the car drives the spatial cabin audio.
  useEffect(() => {
    const push = () => {
      engineRef.current?.setCabinOccupancy(
        occupants.map((occupant) => ({
          seatIndex: occupant.seatIndex,
          speaking: !occupant.phone && occupant.seatIndex !== 0,
          phone: occupant.phone,
          volume: occupant.seatIndex === 0 ? 0.22 : 0.74,
        })),
      );
    };
    push();
    const timer = window.setInterval(push, 2000);
    return () => window.clearInterval(timer);
  }, [occupants]);

  // Wave at someone at the verge and they wave back — once every few seconds.
  const lastWaveRef = useRef(0);
  const localEmote = telemetry?.ik.emote ?? 0;
  useEffect(() => {
    if (localEmote !== 1) return;
    const distance = engineRef.current?.nearestTraveller() ?? Number.POSITIVE_INFINITY;
    const reply = waveReply(distance, true, Date.now() - lastWaveRef.current);
    if (reply.reply) {
      lastWaveRef.current = Date.now();
      engineRef.current?.pulseTraveller();
      notify("Someone at the verge waved back");
    }
  }, [localEmote, notify]);

  // A seat change slides the occupant across the cabin and swings the doors.
  const localSeat = occupants.find((occupant) => occupant.isLocal)?.seatIndex;
  useEffect(() => {
    if (localSeat === undefined) return;
    engineRef.current?.setOccupantSeat(localSeat);
    // This reports a seat change received from external room state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    notify(`Seat changed — ${SEAT_LABELS[localSeat]}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localSeat]);

  const mediaTitle = media?.title ?? null;
  const mediaPlaying = media?.playing ?? false;
  useEffect(() => {
    engineRef.current?.setMedia(mediaTitle, mediaPlaying);
  }, [mediaTitle, mediaPlaying]);

  /* ---- actions -------------------------------------------------- */
  const handleStart = useCallback(
    async (place: Place) => {
      originRef.current = place;
      saveIdentity(identity);
      engineRef.current?.setOrigin(place);
      engineRef.current?.setVehicle(identity.vehicle, identity.paint);
      engineRef.current?.setWear(identity.wear ?? FRESH_WEAR);
      engineRef.current?.setAtmosphere(identity.mood);
      engineRef.current?.setAudioSettings(audio);
      engineRef.current?.setShowroom(false);
      engineRef.current?.start({ audio: true });
      setStarted(true);

      const result = await postAction({
        type: "upsertPlayer",
        id: identity.id ?? undefined,
        handle: identity.handle,
        avatar: identity.avatar,
        vehicle: identity.vehicle,
        paint: identity.paint,
        mood: identity.mood,
        tuning: identity.tuning,
        wear: identity.wear ?? FRESH_WEAR,
        telemetry: {
          latitude: place.latitude,
          longitude: place.longitude,
          altitude: place.elevation ?? 0,
          heading: 0,
          speed: 0,
          rpm: 820,
          gear: 1,
          surface: "asphalt",
          lights: true,
          hazards: false,
        },
      });
      if (result.ok && result.state) {
        const me = result.state.players.find((p) => p.isLocal);
        if (me) {
          playerIdRef.current = me.id;
          setPlayerId(me.id);
          setIdentity((prev) => ({ ...prev, id: me.id }));
          saveIdentity({ ...identity, id: me.id });
        }
      }
      openLeg();
      await refresh();
      notify(`Ignition — ${place.road}, ${place.name}`);
    },
    [identity, audio, notify, refresh, openLeg],
  );

  const castMedia = useCallback(
    (videoId: string | null, title: string | null, playing: boolean, seconds: number) => {
      const roomId = myRoom?.id;
      if (!roomId) {
        notify("Host a ride room first — CarSync needs a cabin");
        return;
      }
      void send({ type: "setMedia", roomId, videoId, title, playing, seconds }).then(() => refreshMedia());
    },
    [myRoom, send, refreshMedia, notify],
  );

  const handleTeleport = useCallback(
    (place: Place) => {
      originRef.current = place;
      engineRef.current?.teleportTo(place);
      if (playerIdRef.current) {
        void send({
          type: "teleport",
          playerId: playerIdRef.current,
          latitude: place.latitude,
          longitude: place.longitude,
        });
      }
      // a teleport ends the leg — the next one starts at the new origin
      closeLeg(false);
      window.setTimeout(() => openLeg(), 320);
      notify(`Teleported to ${place.name} — ${place.road}`);
    },
    [send, notify, closeLeg, openLeg],
  );

  // The chip reports the transport actually in use: the tick socket when it is
  // open, SSE when the socket degraded, and offline when neither is alive.
  const socketBadge: SocketStatusBadge = useMemo(() => {
    if (socketStatus.state === "open") {
      return {
        transport: "socket",
        label: `Live · tick socket · #${socketStatus.seq}`,
        healthy: true,
      };
    }
    if (socketStatus.state === "connecting") {
      return { transport: "socket", label: "Connecting · tick socket", healthy: false };
    }
    if (live) return { transport: "sse", label: "Live · sse fallback", healthy: true };
    return { transport: "offline", label: "Offline · local only", healthy: false };
  }, [socketStatus, live]);

  const phoneContext: PhoneContext = {
    open: phoneOpen,
    mounted: phoneMounted,
    activeApp,
    setActiveApp,
    reactionFeed,
    reactionLive: live,
    selectedReactionMoment,
    openReactionMoment: (item) => {
      if (item.target.type === "photo") {
        setSelectedReactionMoment(item);
        setActiveApp("snapcam");
      } else {
        setActiveApp("ridelink");
        window.setTimeout(() => {
          document.getElementById("ride-roadbook")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 30);
      }
    },
    dismissReactionMoment: () => setSelectedReactionMoment(null),
    onClose: () => {
      setPhoneOpen(false);
      engineRef.current?.setPhoneRaised(false);
      engineRef.current?.setCameraMode(prevCameraRef.current);
    },
    onMount: () => {
      setPhoneMounted((mounted) => !mounted);
      engineRef.current?.setPhoneRaised(false);
    },
    telemetry,
    identity,
    lobby,
    send: async (action) => {
      await send(action);
    },
    myRoomId: myRoom?.id ?? null,
    media: media ?? (myRoom ? { videoId: myRoom.mediaVideoId, title: myRoom.mediaTitle, playing: myRoom.mediaPlaying, seconds: myRoom.mediaBaseSeconds } : null),
    castMedia,
    onTeleport: handleTeleport,
    onCapture: () => engineRef.current?.captureFrame() ?? null,
    onCaptureCard: async () => {
      const frame = engineRef.current?.captureFrame() ?? null;
      if (!frame) return null;
      const t = telemetryRef.current;
      const meta: PhotoMeta = {
        route: t?.roadName ?? "Uncharted road",
        distanceKm: legRef.current.distanceKm || (t?.tripKm ?? 0),
        topSpeedKmh: legRef.current.topSpeed || (t?.speedKmh ?? 0),
        weather: t?.weather ?? "Clear",
        clock: t?.clock ?? "--:--",
        latitude: t?.latitude ?? 0,
        longitude: t?.longitude ?? 0,
        driver: identityRef.current.handle,
        vehicle: VEHICLES[identityRef.current.vehicle].model,
        camera: selfie ? "Cabin selfie" : "Chase",
        mood: identityRef.current.mood,
      };
      const card = await composeTripCard({ frame, meta });
      await send({
        type: "addPhoto",
        title: meta.route,
        src: card,
        latitude: meta.latitude,
        longitude: meta.longitude,
        mood: meta.mood,
        meta,
      });
      return card;
    },
    selfie,
    setSelfie: (on: boolean) => {
      setSelfie(on);
      engineRef.current?.setCameraMode(on ? "passenger" : "chase");
    },
    graphics,
    setGraphics,
    audio,
    setAudio,
    notify,
    onEmote: (id: number) => {
      engineRef.current?.setEmote(id);
    },
    trips: tripsState,
    refreshTrips,
    watchReplay: (legId: string) => {
      void fetch(`/api/replay?legId=${encodeURIComponent(legId)}`, { cache: "no-store" })
        .then((res) => res.json())
        .then(
          (data: {
            ok: boolean;
            source: string;
            duration: number;
            replay?: {
              t: number;
              latitude: number;
              longitude: number;
              altitude: number;
              heading: number;
              speedKmh: number;
              gear: number;
            }[];
          }) => {
            if (!data.ok || !data.replay || data.replay.length < 2) {
              notify("No replay stored for that leg");
              return;
            }
            engineRef.current?.setReplay(data.replay, 1);
            notify(`Ghost on the road · ${formatReplayClock(data.duration)} of telemetry`);
          },
        )
        .catch(() => notify("Replay unavailable"));
    },
    annotate: (targetType, targetId, note) => {
      const id = playerIdRef.current;
      if (!id) {
        notify("Ignite the car first — then your notes are yours");
        return;
      }
      const result = annotate({ targetType, targetId, note, author: identityRef.current.handle }, new Date());
      if (!result.ok) {
        notify(result.error);
        return;
      }
      void send({
        type: "annotate",
        playerId: id,
        targetType,
        targetId,
        note: result.annotation.note,
        author: result.annotation.author,
      }).then(() => {
        notify(result.annotation.tags.length ? `Noted · ${result.annotation.tags.map((t) => `#${t}`).join(" ")}` : "Noted");
        void refreshRoadbook();
      });
    },
    react: (targetType, targetId, kind) => {
      const id = playerIdRef.current;
      if (!id) {
        notify("Ignite the car first — then your reactions count");
        return;
      }
      void postAction({ type: "react", playerId: id, targetType, targetId, kind })
        .then((result) => {
          if (!result.ok) {
            notify(result.error);
            return;
          }
          if (result.reaction) reactionFeed.receive(result.reaction, true);
          notify(`${reactionLabel(kind)} — shared with the world`);
        })
        .catch(() => notify("Could not reach the world feed. Try again."));
    },
    accessibility,
    setAccessibility,
    rebinding,
    setRebinding,
    dynamics,
    style,
    downloadDynamics: () => {
      const samples = samplesRef.current;
      if (samples.length < 2) {
        notify("Not enough telemetry yet — drive a little first");
        return;
      }
      const csv = toCsv(samples);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "meridian-dynamics.csv";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      notify(`Telemetry exported · ${samples.length} samples`);
    },
    roadbook,
    copyRoadbook: () => {
      const text = roadbook?.text ?? "";
      if (!text) {
        notify("Nothing to share yet — drive a leg first");
        return;
      }
      void navigator.clipboard
        ?.writeText(text)
        .then(() => notify("Roadbook copied to the clipboard"))
        .catch(() => notify("Copy blocked — try downloading instead"));
    },
    downloadRoadbook: () => {
      const href = `/api/roadbook?format=text${playerId ? `&playerId=${encodeURIComponent(playerId)}` : ""}`;
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "meridian-roadbook.txt";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      notify("Roadbook downloaded");
      void refreshRoadbook();
    },
    profiles,
    saveProfile: (name: string) => {
      const t = telemetryRef.current;
      const current = identityRef.current;
      void postAction({
        type: "saveProfile",
        name,
        handle: current.handle,
        avatar: current.avatar,
        vehicle: current.vehicle,
        paint: current.paint,
        mood: current.mood,
        tuning: current.tuning ?? DEFAULT_TUNING,
        wear: t?.wear ?? FRESH_WEAR,
        homeLatitude: t?.latitude ?? 0,
        homeLongitude: t?.longitude ?? 0,
      }).then(() => {
        void refreshProfiles();
        notify(`Profile “${name}” saved`);
      });
    },
    switchProfile: (id: string) => {
      const profile = profiles.find((entry) => entry.id === id);
      if (!profile) return;
      const next: LocalIdentity = {
        ...identityRef.current,
        id: playerIdRef.current,
        handle: profile.handle,
        avatar: profile.avatar,
        vehicle: profile.vehicle,
        paint: profile.paint,
        mood: profile.mood,
        tuning: profile.tuning,
        wear: profile.wear,
      };
      setIdentity(next);
      saveIdentity(next);
      engineRef.current?.setVehicle(profile.vehicle, profile.paint);
      engineRef.current?.setTuning(profile.tuning);
      engineRef.current?.setWear(profile.wear);
      engineRef.current?.setAtmosphere(profile.mood, 4);
      engineRef.current?.teleportTo({
        latitude: profile.homeLatitude,
        longitude: profile.homeLongitude,
      });
      notify(`Switched to ${profile.name} · ${profile.handle}`);
    },
    deleteProfile: (id: string) => {
      void postAction({ type: "deleteProfile", id }).then(() => void refreshProfiles());
    },
    wear: telemetry?.wear ?? FRESH_WEAR,
    serviceVehicle: () => {
      engineRef.current?.setWear(FRESH_WEAR);
      const id = playerIdRef.current;
      if (id) void postAction({ type: "serviceVehicle", playerId: id });
      setIdentity((prev) => {
        const next = { ...prev, wear: { ...FRESH_WEAR } };
        saveIdentity(next);
        return next;
      });
      notify("Workshop — the car is back to fresh");
      void refreshTrips();
    },
    hour,
    weather,
    setConditions: (nextHour: number, nextWeather: WeatherKey) => {
      setHour(nextHour);
      setWeather(nextWeather);
      engineRef.current?.setConditions(nextHour, nextWeather, 3.5);
    },
    syncSky: () => {
      void fetch("/api/weather", { cache: "no-store" })
        .then((res) => res.json())
        .then((data: { ok: boolean; hour: number; weather: WeatherKey }) => {
          if (!data.ok) return;
          setHour(data.hour);
          setWeather(data.weather);
          engineRef.current?.setConditions(data.hour, data.weather, 8);
          notify(`Shared sky — ${data.weather} at ${Math.floor(data.hour)}:00`);
        })
        .catch(() => notify("Shared sky unavailable"));
    },
    tuning,
    setTuning: (patch: Partial<TuningSetup>) => {
      setTuningState((current) => {
        const next = clampTuning({ ...current, ...patch });
        engineRef.current?.setTuning(next);
        saveIdentity({ ...identityRef.current, tuning: next });
        if (tuningPost.current) window.clearTimeout(tuningPost.current);
        tuningPost.current = window.setTimeout(() => {
          const id = playerIdRef.current;
          if (id) void postAction({ type: "setTuning", playerId: id, tuning: next });
        }, 500);
        return next;
      });
    },
    sim: {
      toggleLights: () => {
        setLights(Boolean(engineRef.current?.toggleLights()));
      },
      toggleHazards: () => {
        setHazards(Boolean(engineRef.current?.toggleHazards()));
      },
      setIndicator: (mode: number) => engineRef.current?.setIndicator(mode),
      setCabinLight: (hex: string) => {
        setCabinColor(hex);
        engineRef.current?.setCabinLight(hex);
      },
      setRideHeight: (scale: number) => engineRef.current?.setRideHeight(scale),
      honk: (down: boolean) => engineRef.current?.honk(down),
      lights,
      hazards,
      cabinColor,
    },
  };

  return (
    <main className="grain vignette relative h-screen w-screen overflow-hidden bg-[var(--vinyl)]">
      <div ref={canvasRef} className="absolute inset-0" />

      {started && (
        <Hud
          telemetry={telemetry}
          identity={identity}
          roomLabel={myRoom ? `${myRoom.name} · ${myRoom.code}` : null}
          cameraMode={cameraMode}
          onCycleCamera={() => {
            const mode = engineRef.current?.cycleCamera() ?? "chase";
            changeCameraMode(mode);
          }}
           live={live}
           socket={socketBadge}
           unreadReactions={reactionFeed.unread}
           onOpenReactions={() => {
             setActiveApp("ridelink");
             if (!phoneOpen) prevCameraRef.current = cameraModeRef.current;
             setPhoneOpen(true);
             engineRef.current?.setCameraMode("phone");
             engineRef.current?.setPhoneRaised(true);
             reactionFeed.markRead();
           }}
          occupants={cabinRows}
          leg={leg}
          onPickup={() => {
            const result = engineRef.current?.pickUpTraveller();
            if (result) {
              notify(result.message);
              if (result.ok) engineRef.current?.audio.notification();
            }
          }}
          onRefuel={() => {
            const result = engineRef.current?.setRefuelling(true);
            if (result) {
              notify(result.message);
              if (result.ok) engineRef.current?.audio.notification();
            }
          }}
           onOpenPhone={() => {
            setPhoneOpen((open) => {
              const next = !open;
              if (next) {
                prevCameraRef.current = cameraModeRef.current;
                engineRef.current?.setCameraMode("phone");
              } else {
                engineRef.current?.setCameraMode(prevCameraRef.current);
              }
              engineRef.current?.setPhoneRaised(next);
              return next;
            });
          }}
          phoneOpen={phoneOpen}
        />
      )}

      {started && coarse && (
        <TouchControls
          onInput={(partial) => engineRef.current?.setTouchInput(partial)}
          onCamera={() => {
            const mode = engineRef.current?.cycleCamera() ?? "chase";
            changeCameraMode(mode);
          }}
          onPhone={() =>
            setPhoneOpen((open) => {
              const next = !open;
              if (next) {
                prevCameraRef.current = cameraModeRef.current;
                engineRef.current?.setCameraMode("phone");
              } else {
                engineRef.current?.setCameraMode(prevCameraRef.current);
              }
              engineRef.current?.setPhoneRaised(next);
              return next;
            })
          }
          phoneOpen={phoneOpen}
          onPickup={() => {
            const result = engineRef.current?.pickUpTraveller();
            if (result) {
              notify(result.message);
              if (result.ok) engineRef.current?.audio.notification();
            }
          }}
          pickupLabel={
            telemetry?.hailing
              ? telemetry.hailing.eligible
                ? "OFFER LIFT"
                : "SLOW DOWN"
              : null
          }
        />
      )}

      {started && <Phone ctx={phoneContext} />}

      {toast && (
        <div className="animate-rise panel-amber pointer-events-none absolute top-24 left-1/2 z-40 -translate-x-1/2 px-5 py-3">
          <p className="font-mono text-[0.72rem] tracking-[0.12em] text-[var(--amber-soft)] uppercase">{toast}</p>
        </div>
      )}

      {!started && (
        <Studio
          identity={identity}
          onChange={(patch) => setIdentity((prev) => ({ ...prev, ...patch }))}
          onStart={handleStart}
        />
      )}
    </main>
  );
}
