import type { AudioMixerSettings, VehicleArchetypeId, VehicleTelemetry } from "@/contracts";
import { EventBus } from "@/core/EventBus";
import { globalSettingsStore } from "@/core/SettingsStore";

const ARCHETYPE_TONE: Record<VehicleArchetypeId, { baseScale: number; cylinders: number }> = {
  sedan: { baseScale: 1.0, cylinders: 4 },
  suv: { baseScale: 0.86, cylinders: 6 },
  sports: { baseScale: 1.18, cylinders: 6 },
  offroad: { baseScale: 0.78, cylinders: 4 },
};

/**
 * Clean, Self-Contained Multi-Layered Web Audio Engine.
 * - Zero sound plays until `start()` is invoked after user interaction.
 * - Warm sine + triangle engine synthesis filtered through a low-pass filter
 *   (`LPF ~ 180Hz` at idle `speedKmh < 1`).
 * - Horn, reverse chime, and tire screech gains are explicitly `0` whenever inactive.
 * - Synchronized with `SettingsStore` Master Mute & per-bus mixer gains.
 */
export class VehicleAudioEngine {
  private ctx: AudioContext | null = null;
  private started = false;
  private insideCabin = false;
  private hornActive = false;
  private archetype: VehicleArchetypeId;
  private mix: AudioMixerSettings;
  private unsubscribers: (() => void)[] = [];

  private masterBus: GainNode | null = null;
  private cabinFilter: BiquadFilterNode | null = null;
  private engineBus: GainNode | null = null;
  private roadBus: GainNode | null = null;
  private foleyBus: GainNode | null = null;
  private environmentBus: GainNode | null = null;
  private mediaBus: GainNode | null = null;

  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private noiseSrc: AudioBufferSourceNode | null = null;
  private roadFilter: BiquadFilterNode | null = null;
  private roadGain: GainNode | null = null;
  private screechFilter: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;

  private hornOscA: OscillatorNode | null = null;
  private hornOscB: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;

  private reverseOsc: OscillatorNode | null = null;
  private reverseGain: GainNode | null = null;

  constructor(archetype: VehicleArchetypeId = "sedan") {
    this.archetype = archetype;
    this.mix = globalSettingsStore.getState().audio;

    this.unsubscribers.push(
      EventBus.on("telemetry:update", (t) => this.onTelemetry(t)),
      EventBus.on("vehicle:horn", ({ active }) => this.setHorn(active)),
      EventBus.on("settings:changed", (s) => {
        this.mix = { ...s.audio };
        this.applyMix();
      }),
    );
  }

  async start(): Promise<void> {
    if (typeof window === "undefined") return;
    if (this.started && this.ctx) {
      await this.ctx.resume().catch(() => undefined);
      return;
    }

    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    const ctx = new Ctor();
    this.ctx = ctx;
    await ctx.resume().catch(() => undefined);
    if (this.ctx !== ctx) return;

    this.masterBus = ctx.createGain();
    this.cabinFilter = ctx.createBiquadFilter();
    this.cabinFilter.type = "lowpass";
    this.cabinFilter.frequency.value = this.insideCabin ? 2400 : 18000;
    this.masterBus.connect(this.cabinFilter).connect(ctx.destination);

    this.engineBus = ctx.createGain();
    this.roadBus = ctx.createGain();
    this.foleyBus = ctx.createGain();
    this.environmentBus = ctx.createGain();
    this.mediaBus = ctx.createGain();

    this.engineBus.connect(this.masterBus);
    this.roadBus.connect(this.masterBus);
    this.foleyBus.connect(this.masterBus);
    this.environmentBus.connect(this.masterBus);
    this.mediaBus.connect(this.masterBus);

    // 1. Warm Engine Synthesis (Sine + Triangle Sub -> LPF)
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 180;
    this.engineFilter.Q.value = 1.2;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;

    this.oscMain = ctx.createOscillator();
    this.oscMain.type = "sine";
    this.oscMain.frequency.value = 42;

    this.oscSub = ctx.createOscillator();
    this.oscSub.type = "triangle";
    this.oscSub.frequency.value = 21;

    const subMix = ctx.createGain();
    subMix.gain.value = 0.45;
    this.oscMain.connect(this.engineFilter);
    this.oscSub.connect(subMix).connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain).connect(this.engineBus);
    this.oscMain.start();
    this.oscSub.start();

