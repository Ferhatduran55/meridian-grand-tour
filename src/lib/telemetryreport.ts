/**
 * Dynamics report — the trip written in numbers. A CSV codec for raw
 * telemetry, a summary of what the car actually did, and a speed
 * distribution. Pure, so the export and the summary are identical whether
 * they are produced in the browser or on the server.
 */

export type TelemetrySample = {
  /** seconds since the start of the recording */
  t: number;
  speedKmh: number;
  rpm: number;
  gear: number;
  throttle: number;
  brake: number;
  steering: number;
  heading: number;
  gLateral: number;
  gLongitudinal: number;
  altitude: number;
  latitude: number;
  longitude: number;
  surface: string;
};

export const CSV_HEADER =
  "t_s,speed_kmh,rpm,gear,throttle,brake,steering,g_lat,g_long,altitude_m,lat,lon,surface";
export const CSV_COLUMNS = CSV_HEADER.split(",").length;

const round = (value: number, places: number) => Number(value.toFixed(places));

export function sampleRow(s: TelemetrySample): string {
  return [
    round(s.t, 2),
    round(s.speedKmh, 2),
    Math.round(s.rpm),
    s.gear,
    round(s.throttle, 3),
    round(s.brake, 3),
    round(s.steering, 3),
    round(s.gLateral, 3),
    round(s.gLongitudinal, 3),
    round(s.altitude, 2),
    round(s.latitude, 6),
    round(s.longitude, 6),
    s.surface,
  ].join(",");
}

export function toCsv(samples: TelemetrySample[]): string {
  return [CSV_HEADER, ...samples.map(sampleRow)].join("\n");
}

export function histogram(values: number[], buckets: number, min: number, max: number): number[] {
  const counts = new Array(Math.max(1, buckets)).fill(0);
  const span = Math.max(1e-6, max - min);
  for (const value of values) {
    const index = Math.min(counts.length - 1, Math.max(0, Math.floor(((value - min) / span) * counts.length)));
    counts[index]++;
  }
  return counts;
}

export type DynamicsSummary = {
  samples: number;
  durationS: number;
  distanceKm: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  maxRpm: number;
  maxGLateral: number;
  maxGLongitudinal: number;
  brakeEvents: number;
  shifts: number;
  gearUsage: Record<string, number>;
  speedBuckets: number[];
  speedRange: [number, number];
};

export function dynamicsSummary(samples: TelemetrySample[]): DynamicsSummary {
  if (samples.length === 0) {
    return {
      samples: 0,
      durationS: 0,
      distanceKm: 0,
      avgSpeedKmh: 0,
      maxSpeedKmh: 0,
      maxRpm: 0,
      maxGLateral: 0,
      maxGLongitudinal: 0,
      brakeEvents: 0,
      shifts: 0,
      gearUsage: {},
      speedBuckets: [],
      speedRange: [0, 0],
    };
  }

  let distanceKm = 0;
  let brakeEvents = 0;
  let shifts = 0;
  let braking = false;
  const gearUsage: Record<string, number> = {};
  const speeds: number[] = [];
  let maxSpeedKmh = 0;
  let maxRpm = 0;
  let maxGLateral = 0;
  let maxGLongitudinal = 0;

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const previous = samples[i - 1];
    const dt = previous ? Math.max(0, sample.t - previous.t) : 0;
    distanceKm += (sample.speedKmh * dt) / 3600;

    speeds.push(sample.speedKmh);
    maxSpeedKmh = Math.max(maxSpeedKmh, sample.speedKmh);
    maxRpm = Math.max(maxRpm, sample.rpm);
    maxGLateral = Math.max(maxGLateral, Math.abs(sample.gLateral));
    maxGLongitudinal = Math.max(maxGLongitudinal, Math.abs(sample.gLongitudinal));

    gearUsage[String(sample.gear)] = (gearUsage[String(sample.gear)] ?? 0) + 1;

    const isBraking = sample.brake > 0.3;
    if (isBraking && !braking) brakeEvents++;
    braking = isBraking;
    if (previous && previous.gear !== sample.gear) shifts++;
  }

  const durationS = Math.max(0, samples[samples.length - 1].t - samples[0].t);
  const avgSpeedKmh = speeds.reduce((sum, value) => sum + value, 0) / speeds.length;
  const minSpeed = Math.min(...speeds);
  const maxSpeed = Math.max(...speeds);

  return {
    samples: samples.length,
    durationS: round(durationS, 1),
    distanceKm: round(distanceKm, 2),
    avgSpeedKmh: round(avgSpeedKmh, 1),
    maxSpeedKmh: round(maxSpeedKmh, 1),
    maxRpm: Math.round(maxRpm),
    maxGLateral: round(maxGLateral, 2),
    maxGLongitudinal: round(maxGLongitudinal, 2),
    brakeEvents,
    shifts,
    gearUsage,
    speedBuckets: histogram(speeds, 12, minSpeed, Math.max(minSpeed + 1, maxSpeed)),
    speedRange: [round(minSpeed, 1), round(maxSpeed, 1)],
  };
}

export function formatDynamics(summary: DynamicsSummary): string {
  const rule = "─".repeat(48);
  const gears = Object.entries(summary.gearUsage)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([gear, count]) => `${gear}:${count}`)
    .join("  ");
  return [
    "MERIDIAN // DYNAMICS REPORT",
    rule,
    `  Samples      ${summary.samples}`,
    `  Duration     ${(summary.durationS / 60).toFixed(1)} min`,
    `  Distance     ${summary.distanceKm.toFixed(2)} km`,
    `  Average      ${summary.avgSpeedKmh.toFixed(1)} km/h`,
    `  Peak speed   ${summary.maxSpeedKmh.toFixed(1)} km/h`,
    `  Peak rpm     ${summary.maxRpm}`,
    `  Peak lateral ${summary.maxGLateral.toFixed(2)} g`,
    `  Peak long.   ${summary.maxGLongitudinal.toFixed(2)} g`,
    `  Braking      ${summary.brakeEvents} events`,
    `  Shifts       ${summary.shifts}`,
    `  Gears        ${gears || "—"}`,
    rule,
  ].join("\n");
}

/** Structural validation of an exported report. */
export function reportValid(csv: string): { ok: boolean; rows: number; columns: number; header: boolean } {
  const lines = csv.split("\n").filter((line) => line.trim().length > 0);
  const header = lines[0] === CSV_HEADER;
  const columns = lines[1] ? lines[1].split(",").length : 0;
  return {
    ok: header && lines.length > 1 && columns === CSV_COLUMNS,
    rows: Math.max(0, lines.length - 1),
    columns,
    header,
  };
}
