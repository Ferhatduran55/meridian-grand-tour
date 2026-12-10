import {
  annotate,
  annotationsFor,
  annotationSummary,
  extractTags,
  formatAnnotation,
  NOTE_MAX,
  type Annotation,
} from "@/lib/annotations";
import { queryString } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Annotation inspector — validation, tags and roadbook formatting:
 *
 *   /api/annotations?note=Cold%20start%20at%20dawn%20%23alpine&author=Alex
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const note = queryString(url, "note", "Cold start at dawn, worth the early alarm #alpine #sunrise");
  const author = queryString(url, "author", "Alex Renner");

  const saved: Annotation[] = [
    {
      targetType: "photo",
      targetId: "card-1",
      note: "Last light on the coast road #golden",
      author: "Alex Renner",
      tags: extractTags("Last light on the coast road #golden"),
      at: "2026-01-01T19:24:00.000Z",
    },
    {
      targetType: "leg",
      targetId: "leg-2",
      note: "Ridge pass, snow gates shut at six #alpine",
      author: "Mika Aoyama",
      tags: extractTags("Ridge pass, snow gates shut at six #alpine"),
      at: "2026-01-01T20:10:00.000Z",
    },
    {
      targetType: "photo",
      targetId: "card-1",
      note: "Bring a coat next time #alpine",
      author: "Ingrid Solheim",
      tags: extractTags("Bring a coat next time #alpine"),
      at: "2026-01-01T21:02:00.000Z",
    },
  ];

  const created = annotate({ targetType: "photo", targetId: "card-9", note, author });

  return Response.json(
    {
      ok: true,
      created,
      saved,
      tagsOfNote: extractTags(note),
      forCard: annotationsFor({ type: "photo", id: "card-1" }, saved),
      summary: annotationSummary(saved),
      sample: formatAnnotation(saved[0]),
      samples: {
        noTags: extractTags("no tags here"),
        duplicateTags: extractTags("#road #road #ROAD"),
        punctuation: extractTags("windy! #road, then #gravel."),
        empty: annotate({ targetType: "photo", targetId: "x", note: "   ", author: "A" }),
        tooLong: annotate({ targetType: "photo", targetId: "x", note: "x".repeat(NOTE_MAX + 1), author: "A" }),
        badTarget: annotate({ targetType: "banana" as never, targetId: "x", note: "hi", author: "A" }),
        noTarget: annotate({ targetType: "photo", targetId: "  ", note: "hi", author: "A" }),
        exactLimit: annotate({ targetType: "leg", targetId: "l1", note: "x".repeat(NOTE_MAX), author: "A" }),
        anonymised: annotate({ targetType: "leg", targetId: "l1", note: "hi", author: "   " }),
      },
      rules: {
        tagsExtracted: extractTags("climbing #alpine roads #sunset").join(",") === "alpine,sunset",
        tagsAreLowercased: extractTags("#ROAD")[0] === "road",
        tagsDeduped: extractTags("#road #road #ROAD").length === 1,
        emptyNoteRejected: created.ok === true && (annotate({ targetType: "photo", targetId: "x", note: "", author: "A" }).ok === false),
        tooLongRejected: annotate({ targetType: "photo", targetId: "x", note: "x".repeat(NOTE_MAX + 1), author: "A" }).ok === false,
        exactLimitAccepted: annotate({ targetType: "leg", targetId: "l1", note: "x".repeat(NOTE_MAX), author: "A" }).ok === true,
        badTargetRejected: annotate({ targetType: "banana" as never, targetId: "x", note: "hi", author: "A" }).ok === false,
        noTargetRejected: annotate({ targetType: "photo", targetId: "  ", note: "hi", author: "A" }).ok === false,
        filteringWorks: annotationsFor({ type: "photo", id: "card-1" }, saved).length === 2,
        summaryCounts: annotationSummary(saved).count === 3,
        tagsTallied: annotationSummary(saved).tags["alpine"] === 2,
        formattingHasAuthor: formatAnnotation(saved[0]).includes("Alex Renner"),
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
