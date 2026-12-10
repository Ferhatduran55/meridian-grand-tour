import type { AudioSettings, SurfaceKind, VehicleSpec } from "@/lib/types";
import type { Soundscape } from "@/lib/atmosphere";
import type { DrivetrainLayers } from "@/lib/drivetrain";
import { clamp, lerp } from "@/lib/sim/noise";

/**
 * Multi-layered Web Audio engine:
 *  · oscillator-pair engine synthesis per archetype (inline4 / v6sport / diesel)
 *  · filtered road + tyre noise driven by speed and surface
 *  · slip screech, brake hiss, wind
 *  · one-shot foley: indicator relay, gear clunk, horn, phone chimes
 *  · cabin low-pass when driving in first person
 */
export class VehicleAudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineBus!: GainNode;
  private roadBus!: GainNode;
  private foleyBus!: GainNode;
  private environmentBus!: GainNode;
  private mediaBus!: GainNode;
  private cabinFilter!: BiquadFilterNode;

  private oscA!: OscillatorNode;
  private oscB!: OscillatorNode;
  private subOsc!: OscillatorNode;
  private oscGainA!: GainNode;
  private oscGainB!: GainNode;
  private subGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private engineShaper!: WaveShaperNode;

  private noiseSource!: AudioBufferSourceNode;
  private noiseBuffer!: AudioBuffer;
  private whineOsc!: OscillatorNode;
  private whineGain!: GainNode;
  private whineFilter!: BiquadFilterNode;
  private soundscapeBus!: GainNode;
  private rainFilter!: BiquadFilterNode;
  private rainGain!: GainNode;
  private cricketFilter!: BiquadFilterNode;
  private cricketGain!: GainNode;
  private cricketDepth!: GainNode;
  private cricketLfo!: OscillatorNode;
  private duckGain!: GainNode;
  private sprayFilter!: BiquadFilterNode;
  private sprayGain!: GainNode;
  private wiperTimer = 2.4;
  private trafficFilter!: BiquadFilterNode;
  private trafficGain!: GainNode;
  private trafficPan!: StereoPannerNode;
  private presenceFilter!: BiquadFilterNode;
  private presenceGain!: GainNode;
  private dropTimer = 0.4;
  private chirpInterval = 3.2;
  private voiceFilter!: BiquadFilterNode;
  private voiceGain!: GainNode;
  private voicePan!: StereoPannerNode;
  private voiceLfo!: OscillatorNode;
  private voiceLfoDepth!: GainNode;
  private phoneFilter!: BiquadFilterNode;
  private phoneGain!: GainNode;
  private phonePan!: StereoPannerNode;
  private phoneDrip = 6;
  private chirpTimer = 2;
  private thunderTimer = 14;
  private mediaPlaying = false;
  private roadFilter!: BiquadFilterNode;
  private roadGain!: GainNode;
  private screechFilter!: BiquadFilterNode;
  private screechGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private hissGain!: GainNode;
  private hissFilter!: BiquadFilterNode;

  private mix: AudioSettings;
  private started = false;
  private lastIndicator = false;
  private muted = false;

  constructor(mix: AudioSettings) {
    this.mix = { ...mix };
  }

  get isStarted() {
    return this.started;
  }

  async start(): Promise<void> {
    if (this.started) {
      await this.ctx?.resume().catch(() => undefined);
      return;
    }
    const Ctor: typeof AudioContext =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    await ctx.resume().catch(() => undefined);
    if (this.ctx !== ctx) return;

    this.master = ctx.createGain();
    this.cabinFilter = ctx.createBiquadFilter();
    this.cabinFilter.type = "lowpass";
    this.cabinFilter.frequency.value = 18000;
    this.master.connect(this.cabinFilter).connect(ctx.destination);

    this.engineBus = ctx.createGain();
    this.roadBus = ctx.createGain();
    this.foleyBus = ctx.createGain();
    this.environmentBus = ctx.createGain();
    this.mediaBus = ctx.createGain();

    // CarSync ducking: engine + world beds yield to the media bus, then
    // swell back when playback stops. Foley is never ducked — the relay
    // clicks and the horn must always read.
    this.duckGain = ctx.createGain();
    this.duckGain.gain.value = 1;
    this.engineBus.connect(this.duckGain);
    this.environmentBus.connect(this.duckGain);
    this.roadBus.connect(this.duckGain);
    this.duckGain.connect(this.master);
    this.foleyBus.connect(this.master);
    this.mediaBus.connect(this.master);

    // --- engine voices -------------------------------------------
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 900;
    this.engineFilter.Q.value = 3.4;

    this.engineShaper = ctx.createWaveShaper();
    this.engineShaper.curve = this.makeCurve(2.6);

    this.oscGainA = ctx.createGain();
    this.oscGainB = ctx.createGain();
    this.subGain = ctx.createGain();
    this.oscGainA.gain.value = 0.16;
    this.oscGainB.gain.value = 0.1;
    this.subGain.gain.value = 0.2;

    this.oscA = ctx.createOscillator();
    this.oscA.type = "sawtooth";
    this.oscB = ctx.createOscillator();
    this.oscB.type = "square";
    this.subOsc = ctx.createOscillator();
    this.subOsc.type = "triangle";

    this.oscA.connect(this.oscGainA).connect(this.engineFilter);
    this.oscB.connect(this.oscGainB).connect(this.engineFilter);
    this.subOsc.connect(this.subGain).connect(this.engineFilter);
    this.engineFilter.connect(this.engineShaper).connect(this.engineBus);
    this.oscA.start();
    this.oscB.start();
    this.subOsc.start();

    // gearbox mesh whine — a filtered triangle tied to input shaft speed
    this.whineFilter = ctx.createBiquadFilter();
    this.whineFilter.type = "bandpass";
    this.whineFilter.frequency.value = 620;
    this.whineFilter.Q.value = 3.1;
    this.whineGain = ctx.createGain();
    this.whineGain.gain.value = 0.0001;
    this.whineOsc = ctx.createOscillator();
    this.whineOsc.type = "triangle";
    this.whineOsc.frequency.value = 220;
    this.whineOsc.connect(this.whineFilter).connect(this.whineGain).connect(this.engineBus);
    this.whineOsc.start();

    // --- noise beds ----------------------------------------------
    const noiseBuffer = this.makeNoise(2.2);
    this.noiseSource = ctx.createBufferSource();
    this.noiseSource.buffer = noiseBuffer;
    this.noiseSource.loop = true;

    this.roadFilter = ctx.createBiquadFilter();
    this.roadFilter.type = "bandpass";
    this.roadFilter.frequency.value = 420;
    this.roadFilter.Q.value = 0.9;
    this.roadGain = ctx.createGain();
    this.roadGain.gain.value = 0.0001;
    this.noiseSource.connect(this.roadFilter).connect(this.roadGain).connect(this.roadBus);

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = "bandpass";
    this.screechFilter.frequency.value = 1750;
    this.screechFilter.Q.value = 7;
    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0.0001;
    this.noiseSource.connect(this.screechFilter).connect(this.screechGain).connect(this.roadBus);

    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = "highpass";
    this.windFilter.frequency.value = 900;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.0001;
    this.noiseSource.connect(this.windFilter).connect(this.windGain).connect(this.environmentBus);

    this.hissFilter = ctx.createBiquadFilter();
    this.hissFilter.type = "highpass";
    this.hissFilter.frequency.value = 2600;
    this.hissGain = ctx.createGain();
    this.hissGain.gain.value = 0.0001;
    this.noiseSource.connect(this.hissFilter).connect(this.hissGain).connect(this.roadBus);

    // --- environmental beds ---------------------------------------
    this.soundscapeBus = ctx.createGain();
    this.soundscapeBus.connect(this.environmentBus);
    this.noiseBuffer = noiseBuffer;

    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = "bandpass";
    this.rainFilter.frequency.value = 3200;
    this.rainFilter.Q.value = 0.7;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0.0001;
    this.noiseSource.connect(this.rainFilter).connect(this.rainGain).connect(this.soundscapeBus);

    this.cricketFilter = ctx.createBiquadFilter();
    this.cricketFilter.type = "bandpass";
    this.cricketFilter.frequency.value = 4600;
    this.cricketFilter.Q.value = 11;
    this.cricketGain = ctx.createGain();
    this.cricketGain.gain.value = 0.0001;
    this.cricketDepth = ctx.createGain();
    this.cricketDepth.gain.value = 0;
    this.cricketLfo = ctx.createOscillator();
    this.cricketLfo.type = "square";
    this.cricketLfo.frequency.value = 24;
    this.cricketLfo.connect(this.cricketDepth).connect(this.cricketGain.gain);
    this.noiseSource.connect(this.cricketFilter).connect(this.cricketGain).connect(this.soundscapeBus);
    this.cricketLfo.start();

    // spray thrown up behind the car on a wet road
    this.sprayFilter = ctx.createBiquadFilter();
    this.sprayFilter.type = "highpass";
    this.sprayFilter.frequency.value = 2200;
    this.sprayGain = ctx.createGain();
    this.sprayGain.gain.value = 0.0001;
    this.noiseSource.connect(this.sprayFilter).connect(this.sprayGain).connect(this.soundscapeBus);

    // cabin voices — a murmuring bed with a speech cadence, panned by seat
    this.voiceFilter = ctx.createBiquadFilter();
    this.voiceFilter.type = "bandpass";
    this.voiceFilter.frequency.value = 520;
    this.voiceFilter.Q.value = 1.4;
    this.voiceGain = ctx.createGain();
    this.voiceGain.gain.value = 0.0001;
    this.voicePan = ctx.createStereoPanner();
    this.voiceLfo = ctx.createOscillator();
    this.voiceLfo.type = "sine";
    this.voiceLfo.frequency.value = 3.1;
    this.voiceLfoDepth = ctx.createGain();
    this.voiceLfoDepth.gain.value = 0.18;
    this.voiceLfo.connect(this.voiceLfoDepth).connect(this.voiceGain.gain);
    this.noiseSource
      .connect(this.voiceFilter)
      .connect(this.voiceGain)
      .connect(this.voicePan)
      .connect(this.soundscapeBus);
    this.voiceLfo.start();

    // phone speaker in the cabin — thin, small and slightly distant
    this.phoneFilter = ctx.createBiquadFilter();
    this.phoneFilter.type = "highpass";
    this.phoneFilter.frequency.value = 900;
    this.phoneGain = ctx.createGain();
    this.phoneGain.gain.value = 0.0001;
    this.phonePan = ctx.createStereoPanner();
    this.noiseSource
      .connect(this.phoneFilter)
      .connect(this.phoneGain)
      .connect(this.phonePan)
      .connect(this.soundscapeBus);

    // passing traffic — a low band that follows the nearest vehicle
    this.trafficFilter = ctx.createBiquadFilter();
    this.trafficFilter.type = "bandpass";
    this.trafficFilter.frequency.value = 260;
    this.trafficFilter.Q.value = 0.85;
    this.trafficGain = ctx.createGain();
    this.trafficGain.gain.value = 0.0001;
    this.trafficPan = ctx.createStereoPanner();
    this.noiseSource
      .connect(this.trafficFilter)
      .connect(this.trafficGain)
      .connect(this.trafficPan)
      .connect(this.soundscapeBus);

    // someone at the verge — a soft murmur bed, only when they are close
    this.presenceFilter = ctx.createBiquadFilter();
    this.presenceFilter.type = "bandpass";
    this.presenceFilter.frequency.value = 720;
    this.presenceFilter.Q.value = 2.2;
    this.presenceGain = ctx.createGain();
    this.presenceGain.gain.value = 0.0001;
    this.noiseSource.connect(this.presenceFilter).connect(this.presenceGain).connect(this.soundscapeBus);

    this.noiseSource.start();

    this.started = true;
    this.applyMix();
    this.ignition();
  }

  private makeCurve(amount: number): Float32Array<ArrayBuffer> {
    const n = 1024;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
    }
    return curve;
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    return buffer;
  }

  setMix(partial: Partial<AudioSettings>) {
    this.mix = { ...this.mix, ...partial };
    this.applyMix();
  }

  private applyMix() {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;
    const v = (node: GainNode, value: number) => {
      node.gain.setTargetAtTime(this.muted ? 0.0001 : Math.max(0.0001, value), t, 0.05);
    };
    v(this.master, this.mix.master);
    v(this.engineBus, this.mix.engine * 0.85);
    v(this.roadBus, this.mix.road * 0.9);
    v(this.foleyBus, this.mix.foley);
    v(this.environmentBus, this.mix.environment);
    v(this.mediaBus, this.mix.media);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.applyMix();
  }

  /**
   * Environmental beds driven by the shared soundscape model: wind with a
   * slow gust cycle, rain, night insects, daytime birdsong and storm rumble.
   */
  updateSoundscape(dt: number, s: Soundscape, speedKmh: number) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;

    const gust = 1 + Math.sin(t * 0.21) * 0.16 + Math.sin(t * 0.53) * 0.1 * s.gust;
    this.windGain.gain.setTargetAtTime(
      0.0001 + s.wind * 0.17 * gust + Math.pow(clamp(speedKmh / 220, 0, 1), 1.6) * 0.18,
      t,
      0.35,
    );
    this.rainGain.gain.setTargetAtTime(0.0001 + s.rain * 0.24, t, 0.45);

    // Crickets pulse: the LFO swings the gain between silence and level.
    const cricketLevel = s.crickets * 0.09;
    this.cricketGain.gain.setTargetAtTime(cricketLevel * 0.5, t, 0.6);
    this.cricketDepth.gain.setTargetAtTime(cricketLevel * 0.5, t, 0.6);

    // (birdsong scheduling moved to updateWorld — it follows the roadside
    // tree density as well as the weather)

    this.thunderTimer -= dt;
    if (this.thunderTimer <= 0) {
      this.thunderTimer = 14 + Math.random() * 28;
      if (s.thunder > 0.05) this.thunderRumble(s.thunder);
    }
  }

  /**
   * Drivetrain layers: gearbox whine, overrun crackles, engine braking and
   * shift transients. Called after `update()` so its writes win where they
   * share a parameter (the exhaust sub is owned here).
   */
  updateDrivetrain(dt: number, layers: DrivetrainLayers) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;

    this.whineOsc.frequency.setTargetAtTime(Math.max(60, layers.whineHz), t, 0.055);
    this.whineFilter.frequency.setTargetAtTime(Math.max(140, layers.whineHz * 2.15), t, 0.08);
    this.whineGain.gain.setTargetAtTime(0.0001 + layers.whine * 0.052, t, 0.12);

    // Engine braking deepens the exhaust; load lifts it.
    this.subGain.gain.setTargetAtTime(
      0.1 + layers.load * 0.26 + layers.engineBrake * 0.17,
      t,
      0.11,
    );

    // Overrun: randomised pops through the exhaust when you lift off hot.
    if (layers.overrun > 0.12 && Math.random() < layers.overrun * dt * 11) {
      this.crackle(layers.overrun);
    }

    if (layers.shiftDirection !== 0) {
      this.gearClunk();
      this.revMatchBlip(layers.shiftDirection, layers.revMatch);
    }
  }

  /**
   * Weather-driven cabin layer: the spray behind the car on a wet road and
   * the wipers sweeping across the screen on their own cadence.
   */
  updateWeather(
    dt: number,
    state: {
      wetness: number;
      speedKmh: number;
      spray: number;
      wiperIntervalMs: number;
      wiperIntensity: number;
    },
  ) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.sprayGain.gain.setTargetAtTime(0.0001 + clamp(state.spray, 0, 1) * 0.13, t, 0.4);

    this.wiperTimer -= dt;
    if (this.wiperTimer <= 0) {
      this.wiperTimer = Math.max(0.24, state.wiperIntervalMs / 1000);
      if (state.wiperIntensity > 0.04) this.swish(state.wiperIntensity);
    }
  }

  /** One wiper sweep — an up-and-down swish across the glass. */
  private swish(intensity: number) {
    if (!this.started || !this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const passes: [number, number][] = [
      [0, 1],
      [0.17, 0.55],
    ];
    for (const [offset, scale] of passes) {
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(820, t + offset);
      filter.frequency.exponentialRampToValueAtTime(2800, t + offset + 0.12);
      filter.Q.value = 1.15;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.115 * intensity * scale, t + offset + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.23);
      source.connect(filter).connect(gain).connect(this.soundscapeBus);
      source.start(t + offset, Math.random());
      source.stop(t + offset + 0.28);
    }
  }

  /**
   * World audio: traffic following the nearest vehicle, rain landing on the
   * glass, birdsong scaled by the trees you are passing, and the murmur of
   * someone waiting at the verge.
   */
  updateWorld(
    dt: number,
    layers: {
      traffic: number;
      trafficPan: number;
      glassDrops: number;
      glassIntensity: number;
      birdsong: number;
      presence: number;
    },
  ) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;

    this.trafficGain.gain.setTargetAtTime(0.0001 + clamp(layers.traffic, 0, 1) * 0.16, t, 0.35);
    this.trafficPan.pan.setTargetAtTime(clamp(layers.trafficPan, -1, 1), t, 0.25);
    this.trafficFilter.frequency.setTargetAtTime(220 + layers.traffic * 260, t, 0.4);

    this.presenceGain.gain.setTargetAtTime(0.0001 + clamp(layers.presence, 0, 1) * 0.075, t, 0.5);

    // rain on the glass — discrete droplets, faster in heavier rain
    this.dropTimer -= dt;
    if (this.dropTimer <= 0) {
      this.dropTimer = 1 / Math.max(0.5, layers.glassDrops);
      if (layers.glassIntensity > 0.02) this.dropTick(layers.glassIntensity);
    }

    // birdsong: trees and daylight decide the rate
    this.chirpTimer -= dt;
    if (this.chirpTimer <= 0) {
      this.chirpInterval = layers.birdsong > 0.02 ? 1 / Math.max(0.2, layers.birdsong) : 6;
      this.chirpTimer = this.chirpInterval * (0.65 + Math.random() * 0.7);
      if (layers.birdsong > 0.02) this.chirp(Math.min(1, layers.birdsong / 2.2));
    }
  }

  /** One raindrop hitting the glass. */
  private dropTick(intensity: number) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1800 + Math.random() * 2600, t);
    osc.frequency.exponentialRampToValueAtTime(900, t + 0.03);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.028 * intensity + 0.008, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    osc.connect(gain).connect(this.soundscapeBus);
    osc.start(t);
    osc.stop(t + 0.07);
  }

  /**
   * Cabin audio: voices panned by seat with a speech cadence, and the thin
   * sound of a phone speaker — plus the odd notification from it.
   */
  updateCabin(
    dt: number,
    layers: { voicePan: number; voiceGain: number; phonePan: number; phoneGain: number },
  ) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;

    this.voiceGain.gain.setTargetAtTime(0.0001 + clamp(layers.voiceGain, 0, 1) * 0.12, t, 0.28);
    this.voicePan.pan.setTargetAtTime(clamp(layers.voicePan, -1, 1), t, 0.3);
    this.phoneGain.gain.setTargetAtTime(0.0001 + clamp(layers.phoneGain, 0, 1) * 0.1, t, 0.3);
    this.phonePan.pan.setTargetAtTime(clamp(layers.phonePan, -1, 1), t, 0.3);

    this.phoneDrip -= dt;
    if (this.phoneDrip <= 0) {
      this.phoneDrip = 9 + Math.random() * 17;
      if (layers.phoneGain > 0.02) this.click(1180, 0.055, 0.055, "sine");
    }
  }

  /** An impact or a hard knock: a body thud and a little metal. */
  impact(severity: number) {
    if (!this.started || !this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = Math.max(0, Math.min(1, severity));

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(90 + s * 130, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22 * (0.28 + s), t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(gain).connect(this.foleyBus);
    osc.start(t);
    osc.stop(t + 0.3);

    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1800 + s * 2200;
    filter.Q.value = 2.2;
    const metal = ctx.createGain();
    metal.gain.setValueAtTime(0.0001, t);
    metal.gain.exponentialRampToValueAtTime(0.12 * s + 0.018, t + 0.01);
    metal.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    noise.connect(filter).connect(metal).connect(this.foleyBus);
    noise.start(t, Math.random());
    noise.stop(t + 0.2);
  }

  /** Exhaust overrun — one to three filtered noise pops. */
  private crackle(intensity: number) {
    if (!this.started || !this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pops = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < pops; i++) {
      const t = now + i * (0.03 + Math.random() * 0.07);
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 900 + Math.random() * 2400;
      filter.Q.value = 2.6;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.055 * intensity + 0.012, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      source.connect(filter).connect(gain).connect(this.engineBus);
      source.start(t, Math.random() * 1.2);
      source.stop(t + 0.1);
    }
  }

  /** Rev-match blip on a shift — the revs rising or settling with the gear. */
  private revMatchBlip(direction: number, quality: number) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const base = direction < 0 ? 165 : 122;
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.exponentialRampToValueAtTime(base * (direction < 0 ? 1.62 : 0.82), t + 0.15);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.055 * (0.45 + quality * 0.55), t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain).connect(this.engineBus);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  /** A burst of 2–4 glissando chirps — synthesised birdsong. */
  private chirp(intensity: number) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const notes = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < notes; i++) {
      const t = now + i * (0.1 + Math.random() * 0.08);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = 1500 + Math.random() * 1700;
      osc.type = "sine";
      osc.frequency.setValueAtTime(start, t);
      osc.frequency.exponentialRampToValueAtTime(start * (1.2 + Math.random() * 0.7), t + 0.055);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.055 * intensity, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      osc.connect(gain).connect(this.soundscapeBus);
      osc.start(t);
      osc.stop(t + 0.18);
    }
  }

  /** Distant thunder — a slow low-passed noise swell. */
  private thunderRumble(intensity: number) {
    if (!this.started || !this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 150;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.55 * intensity, t + 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    source.connect(filter).connect(gain).connect(this.soundscapeBus);
    source.start(t, Math.random() * 1.5);
    source.stop(t + 2.8);
  }

  /** CarSync playback ducks the world and engine, then swells back. */
  setMediaPlaying(playing: boolean) {
    this.mediaPlaying = playing;
    if (!this.started || !this.ctx) return;
    this.duckGain.gain.setTargetAtTime(
      playing ? 0.44 : 1,
      this.ctx.currentTime,
      playing ? 0.22 : 0.75,
    );
  }

  get isMediaDucking(): boolean {
    return this.mediaPlaying;
  }

  /** Cabin acoustic insulation — used in first-person cameras. */
  setInCabin(inCabin: boolean) {
    if (!this.started || !this.ctx) return;
    this.cabinFilter.frequency.setTargetAtTime(inCabin ? 1250 : 18000, this.ctx.currentTime, 0.18);
    this.engineFilter.Q.setTargetAtTime(inCabin ? 2.1 : 3.4, this.ctx.currentTime, 0.2);
  }

  update(
    dt: number,
    spec: VehicleSpec,
    state: {
      rpm: number;
      throttle: number;
      brake: number;
      speedKmh: number;
      slip: number;
      surface: SurfaceKind;
      indicator: number;
      exhaust?: number;
      wetness?: number;
      wearRoughness?: number;
      wearSqueal?: number;
    },
  ) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    void dt;

    // Engine pitch from rpm; per-archetype tone shaping.
    const firing = (state.rpm / 60) * (spec.engineCylinders / 2);
    const base = clamp(firing, 22, 900);
    const tone = spec.engineTone;
    const detune = tone === "v6sport" ? 7 : tone === "diesel" ? -5 : 3;

    this.oscA.frequency.setTargetAtTime(base, t, 0.035);
    this.oscB.frequency.setTargetAtTime(base * (tone === "diesel" ? 1.5 : 2.02), t, 0.035);
    this.subOsc.frequency.setTargetAtTime(base * 0.5, t, 0.05);
    this.oscB.detune.setTargetAtTime(detune * 12, t, 0.2);

    // Exhaust character — quiet / sport / track straightens the tailpipe.
    const exhaust = Math.max(0, Math.min(2, state.exhaust ?? 1));
    this.engineBus.gain.setTargetAtTime(
      this.muted ? 0.0001 : this.mix.engine * (0.52 + exhaust * 0.42),
      t,
      0.16,
    );

    const load = 0.09 + state.throttle * 0.34;
    this.oscGainA.gain.setTargetAtTime(load * (tone === "v6sport" ? 1.15 : 1), t, 0.08);
    // A worn engine breathes harder: the second voice and the filter
    // resonance rise with wear, roughening the note without changing pitch.
    const rough = Math.max(0, Math.min(1, state.wearRoughness ?? 0));
    this.oscGainB.gain.setTargetAtTime(
      load * (tone === "diesel" ? 0.55 : 0.72) * (1 + rough * 0.6),
      t,
      0.08,
    );
    this.engineFilter.Q.setTargetAtTime(2.1 + rough * 3.2, t, 0.35);
    // (the exhaust sub is owned by updateDrivetrain — load & engine braking)
    this.engineFilter.frequency.setTargetAtTime(
      320 + base * 2.6 + state.throttle * 900 + (tone === "v6sport" ? 700 : 0),
      t,
      0.08,
    );

    // Road + tyre noise. Wet tarmac lifts the high spray hiss and softens
    // the low hum, exactly as a soaked surface reads through the cabin.
    const wetness = Math.max(0, Math.min(1, state.wetness ?? 0));
    const speedN = clamp(state.speedKmh / 190, 0, 1);
    const surfaceTone = state.surface === "gravel" ? 720 : 380;
    this.roadFilter.frequency.setTargetAtTime(surfaceTone + speedN * 900 + wetness * 700, t, 0.12);
    this.roadGain.gain.setTargetAtTime(
      0.0001 + speedN * (state.surface === "gravel" ? 0.24 : 0.14),
      t,
      0.14,
    );
    // (wind level is owned by updateSoundscape — see the weather layer)

    // Slip screech + brake hiss.
    const screech = clamp(state.slip, 0, 1) * clamp(state.speedKmh / 70, 0, 1);
    this.screechGain.gain.setTargetAtTime(0.0001 + screech * 0.19, t, 0.06);
    this.screechFilter.frequency.setTargetAtTime(1400 + screech * 1500, t, 0.1);
    // Worn pads squeal at the lightest touch, not just under load.
    const squeal = Math.max(0, Math.min(1, state.wearSqueal ?? 0));
    this.hissGain.gain.setTargetAtTime(
      0.0001 +
        (state.brake * clamp(1 - state.speedKmh / 120, 0, 1) * 0.11) * (1 + squeal * 1.25) +
        squeal * state.brake * 0.035,
      t,
      0.08,
    );

    // Indicator relay.
    const ticking = state.indicator === 1 || state.indicator === -1 || state.indicator === 2;
    const phase = Math.floor(performance.now() / 460) % 2 === 0;
    if (ticking && phase !== this.lastIndicator) this.click(900, 0.045, 0.16);
    this.lastIndicator = phase;
  }

  /** One-shot foley: a short filtered blip. */
  click(frequency = 800, duration = 0.05, gain = 0.18, type: OscillatorType = "square") {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(g).connect(this.foleyBus);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  gearClunk() {
    this.click(180, 0.12, 0.3, "triangle");
    this.click(90, 0.18, 0.16, "sine");
  }

  /**
   * Ignition sequence — relay click, fuel pump, the starter chugging the
   * engine over, then the catch. The engine's own voices take over from
   * there as the rpm settles.
   */
  ignition() {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    // 1. key on: relay click and the fuel pump priming
    this.click(1240, 0.05, 0.11);
    const pump = ctx.createOscillator();
    const pumpGain = ctx.createGain();
    pump.type = "triangle";
    pump.frequency.setValueAtTime(300, t + 0.12);
    pump.frequency.exponentialRampToValueAtTime(520, t + 0.62);
    pumpGain.gain.setValueAtTime(0.0001, t + 0.12);
    pumpGain.gain.exponentialRampToValueAtTime(0.042, t + 0.22);
    pumpGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
    pump.connect(pumpGain).connect(this.foleyBus);
    pump.start(t + 0.12);
    pump.stop(t + 0.85);

    // 2. cranking: a chugging starter motor from 0.78 s to 1.68 s
    const starter = ctx.createOscillator();
    const starterGain = ctx.createGain();
    const starterFilter = ctx.createBiquadFilter();
    starterFilter.type = "bandpass";
    starterFilter.frequency.value = 190;
    starterFilter.Q.value = 1.7;
    starter.type = "sawtooth";
    starter.frequency.setValueAtTime(44, t + 0.78);
    starter.frequency.linearRampToValueAtTime(62, t + 1.62);
    const chug = ctx.createOscillator();
    const chugDepth = ctx.createGain();
    chug.type = "square";
    chug.frequency.value = 9.4;
    chugDepth.gain.value = 0.042;
    starterGain.gain.setValueAtTime(0.0001, t + 0.78);
    starterGain.gain.exponentialRampToValueAtTime(0.1, t + 0.92);
    starterGain.gain.setValueAtTime(0.1, t + 1.52);
    starterGain.gain.exponentialRampToValueAtTime(0.0001, t + 1.72);
    chug.connect(chugDepth).connect(starterGain.gain);
    starter.connect(starterFilter).connect(starterGain).connect(this.engineBus);
    chug.start(t + 0.78);
    starter.start(t + 0.78);
    starter.stop(t + 1.75);
    chug.stop(t + 1.75);

    // 3. the catch: an exhaust bark as the engine fires
    const bark = ctx.createBufferSource();
    bark.buffer = this.noiseBuffer;
    const barkFilter = ctx.createBiquadFilter();
    barkFilter.type = "lowpass";
    barkFilter.frequency.setValueAtTime(900, t + 1.66);
    barkFilter.frequency.exponentialRampToValueAtTime(260, t + 2.05);
    const barkGain = ctx.createGain();
    barkGain.gain.setValueAtTime(0.0001, t + 1.66);
    barkGain.gain.exponentialRampToValueAtTime(0.17, t + 1.72);
    barkGain.gain.exponentialRampToValueAtTime(0.0001, t + 2.15);
    bark.connect(barkFilter).connect(barkGain).connect(this.engineBus);
    bark.start(t + 1.66, Math.random());
    bark.stop(t + 2.2);
    this.click(760, 0.08, 0.12);
  }

  notification() {
    this.click(880, 0.1, 0.16, "sine");
    window.setTimeout(() => this.click(1320, 0.14, 0.14, "sine"), 110);
  }

  shutter() {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(2400, t);
    osc.frequency.exponentialRampToValueAtTime(320, t + 0.06);
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    osc.connect(g).connect(this.foleyBus);
    osc.start(t);
    osc.stop(t + 0.1);
    this.click(320, 0.05, 0.12, "triangle");
  }

  touch() {
    this.click(1500, 0.03, 0.08, "sine");
  }

  /**
   * Remote vehicle horn — 3D positional with inverse distance rolloff and a
   * Doppler approximation derived from the closing speed along the line of
   * sight. The listener stays at the origin, so the caller passes the horn
   * position relative to the camera.
   */
  honkAt(
    relative: { x: number; y: number; z: number },
    closingSpeed = 0,
    spec?: VehicleSpec,
  ) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const base = spec?.engineTone === "diesel" ? 330 : 415;
    const doppler = 1 + Math.max(-0.22, Math.min(0.22, closingSpeed / 343));
    const distance = Math.hypot(relative.x, relative.y, relative.z);
    if (distance > 420) return;

    for (const freq of [base, base * 1.26]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const panner = ctx.createPanner();
      panner.panningModel = "HRTF";
      panner.distanceModel = "inverse";
      panner.refDistance = 7;
      panner.maxDistance = 420;
      panner.rolloffFactor = 1.15;
      if (panner.positionX) {
        panner.positionX.value = relative.x;
        panner.positionY.value = relative.y;
        panner.positionZ.value = relative.z;
      } else {
        (
          panner as unknown as {
            setPosition: (x: number, y: number, z: number) => void;
          }
        ).setPosition(relative.x, relative.y, relative.z);
      }

      osc.type = "sawtooth";
      osc.frequency.value = freq * doppler;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.2, t + 0.04);
      gain.gain.setValueAtTime(0.2, t + 0.32);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.52);
      osc.connect(gain).connect(panner).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.56);
    }
  }

  private hornNodes: { osc: OscillatorNode; gain: GainNode }[] = [];

  horn(on: boolean, spec?: VehicleSpec) {
    if (!this.started || !this.ctx) return;
    const ctx = this.ctx;
    if (on && this.hornNodes.length === 0) {
      const base = spec?.engineTone === "diesel" ? 330 : 415;
      const t = ctx.currentTime;
      for (const freq of [base, base * 1.26]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.16, t + 0.035);
        osc.connect(gain).connect(this.foleyBus);
        osc.start(t);
        this.hornNodes.push({ osc, gain });
      }
    } else if (!on && this.hornNodes.length > 0) {
      const t = ctx.currentTime;
      for (const node of this.hornNodes) {
        node.gain.gain.cancelScheduledValues(t);
        node.gain.gain.setTargetAtTime(0.0001, t, 0.04);
        node.osc.stop(t + 0.3);
      }
      this.hornNodes = [];
    }
  }

  /** CarSync media bus — the YouTube iframe is routed here in level only. */
  get mediaGain(): GainNode | null {
    return this.mediaBus ?? null;
  }

  dispose() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.horn(false);
    const wasStarted = this.started;
    this.ctx = null;
    this.started = false;
    if (wasStarted) {
      try {
        this.cricketLfo.stop();
        this.whineOsc.stop();
      } catch {
        /* already stopped */
      }
      this.noiseSource.stop();
      this.oscA.stop();
      this.oscB.stop();
      this.subOsc.stop();
    }
    void ctx.close();
  }
}

export { clamp, lerp };
