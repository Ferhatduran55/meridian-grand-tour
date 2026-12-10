import { dispatch } from "@/lib/lobby";
import { actionLimiter, clientKey } from "@/lib/spatial";
import type { Action } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!actionLimiter.check(clientKey(request))) {
    return Response.json(
      { ok: false, error: "Too many actions — slow down a moment." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  const action = body as Action;
  if (!action || typeof action.type !== "string") {
    return Response.json({ ok: false, error: "Missing action type" }, { status: 400 });
  }

  const result = await dispatch(action);
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
