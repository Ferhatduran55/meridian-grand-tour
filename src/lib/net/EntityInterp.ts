import {
  decodeTelemetry,
  deltaApply,
  encodeTelemetry,
  FIELD_COUNT,
  type DeltaFrame,
  type TickPacket,
  type WireTelemetry,
} from "@/lib/protocol";

/**
 * Entity interpolation store (NetworkClient side).
 *
 * Every tick delta is appended to a per-entity snapshot buffer; the render
 * loop samples ~180 ms behind the newest snapshot and interpolates between
 * the two bracketing ones. That is what makes a remote car that only speaks
 * at 4 Hz still glide through corners instead of teleporting.
 */

type Snapshot = { time: number; vector: number[] };

export type EntitySample = WireTelemetry & { playerId: string; at: number };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpAngle(a: number, b: number, t: number): number {
  let delta = ((b - a + 540) % 360) - 180;
  return (a + delta * t + 360) % 360;
}

export class EntityInterp {
  private buffers = new Map<string, Snapshot[]>();
  private vectors = new Map<string, number[]>();
  /** render delay in ms — how far behind the newest snapshot we draw */
  renderDelay = 180;
  private maxBuffered = 24;

  /** Full-state baseline (from the slower `state` frames). */
  applyBaseline(entries: { playerId: string; telemetry: WireTelemetry }[]) {
    for (const entry of entries) {
      const vector = encodeTelemetry(entry.telemetry);
      this.vectors.set(entry.playerId, vector);
      this.push(entry.playerId, Date.now(), vector);
    }
  }

  /** Compact tick deltas (from the `tick` frames). */
  applyTick(packet: TickPacket) {
    for (const [playerId, frame] of Object.entries(packet.d)) {
      const base = this.vectors.get(playerId);
      // Without a known baseline a delta cannot be applied safely — the next
      // full `state` frame (≤ 2.5 s) will establish one, so we drop the tick
      // rather than decoding the entity from zero coordinates.
      if (!base) continue;
      const vector = deltaApply(base, frame);
      this.vectors.set(playerId, vector);
      this.push(playerId, packet.t || Date.now(), vector);
    }
  }

  private push(playerId: string, time: number, vector: number[]) {
    const buffer = this.buffers.get(playerId);
    const snapshot: Snapshot = { time, vector };
    if (!buffer) {
      this.buffers.set(playerId, [snapshot]);
      return;
    }
    // keep the buffer ordered; ticks can arrive out of order with SSE retries
    if (buffer.length && time < buffer[buffer.length - 1].time) {
      buffer.push(snapshot);
      buffer.sort((a, b) => a.time - b.time);
    } else {
      buffer.push(snapshot);
    }
    while (buffer.length > this.maxBuffered) buffer.shift();
  }

  /** Interpolated state for one entity at the render time. */
  sample(playerId: string, now = Date.now()): EntitySample | null {
    const buffer = this.buffers.get(playerId);
    if (!buffer || buffer.length === 0) return null;
    const renderTime = now - this.renderDelay;

    if (buffer.length === 1 || renderTime <= buffer[0].time) {
      return this.toSample(playerId, buffer[0].vector, buffer[0].time);
    }
    const last = buffer[buffer.length - 1];
    if (renderTime >= last.time) {
      // held at the newest snapshot rather than extrapolating into the unknown
      return this.toSample(playerId, last.vector, last.time);
    }

    let older = buffer[0];
    let newer = last;
    for (let i = 1; i < buffer.length; i++) {
      if (buffer[i].time >= renderTime) {
        newer = buffer[i];
        older = buffer[i - 1];
        break;
      }
    }
    const span = Math.max(1, newer.time - older.time);
    const t = Math.min(1, Math.max(0, (renderTime - older.time) / span));

    const mixed = older.vector.map((value, index) => {
      const next = newer.vector[index] ?? value;
      if (index === 3) return lerpAngle(value, next, t); // heading
      return lerp(value, next, t);
    });
    return this.toSample(playerId, mixed, renderTime);
  }

  sampleAll(now = Date.now()): Map<string, EntitySample> {
    const out = new Map<string, EntitySample>();
    for (const playerId of this.buffers.keys()) {
      const sample = this.sample(playerId, now);
      if (sample) out.set(playerId, sample);
    }
    return out;
  }

  private toSample(playerId: string, vector: number[], at: number): EntitySample {
    const decoded = decodeTelemetry(vector.map((value) => Math.round(value)));
    return { ...decoded, playerId, at };
  }

  /** Entities we hold any state for. */
  get size() {
    return this.buffers.size;
  }

  forget(playerId: string) {
    this.buffers.delete(playerId);
    this.vectors.delete(playerId);
  }

  clear() {
    this.buffers.clear();
    this.vectors.clear();
  }

  /** Diagnostics for the HUD — average buffered snapshots per entity. */
  stats(): { entities: number; snapshots: number; fieldCount: number } {
    let snapshots = 0;
    for (const buffer of this.buffers.values()) snapshots += buffer.length;
    return { entities: this.buffers.size, snapshots, fieldCount: FIELD_COUNT };
  }
}

export type { DeltaFrame };
