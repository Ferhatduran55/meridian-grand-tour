import type {
  AudioMixerSettings,
  GraphicsSettingsState,
  SimulationSettingsState,
} from "@/contracts";
import { EventBus } from "@/core/EventBus";

const DEFAULT_GRAPHICS: GraphicsSettingsState = {
  streamingRadiusMeters: 3000,
  dpr: 1.5,
  shadowQuality: "high",
  foliageDensity: 0.85,
};

const DEFAULT_AUDIO_MIXER: AudioMixerSettings = {
  master: 0.85,
  engine: 0.85,
  road: 0.8,
  foley: 0.8,
  environment: 0.75,
  media: 0.7,
  muted: false,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Reactive Graphics (1-8 km streaming radius, DPR, shadow quality, foliage)
 * and Audio Mixer (master, engine, road, foley, environment, media) store.
 */
export class SettingsStore {
  private state: SimulationSettingsState;
  private subscribers = new Set<(state: SimulationSettingsState) => void>();

  constructor(initial?: Partial<SimulationSettingsState>) {
    this.state = {
      graphics: { ...DEFAULT_GRAPHICS, ...initial?.graphics },
      audio: { ...DEFAULT_AUDIO_MIXER, ...initial?.audio },
    };
  }

  getState(): SimulationSettingsState {
    return {
      graphics: { ...this.state.graphics },
      audio: { ...this.state.audio },
    };
  }

  updateGraphics(patch: Partial<GraphicsSettingsState>): void {
    const next: GraphicsSettingsState = {
      ...this.state.graphics,
      ...patch,
    };
    next.streamingRadiusMeters = clamp(next.streamingRadiusMeters, 1000, 8000);
    next.dpr = clamp(next.dpr, 0.5, 2.0);
    next.foliageDensity = clamp(next.foliageDensity, 0, 1);

    this.state = { ...this.state, graphics: next };
    this.notify();
  }

  updateAudio(patch: Partial<AudioMixerSettings>): void {
    const next: AudioMixerSettings = {
      ...this.state.audio,
      ...patch,
    };
    next.master = clamp(next.master, 0, 1);
    next.engine = clamp(next.engine, 0, 1);
    next.road = clamp(next.road, 0, 1);
    next.foley = clamp(next.foley, 0, 1);
    next.environment = clamp(next.environment, 0, 1);
    next.media = clamp(next.media, 0, 1);
    next.muted = Boolean(next.muted);

    this.state = { ...this.state, audio: next };
    this.notify();
  }

  subscribe(listener: (state: SimulationSettingsState) => void): () => void {
    this.subscribers.add(listener);
    listener(this.getState());
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = this.getState();
    for (const listener of this.subscribers) {
      listener(snapshot);
    }
    EventBus.emit("settings:changed", snapshot);
  }
}

export const globalSettingsStore = new SettingsStore();
