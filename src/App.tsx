"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AvatarConfig,
  CarSyncState,
  TrafficLaneSpline,
  VehicleArchetypeId,
  VehicleTelemetry,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";
import {
  SimulationHost,
  type HostCameraMode,
  type HostPerformanceSnapshot,
} from "@/core/SimulationHost";
import { PhoneOS } from "@/cartridges/phone/PhoneOS";
import { MultiplayerClient } from "@/cartridges/network/MultiplayerClient";
import Studio from "@/components/Studio";
import Hud from "@/components/Hud";
import { PLACES, type AtmospherePreset, type Place } from "@/lib/types";

const INITIAL_AVATAR: AvatarConfig = {
  id: "local-driver",
  gender: "androgynous",
  skinTone: "#D9A47E",
  eyeColor: "#2B3A4A",
  hairstyle: "short",
  hairColor: "#231B16",
  facialHair: "none",
  glasses: "none",
  hat: "none",
  outfit: "jacket",
  outfitColor: "#6E6A50",
};

/**
 * Unified MERIDIAN // Grand Tour Host.
 * Connects the v1 Studio & Driving HUD with the v2 SimulationHost,
 * GLB vehicle pipeline, 4-wheel Rapier3D suspension, 360° camera,
 * live vector minimap, and CSS3D / 3rd-person docked PhoneOS.
 */