    // 2. Road Noise & Tire Screech (Brown/Pink Noise Buffer)
    const bufferLen = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufferLen, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bufferLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.025 * white) / 1.025;
      data[i] = last * 3.0;
    }

    this.noiseSrc = ctx.createBufferSource();
    this.noiseSrc.buffer = buffer;
    this.noiseSrc.loop = true;

    this.roadFilter = ctx.createBiquadFilter();
    this.roadFilter.type = "bandpass";
    this.roadFilter.frequency.value = 340;
    this.roadFilter.Q.value = 0.8;
    this.roadGain = ctx.createGain();
    this.roadGain.gain.value = 0;
    this.noiseSrc.connect(this.roadFilter).connect(this.roadGain).connect(this.roadBus);

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = "bandpass";
    this.screechFilter.frequency.value = 1650;
    this.screechFilter.Q.value = 5.0;
    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0;
    this.noiseSrc.connect(this.screechFilter).connect(this.screechGain).connect(this.roadBus);
    this.noiseSrc.start();

    // 3. Dedicated Horn Oscillators (explicitly gain = 0 until hornActive === true)
    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    this.hornOscA = ctx.createOscillator();
    this.hornOscB = ctx.createOscillator();
    this.hornOscA.type = "sawtooth";
    this.hornOscB.type = "sawtooth";
    this.hornOscA.frequency.value = 415;
    this.hornOscB.frequency.value = 523;
    const hornLPF = ctx.createBiquadFilter();
    hornLPF.type = "lowpass";
    hornLPF.frequency.value = 1600;
    this.hornOscA.connect(hornLPF);
    this.hornOscB.connect(hornLPF);
    hornLPF.connect(this.hornGain).connect(this.foleyBus);
    this.hornOscA.start();
    this.hornOscB.start();

    // 4. Dedicated Reverse Chime (explicitly gain = 0 whenever gear !== -1)
    this.reverseGain = ctx.createGain();
    this.reverseGain.gain.value = 0;
    this.reverseOsc = ctx.createOscillator();
    this.reverseOsc.type = "sine";
    this.reverseOsc.frequency.value = 780;
    this.reverseOsc.connect(this.reverseGain).connect(this.foleyBus);
    this.reverseOsc.start();

    this.started = true;
    this.applyMix();
  }

  setArchetype(archetype: VehicleArchetypeId): void {
    this.archetype = archetype;
  }

  setInsideCabin(inside: boolean): void {
    this.insideCabin = inside;
    if (this.started && this.ctx && this.cabinFilter) {
      this.cabinFilter.frequency.setTargetAtTime(inside ? 2600 : 18000, this.ctx.currentTime, 0.12);
    }
  }

  private setHorn(active: boolean): void {
    this.hornActive = active;
    if (!this.started || !this.ctx || !this.hornGain) return;
    const t = this.ctx.currentTime;
    this.hornGain.gain.setTargetAtTime(active ? 0.16 : 0, t, 0.025);
  }

  private applyMix(): void {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;
    const muted = Boolean(this.mix.muted);
    const setGain = (node: GainNode | null, value: number) => {
      if (!node) return;
      node.gain.setTargetAtTime(muted ? 0 : Math.max(0, value), t, 0.04);
    };
    setGain(this.masterBus, this.mix.master);
    setGain(this.engineBus, this.mix.engine);
    setGain(this.roadBus, this.mix.road);
    setGain(this.foleyBus, this.mix.foley);
    setGain(this.environmentBus, this.mix.environment);
    setGain(this.mediaBus, this.mix.media);
  }

  private onTelemetry(telemetry: VehicleTelemetry): void {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;
    const tone = ARCHETYPE_TONE[this.archetype];
    const isIdle = telemetry.speedKmh < 1.0;

    // Engine frequency & low-pass filter (~180Hz at idle, opening with RPM/throttle)
    const firingHz = Math.max(24, (telemetry.rpm / 60) * (tone.cylinders / 2) * tone.baseScale);
    this.oscMain?.frequency.setTargetAtTime(firingHz, t, 0.04);
    this.oscSub?.frequency.setTargetAtTime(firingHz * 0.5, t, 0.05);

    const targetCutoff = isIdle
      ? 180
      : 180 + (telemetry.rpm / 6800) * 650 + telemetry.throttle * 420;
    this.engineFilter?.frequency.setTargetAtTime(targetCutoff, t, 0.08);

    const targetEngineGain = isIdle
      ? 0.045
      : Math.min(0.24, 0.06 + (telemetry.rpm / 6800) * 0.1 + telemetry.throttle * 0.08);
    this.engineGain?.gain.setTargetAtTime(targetEngineGain, t, 0.08);

    // Road / tire noise (0 when stationary)
    const speedRatio = Math.min(1, telemetry.speedKmh / 140);
    const surfaceBoost = telemetry.surface === "gravel" || telemetry.surface === "dirt" ? 1.5 : 1.0;
    this.roadFilter?.frequency.setTargetAtTime(280 + speedRatio * 750, t, 0.1);
    this.roadGain?.gain.setTargetAtTime(isIdle ? 0 : speedRatio * 0.14 * surfaceBoost, t, 0.1);

    // Tire screech strictly 0 when slipRatio < 0.25
    const screechLevel =
      telemetry.slipRatio >= 0.25 && telemetry.speedKmh > 12
        ? Math.min(0.18, (telemetry.slipRatio - 0.25) * 0.35)
        : 0;
    this.screechGain?.gain.setTargetAtTime(screechLevel, t, 0.05);

    // Reverse chime strictly 0 whenever gear !== -1
    const reversePulse =
      telemetry.gear === -1 && Math.floor(performance.now() / 550) % 2 === 0 ? 0.04 : 0;
    this.reverseGain?.gain.setTargetAtTime(reversePulse, t, 0.02);

    // Ensure horn stays 0 when inactive
    if (!this.hornActive) {
      this.hornGain?.gain.setTargetAtTime(0, t, 0.02);
    }
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];

    if (this.started) {
      try {
        this.oscMain?.stop();
        this.oscSub?.stop();
        this.noiseSrc?.stop();
        this.hornOscA?.stop();
        this.hornOscB?.stop();
        this.reverseOsc?.stop();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.started = false;
    void this.ctx?.close();
    this.ctx = null;
  }
}
