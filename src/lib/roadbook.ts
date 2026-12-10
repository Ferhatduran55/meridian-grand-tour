/**
 * Roadbook — the journey written down. Legs, photographs and pins merged
 * into one ordered narrative with a summary and a route grade, and a
 * formatted export that reads like something you would actually hand to a
 * passenger. Pure, so the export is identical everywhere.
 */

export type RoadbookLeg = {
  id: string;
  distanceKm: number;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  movingSeconds: number;
  roadName: string;
  weather: string;
  vehicle: string;
  startedAt: string;
  endedAt: string | null;
};

export type RoadbookPhoto = {
  id: string;
  title: string;
  caption?: string | null;
  createdAt: string;
};

export type RoadbookWaypoint = {
  id: string;
  label: string;
  note: string;
  latitude: number;
  longitude: number;
};

export type RoadbookNote = {
  id: string;
  note: string;
  author: string;
  tags: string[];
  at: string;
  targetType: string;
};

export type RoadbookInput = {
  driver: string;
  vehicle: string;
  legs: RoadbookLeg[];
  photos: RoadbookPhoto[];
  waypoints: RoadbookWaypoint[];
  notes?: RoadbookNote[];
};

export type RoadbookEntry = {
  kind: "leg" | "photo" | "waypoint" | "note";
  at: string;
  title: string;
  detail: string;
  distanceKm: number;
};

export type RoadbookSummary = {
  distanceKm: number;
  movingMinutes: number;
  topSpeedKmh: number;
  legs: number;
  photos: number;
  waypoints: number;
  notes: number;
  grade: { label: string; note: string };
};

const pad = (value: number | string, width: number) => String(value).padStart(width, " ");

function clockOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Everything that happened, in the order it happened. */
export function roadbookEntries(input: RoadbookInput): RoadbookEntry[] {
  const entries: RoadbookEntry[] = [];
  for (const leg of input.legs) {
    entries.push({
      kind: "leg",
      at: leg.startedAt,
      title: leg.roadName || "Unnamed road",
      detail: `${leg.distanceKm.toFixed(1)} km · peak ${Math.round(leg.topSpeedKmh)} km/h · ${leg.weather.toLowerCase()}`,
      distanceKm: leg.distanceKm,
    });
  }
  for (const photo of input.photos) {
    entries.push({
      kind: "photo",
      at: photo.createdAt,
      title: photo.title,
      detail: photo.caption ?? "trip card",
      distanceKm: 0,
    });
  }
  for (const pin of input.waypoints) {
    entries.push({
      kind: "waypoint",
      at: "",
      title: pin.label,
      detail: pin.note || "pin",
      distanceKm: 0,
    });
  }
  for (const note of input.notes ?? []) {
    entries.push({
      kind: "note",
      at: note.at,
      title: `“${note.note}”`,
      detail: `${note.author}${note.tags.length ? ` · ${note.tags.map((tag) => `#${tag}`).join(" ")}` : ""}`,
      distanceKm: 0,
    });
  }
  return entries.sort((a, b) => {
    if (a.at === b.at) return a.kind.localeCompare(b.kind);
    return a.at.localeCompare(b.at);
  });
}

/** Route grade — data-driven, and honest about what made it good. */
export function routeGrade(distanceKm: number, topSpeedKmh: number, photos: number): {
  label: string;
  note: string;
} {
  if (distanceKm >= 250) return { label: "Continental", note: "a proper crossing" };
  if (distanceKm >= 120) return { label: "Grand tour", note: "several roads in one day" };
  if (distanceKm >= 45) return { label: "Day run", note: "a road worth repeating" };
  if (photos >= 3) return { label: "Photographic", note: "more frames than kilometres" };
  if (distanceKm >= 12) return { label: "Local loop", note: "the roads near home" };
  return { label: "Shakedown", note: "just enough to warm the tyres" };
}

export function roadbookSummary(input: RoadbookInput): RoadbookSummary {
  const distanceKm = input.legs.reduce((sum, leg) => sum + Math.max(0, leg.distanceKm), 0);
  const movingMinutes = input.legs.reduce((sum, leg) => sum + Math.max(0, leg.movingSeconds), 0) / 60;
  const topSpeedKmh = input.legs.reduce((top, leg) => Math.max(top, leg.topSpeedKmh), 0);
  return {
    distanceKm: Number(distanceKm.toFixed(1)),
    movingMinutes: Number(movingMinutes.toFixed(1)),
    topSpeedKmh: Number(topSpeedKmh.toFixed(1)),
    legs: input.legs.length,
    photos: input.photos.length,
    waypoints: input.waypoints.length,
    notes: input.notes?.length ?? 0,
    grade: routeGrade(distanceKm, topSpeedKmh, input.photos.length),
  };
}

/** The shareable export — plain text, fixed-width, no decoration. */
export function formatRoadbook(input: RoadbookInput): string {
  const summary = roadbookSummary(input);
  const entries = roadbookEntries(input);
  const rule = "─".repeat(58);
  const hours = Math.floor(summary.movingMinutes / 60);
  const minutes = Math.round(summary.movingMinutes % 60);

  const lines: string[] = [
    "MERIDIAN // GRAND TOUR — ROADBOOK",
    `${input.driver} · ${input.vehicle}`,
    rule,
    "SUMMARY",
    `  Distance     ${pad(summary.distanceKm.toFixed(1), 8)} km`,
    `  Moving time  ${pad(`${hours} h ${String(minutes).padStart(2, "0")} min`, 8)}`,
    `  Top speed    ${pad(summary.topSpeedKmh.toFixed(0), 8)} km/h`,
    `  Log          ${pad(summary.legs, 3)} legs · ${summary.photos} photos · ${summary.waypoints} pins · ${summary.notes} notes`,
    `  Grade        ${summary.grade.label} — ${summary.grade.note}`,
    rule,
    "LOG",
  ];

  if (entries.length === 0) {
    lines.push("  (nothing logged yet — the roadbook fills as you drive)");
  }
  for (const entry of entries) {
    const stamp = entry.at ? clockOf(entry.at) : "  ·  ";
    lines.push(`  ${stamp}  ${entry.kind.toUpperCase().padEnd(8, " ")} ${entry.title}`);
    if (entry.detail) lines.push(`  ${" ".repeat(5)}          ${entry.detail}`);
  }

  lines.push(rule);
  lines.push("DRIVE LOGGED · ROADTRIP & SOCIAL COMPANION");
  return lines.join("\n");
}
