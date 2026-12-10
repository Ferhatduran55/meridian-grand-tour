/**
 * Annotations — the things a driver writes down while they are still in
 * the moment. Pinned to a photo, a leg or a waypoint, tagged, and printed
 * into the roadbook alongside the rest of the journey.
 *
 * Pure, so validation, tag extraction and formatting are identical
 * everywhere and testable.
 */

export type AnnotateInput = {
  targetType: "photo" | "leg" | "waypoint";
  targetId: string;
  note: string;
  author: string;
};

export type Annotation = {
  targetType: string;
  targetId: string;
  note: string;
  author: string;
  tags: string[];
  at: string;
};

export const NOTE_MAX = 180;
export const TARGET_KINDS = ["photo", "leg", "waypoint"] as const;

/** #hashtags, lower-cased and de-duplicated, in the order they appear. */
export function extractTags(note: string): string[] {
  const matches = note.match(/#[\p{L}\d_-]+/gu) ?? [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const match of matches) {
    const tag = match.slice(1).toLowerCase();
    if (seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

export type AnnotateResult =
  | { ok: true; annotation: Annotation }
  | { ok: false; error: string };

export function annotate(input: AnnotateInput, at: Date = new Date()): AnnotateResult {
  const note = (input.note ?? "").trim();
  const author = (input.author ?? "").trim() || "Traveller";

  if (!TARGET_KINDS.includes(input.targetType)) {
    return { ok: false, error: "Unknown annotation target." };
  }
  if (!input.targetId || !input.targetId.trim()) {
    return { ok: false, error: "Nothing to attach this note to." };
  }
  if (note.length === 0) {
    return { ok: false, error: "Write something first." };
  }
  if (note.length > NOTE_MAX) {
    return { ok: false, error: `Notes are limited to ${NOTE_MAX} characters.` };
  }

  return {
    ok: true,
    annotation: {
      targetType: input.targetType,
      targetId: input.targetId.trim(),
      note,
      author: author.slice(0, 42),
      tags: extractTags(note),
      at: at.toISOString(),
    },
  };
}

export function annotationsFor(
  target: { type: string; id: string },
  list: Annotation[],
): Annotation[] {
  return list.filter((entry) => entry.targetType === target.type && entry.targetId === target.id);
}

/** One line for the roadbook: note, author and any tags not already in it. */
export function formatAnnotation(entry: Annotation): string {
  const missing = entry.tags.filter((tag) => !entry.note.toLowerCase().includes(`#${tag.toLowerCase()}`));
  const tags = missing.length ? ` ${missing.map((tag) => `#${tag}`).join(" ")}` : "";
  return `“${entry.note}” — ${entry.author}${tags}`;
}

export type AnnotationSummary = {
  count: number;
  tags: Record<string, number>;
  longestNote: number;
  authors: string[];
  byTarget: Record<string, number>;
};

export function annotationSummary(list: Annotation[]): AnnotationSummary {
  const tags: Record<string, number> = {};
  const authors = new Set<string>();
  const byTarget: Record<string, number> = {};
  let longestNote = 0;

  for (const entry of list) {
    authors.add(entry.author);
    longestNote = Math.max(longestNote, entry.note.length);
    byTarget[entry.targetType] = (byTarget[entry.targetType] ?? 0) + 1;
    for (const tag of entry.tags) tags[tag] = (tags[tag] ?? 0) + 1;
  }

  return {
    count: list.length,
    tags,
    longestNote,
    authors: [...authors],
    byTarget,
  };
}