export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const phoneMountRef = useRef<HTMLDivElement>(null);
  const infotainmentMountRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<SimulationHost | null>(null);
  const netRef = useRef<MultiplayerClient | null>(null);

  const [studioOpen, setStudioOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [driverHandle, setDriverHandle] = useState("Meridian Driver");
  const [driverAge, setDriverAge] = useState(28);
  const [driverPronouns, setDriverPronouns] = useState("they/them");
  const [avatar, setAvatar] = useState<AvatarConfig>(INITIAL_AVATAR);
  const [archetype, setArchetype] = useState<VehicleArchetypeId>("sedan");
  const [paintHex, setPaintHex] = useState("#E8873A");
  const [atmosphere, setAtmosphere] = useState<AtmospherePreset>("golden-hour");
  const [selectedPlace, setSelectedPlace] = useState<Place>(PLACES[7]);

  const [telemetry, setTelemetry] = useState<VehicleTelemetry | null>(null);
  const [carSync, setCarSync] = useState<CarSyncState | null>(null);
  // YouTube `start` offset frozen at cast time — reading the network ref during render is banned.
  const [carSyncStartSec, setCarSyncStartSec] = useState(0);
  const [cameraMode, setCameraMode] = useState<HostCameraMode>("chase");
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneMounted, setPhoneMounted] = useState(true);
  const [headlightsOn, setHeadlightsOn] = useState(true);
  const [hazardsOn, setHazardsOn] = useState(false);
  const [perf, setPerf] = useState<HostPerformanceSnapshot>({
    fps: 60,
    frameMs: 16.7,
    activeChunks: 0,
    activeMirror: "Probing Overpass...",
    latencyMs: 0,
    tripKm: 0,
    fuelFraction: 0.84,
  });

  useEffect(() => {
    const container = containerRef.current;
    const phoneEl = phoneMountRef.current;
    const infoEl = infotainmentMountRef.current;
    if (!container || !phoneEl || !infoEl) return;

    const host = new SimulationHost({
      container,
      phoneElement: phoneEl,
      infotainmentElement: infoEl,
      initialCoord: {
        lat: PLACES[7].latitude,
        lon: PLACES[7].longitude,
        altitudeM: PLACES[7].elevation ?? 42,
      },
      archetype: "sedan",
      paintHex: "#E8873A",
      avatarConfig: INITIAL_AVATAR,
      atmosphere: "golden-hour",
      onToggleStudio: () => {
        setStudioOpen((prev) => {
          const next = !prev;
          host.setStudioOpen(next);
          if (next) setSettingsOpen(false);
          return next;
        });
      },
      onToggleSettings: () => {
        setSettingsOpen((prev) => !prev);
      },
      onCameraModeChange: (mode) => {
        setCameraMode(mode);
      },
    });
    hostRef.current = host;

    const net = new MultiplayerClient({
      peerId: `driver-${Math.random().toString(36).slice(2, 8)}`,
      displayName: "Meridian Driver",
    });
    netRef.current = net;

    host.start().catch((err) => console.error("SimulationHost start failed:", err));

    const unsubTel = EventBus.on("telemetry:update", (t) => {
      setTelemetry({ ...t });
      setHeadlightsOn(t.headlights);
      setHazardsOn(t.turnSignal === "hazard");
    });
    const unsubSync = EventBus.on("carsync:update", (c) => {
      setCarSync(c);
      setCarSyncStartSec(Math.floor(net.getDriftCorrectedSeconds()));
    });
    const unsubPhone = EventBus.on("phone:toggle", ({ open, mounted }) => {
      setPhoneOpen(open);
      setPhoneMounted(mounted);
    });

    const perfTimer = window.setInterval(() => {
      setPerf(host.getPerformanceSnapshot());
    }, 250);

    return () => {
      window.clearInterval(perfTimer);
      unsubTel();
      unsubSync();
      unsubPhone();
      net.dispose();
      host.dispose();
      hostRef.current = null;
      netRef.current = null;
    };
  }, []);

  const getRoadLanes = useCallback((): TrafficLaneSpline[] => {
    return hostRef.current?.getLoadedRoadLanes() ?? [];
  }, []);

  const getBuildings = useCallback(
    (): Array<{ minX: number; minZ: number; maxX: number; maxZ: number }> => {
      return hostRef.current?.getLoadedBuildings() ?? [];
    },
    [],
  );

  const handleIgnition = useCallback(async (place: Place) => {
    setSelectedPlace(place);
    setStudioOpen(false);
    hostRef.current?.setStudioOpen(false);
    await hostRef.current?.teleportTo({
      lat: place.latitude,
      lon: place.longitude,
      altitudeM: place.elevation ?? 42,
    });
  }, []);

  const renderPhoneOS = () => (
    <PhoneOS
      getRoadLanes={getRoadLanes}
      getBuildings={getBuildings}
      onTeleport={(coord) => {
        void hostRef.current?.teleportTo(coord);
      }}
      onCapturePhoto={() => {
        const dataUrl = hostRef.current?.captureSnapshot();
        if (dataUrl) {
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = `meridian-snap-${Date.now()}.png`;
          a.click();
        }
      }}
      onCastYoutube={(videoId, title, playing) => {
        netRef.current?.castCarSync(videoId || null, title, playing, 0);
      }}
      onToggleRoomPrivacy={(isPublic) => {
        netRef.current?.setRoomPrivacy(isPublic);
      }}
      onAcceptHitchhike={(requestId) => {
        netRef.current?.acceptHitchhike(requestId);
      }}
      onDeclineHitchhike={(requestId) => {
        netRef.current?.declineHitchhike(requestId);
      }}
    />
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black text-white">
      {/* 3D WebGL + CSS3D Viewport */}
      <div ref={containerRef} className="absolute inset-0" />

      {/* v1 MERIDIAN // GRAND TOUR Studio */}
      {studioOpen && (
        <Studio
          driverHandle={driverHandle}
          driverAge={driverAge}
          driverPronouns={driverPronouns}
          avatar={avatar}
          archetype={archetype}
          paintHex={paintHex}
          atmosphere={atmosphere}
          selectedPlace={selectedPlace}
          onDriverMetaChange={(patch) => {
            if (patch.handle !== undefined) setDriverHandle(patch.handle);
            if (patch.age !== undefined) setDriverAge(patch.age);
            if (patch.pronouns !== undefined) setDriverPronouns(patch.pronouns);
          }}
          onAvatarChange={(nextAvatar) => {
            setAvatar(nextAvatar);
            hostRef.current?.setDriverAvatar(nextAvatar);
          }}
          onVehicleChange={(nextArchetype) => {
            setArchetype(nextArchetype);
            void hostRef.current?.setVehicleArchetype(nextArchetype, paintHex);
          }}
          onPaintChange={(hex) => {
            setPaintHex(hex);
            hostRef.current?.setPaintColor(hex);
          }}
          onAtmosphereChange={(preset) => {
            setAtmosphere(preset);
            hostRef.current?.setAtmosphere(preset);
          }}
          onSelectPlace={(p) => setSelectedPlace(p)}
          onStart={(p) => {
            void handleIgnition(p);
          }}
        />
      )}

      {/* v1 MERIDIAN Driving HUD + Graphics Settings Drawer */}
      {!studioOpen && (
        <Hud
          telemetry={telemetry}
          perf={perf}
          driverHandle={driverHandle}
          cameraMode={cameraMode}
          atmosphere={atmosphere}
          place={selectedPlace}
          phoneOpen={phoneOpen}
          phoneMounted={phoneMounted}
          headlightsOn={headlightsOn}
          hazardsOn={hazardsOn}
          settingsOpen={settingsOpen}
          getRoadLanes={getRoadLanes}
          getBuildings={getBuildings}
          onCycleCamera={() => {
            if (hostRef.current) setCameraMode(hostRef.current.cycleCameraMode());
          }}
          onTogglePhone={() => {
            hostRef.current?.togglePhone();
          }}
          onToggleMount={() => {
            hostRef.current?.togglePhoneMount();
          }}
          onToggleLights={() => {
            if (hostRef.current) setHeadlightsOn(hostRef.current.toggleHeadlights());
          }}
          onToggleHazards={() => {
            if (hostRef.current) setHazardsOn(hostRef.current.toggleHazards());
          }}
          onToggleSettings={() => setSettingsOpen((prev) => !prev)}
          onHornStart={() => hostRef.current?.triggerHorn(true)}
          onHornEnd={() => hostRef.current?.triggerHorn(false)}
          onOpenStudio={() => {
            setStudioOpen(true);
            setSettingsOpen(false);
            hostRef.current?.setStudioOpen(true);
          }}
        />
      )}

      {/* 3rd-Person Right-Side Docked PhoneOS when TAB is active in Chase Camera */}
      {!studioOpen && phoneOpen && cameraMode === "chase" && (
        <div className="pointer-events-auto absolute right-6 bottom-20 z-30 origin-bottom-right scale-[0.82] drop-shadow-2xl">
          {renderPhoneOS()}
        </div>
      )}

      {/* Off-DOM CSS3D Containers for Cockpit 3D Phone & Infotainment */}
      <div className="hidden">
        <div ref={phoneMountRef} className="pointer-events-none">
          {renderPhoneOS()}
        </div>

        {/* Center-Console Infotainment Screen (CarSync YouTube) */}
        <div
          ref={infotainmentMountRef}
          className="pointer-events-none flex h-[360px] w-[640px] flex-col items-center justify-center rounded-2xl border-2 border-zinc-700 bg-zinc-950 text-white"
        >
          {carSync?.videoId ? (
            <iframe
              className="h-full w-full rounded-2xl"
              src={`https://www.youtube.com/embed/${encodeURIComponent(carSync.videoId)}?autoplay=${carSync.playing ? 1 : 0}&start=${carSyncStartSec}`}
              title="CarSync Infotainment"
              allow="autoplay; encrypted-media"
            />
          ) : (
            <div className="text-center">
              <div className="text-lg font-bold tracking-wider text-amber-400">CARSYNC INFOTAINMENT</div>
              <div className="mt-1 text-xs text-zinc-400">Cast a YouTube ID from PhoneOS → CarSync</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
