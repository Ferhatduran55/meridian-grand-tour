"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Action,
  ActionResponse,
  AtmospherePreset,
  AvatarSpec,
  LobbyState,
  TripLeg,
  TripSummary,
  TuningSetup,
  VehicleArchetype,
  WearState,
  WorldBoardEntry,
} from "@/lib/types";
import type { TickPacket } from "@/lib/protocol";
import type { DriverProfile, ProfileSummary } from "@/lib/profiles";
import type { RoadbookSummary } from "@/lib/roadbook";

export type LocalIdentity = {
  id: string | null;
  handle: string;
  age: number;
  pronouns: string;
  avatar: AvatarSpec;
  vehicle: VehicleArchetype;
  paint: string;
  mood: AtmospherePreset;
  tuning?: TuningSetup;
  wear?: WearState;
};

const IDENTITY_KEY = "meridian.identity.v1";

export const DEFAULT_IDENTITY: LocalIdentity = {
  id: null,
  handle: "Alex Renner",
  age: 28,
  pronouns: "they/them",
  avatar: {
    name: "Alex Renner",
    age: 28,
    pronouns: "they/them",
    skin: "#E8B891",
    eyes: "#4A3728",
    hair: "crop",
    facialHair: "none",
    glasses: true,
    hat: "none",
    outfit: "canvas-parka",
  },
  vehicle: "hatchback",
  paint: "amber",
  mood: "golden-hour",
};

export function loadIdentity(): LocalIdentity {
  if (typeof window === "undefined") return DEFAULT_IDENTITY;
  try {
    const raw = window.localStorage.getItem(IDENTITY_KEY);
    if (!raw) return DEFAULT_IDENTITY;
    return { ...DEFAULT_IDENTITY, ...(JSON.parse(raw) as Partial<LocalIdentity>) };
  } catch {
    return DEFAULT_IDENTITY;
  }
}

export function saveIdentity(identity: LocalIdentity) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    /* storage unavailable — the session simply starts fresh next time */
  }
}

export async function postAction(action: Action): Promise<ActionResponse> {
  const res = await fetch("/api/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(action),
  });
  return (await res.json()) as ActionResponse;
}

export type LobbyNotice = import("@/lib/bus").ServerNotice;

