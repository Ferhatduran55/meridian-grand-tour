/**
 * Impact — the difference between a close call and a hit. Energy,
 * severity, classification and what it does to the car and the camera.
 *
 * Pure, so the same near-miss feels the same everywhere and the thresholds
 * can be tested directly.
 */

export type ImpactInput = {
  /** closing speed at closest approach, m/s */
  relativeSpeedMs: number;
  massKg: number;
  /** 0 = head on · π/2 = sideswipe */
  angleRad: number;
  /** gap at closest approach, metres */
  distanceM: number;
};

export type ImpactKind = "clear" | "near-miss" | "scrape" | "impact";

export type ImpactEvent = {
  kind: ImpactKind;
  /** 0–1 */
  severity: number;
  /** kinetic energy at contact, joules */
  energy: number;
  shake: number;
  audio: number;
  flash: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Kinetic energy of the approach: ½mv², as it ever was. */
export function impactEnergy(relativeSpeedMs: number, massKg: number): number {
  const v = Math.abs(relativeSpeedMs);
  return 0.5 * Math.max(0, massKg) * v * v;
}

/** Severity: energy scaled down by how square-on the contact is. */
export function impactSeverity(relativeSpeedMs: number, massKg: number, angleRad: number): number {
  const energy = impactEnergy(relativeSpeedMs, massKg);
  const square = Math.abs(Math.cos(clamp(angleRad, -Math.PI, Math.PI)));
  return clamp01((energy / 260_000) * (0.35 + square * 0.85));
}

/** A close call: how near the miss was, weighted by how fast you were going. */
export function nearMiss(distanceM: number, closingSpeedMs: number): number {
  return clamp01(1 - Math.abs(distanceM) / 3.2) * clamp01(Math.abs(closingSpeedMs) / 22);
}

export function classify(distanceM: number, severity: number): ImpactKind {
  if (distanceM > 6) return "clear";
  if (severity >= 0.35) return "impact";
  if (severity >= 0.08) return "scrape";
  return "near-miss";
}

export function impactFeedback(severity: number): { shake: number; audio: number; flash: number } {
  const s = clamp01(severity);
  return {
    shake: Math.sqrt(s) * 1.15,
    audio: clamp01(0.18 + s * 1.2),
    flash: clamp01(s * 1.6),
  };
}

/** Accumulated chassis damage — impacts leave a mark, wear does not. */
export function damageFrom(severity: number, current: number): number {
  return clamp01(clamp01(current) + Math.pow(clamp01(severity), 0.82) * 0.34);
}

export function bodyCondition(damage: number): {
  label: string;
  severity: "sound" | "marked" | "battered";
} {
  const d = clamp01(damage);
  if (d >= 0.5) return { label: "battered", severity: "battered" };
  if (d >= 0.15) return { label: "marked", severity: "marked" };
  return { label: "sound", severity: "sound" };
}

export function impactEvent(input: ImpactInput): ImpactEvent {
  const severity = impactSeverity(input.relativeSpeedMs, input.massKg, input.angleRad);
  const kind = classify(input.distanceM, severity);
  const feedback = impactFeedback(severity);
  return {
    kind,
    severity,
    energy: Math.round(impactEnergy(input.relativeSpeedMs, input.massKg)),
    shake: kind === "clear" ? 0 : feedback.shake,
    audio: kind === "clear" ? 0 : feedback.audio,
    flash: kind === "clear" ? 0 : feedback.flash,
  };
}

export function impactSummary(events: ImpactEvent[]) {
  const worst = events.reduce((top, event) => Math.max(top, event.severity), 0);
  const energy = events.reduce((sum, event) => sum + event.energy, 0);
  return {
    events: events.length,
    nearMisses: events.filter((event) => event.kind === "near-miss").length,
    scrapes: events.filter((event) => event.kind === "scrape").length,
    impacts: events.filter((event) => event.kind === "impact").length,
    worstSeverity: Number(worst.toFixed(3)),
    totalEnergy: Math.round(energy),
    damage: events.reduce((damage, event) => damageFrom(event.severity, damage), 0),
  };
}