export function useLobby(
  pollMs = 30000,
  getOrigin?: () => { latitude: number; longitude: number } | null,
  onNotice?: (notice: LobbyNotice) => void,
  onTick?: (packet: TickPacket) => void,
) {
  const [state, setState] = useState<LobbyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const busy = useRef(false);
  const noticeRef = useRef(onNotice);
  const tickRef = useRef(onTick);

  useEffect(() => {
    noticeRef.current = onNotice;
    tickRef.current = onTick;
  }, [onNotice, onTick]);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const origin = getOrigin?.() ?? null;
      const query = origin ? `?lat=${origin.latitude.toFixed(4)}&lon=${origin.longitude.toFixed(4)}` : "";
      const res = await fetch(`/api/lobby${query}`, { cache: "no-store" });
      const data = (await res.json()) as LobbyState;
      setState(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lobby unreachable");
    } finally {
      busy.current = false;
    }
  }, [getOrigin]);

  const send = useCallback(
    async (action: Action) => {
      const result = await postAction(action);
      if (result.ok && result.state) setState(result.state);
      else if (!result.ok) setError(result.error);
      return result;
    },
    [],
  );

  // Live stream: one SSE connection carries both the tick snapshots and
  // the broker notices; the poll below stays on as a slow fallback.
  useEffect(() => {
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;
    const origin = getOrigin?.() ?? null;
    const query = origin
      ? `?lat=${origin.latitude.toFixed(3)}&lon=${origin.longitude.toFixed(3)}`
      : "";
    let source: EventSource;
    try {
      source = new EventSource(`/api/stream${query}`);
    } catch {
      return;
    }

    const applyState = (event: MessageEvent) => {
      try {
        setState(JSON.parse(event.data) as LobbyState);
        setLive(true);
        setError(null);
      } catch {
        /* malformed frame — ignore */
      }
    };
    const applyNotice = (event: MessageEvent) => {
      try {
        noticeRef.current?.(JSON.parse(event.data) as LobbyNotice);
      } catch {
        /* malformed frame — ignore */
      }
    };

    const applyTick = (event: MessageEvent) => {
      try {
        tickRef.current?.(JSON.parse(event.data) as TickPacket);
      } catch {
        /* malformed frame — ignore */
      }
    };

    source.addEventListener("state", applyState as EventListener);
    source.addEventListener("lobby", applyState as EventListener);
    source.addEventListener("notice", applyNotice as EventListener);
    source.addEventListener("tick", applyTick as EventListener);
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);

    return () => {
      source.close();
      setLive(false);
    };
  }, [getOrigin]);

  useEffect(() => {
    // Applying a fetch result is the purpose of this polling effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);

  return { state, refresh, send, error, live };
}

export type TripsState = {
  legs: (TripLeg & { handle: string })[];
  summary: TripSummary;
  board: WorldBoardEntry[];
  totalLegs: number;
};

export function useTrips(playerId: string | null, pollMs = 20000) {
  const [state, setState] = useState<TripsState | null>(null);

  const refresh = useCallback(async () => {
    try {
      const query = playerId ? `?playerId=${encodeURIComponent(playerId)}` : "";
      const res = await fetch(`/api/trips${query}`, { cache: "no-store" });
      const data = (await res.json()) as TripsState;
      setState(data);
    } catch {
      /* the trip log is a nice-to-have — never break the drive for it */
    }
  }, [playerId]);

  useEffect(() => {
    // Applying a fetch result is the purpose of this polling effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);

  return { state, refresh };
}

export type ProfileCard = DriverProfile & { summary: ProfileSummary };

export function useProfiles(pollMs = 30000) {
  const [profiles, setProfiles] = useState<ProfileCard[]>([]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/profiles", { cache: "no-store" });
      const data = (await res.json()) as { ok: boolean; profiles?: ProfileCard[] };
      if (data.ok && data.profiles) setProfiles(data.profiles);
    } catch {
      /* profiles are optional — never break the drive for them */
    }
  }, []);

  useEffect(() => {
    // Applying a fetch result is the purpose of this polling effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);

  return { profiles, refresh };
}

export type RoadbookState = { text: string; summary: RoadbookSummary };

export function useRoadbook(playerId: string | null, pollMs = 30000) {
  const [roadbook, setRoadbook] = useState<RoadbookState | null>(null);

  const refresh = useCallback(async () => {
    try {
      const query = playerId ? `?playerId=${encodeURIComponent(playerId)}` : "";
      const res = await fetch(`/api/roadbook${query}`, { cache: "no-store" });
      const data = (await res.json()) as { ok: boolean; text?: string; summary?: RoadbookSummary };
      if (data.ok && data.text && data.summary) setRoadbook({ text: data.text, summary: data.summary });
    } catch {
      /* the roadbook is a nice-to-have — never break the drive for it */
    }
  }, [playerId]);

  useEffect(() => {
    // Applying a fetch result is the purpose of this polling effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);

  return { roadbook, refresh };
}

export function useMediaSync(roomId: string | null) {
  const [media, setMedia] = useState<{
    videoId: string | null;
    title: string | null;
    playing: boolean;
    seconds: number;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (!roomId) return;
    try {
      const res = await fetch(`/api/media?roomId=${encodeURIComponent(roomId)}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok: boolean;
        media?: {
          videoId: string | null;
          title: string | null;
          playing: boolean;
          baseSeconds: number;
          stateTimestamp: number;
          serverTimestamp: number;
        };
      };
      if (!json.ok || !json.media) return;
      const drift = json.media.playing ? (json.media.serverTimestamp - json.media.stateTimestamp) / 1000 : 0;
      setMedia({
        videoId: json.media.videoId,
        title: json.media.title,
        playing: json.media.playing,
        seconds: json.media.baseSeconds + drift,
      });
    } catch {
      /* keep the last known media state */
    }
  }, [roomId]);

  useEffect(() => {
    // Applying a fetch result is the purpose of this polling effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return { media, refresh };
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`;
}
