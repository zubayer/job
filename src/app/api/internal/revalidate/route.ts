import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { internalAuthorized } from "@/lib/auth";
import { invalidatePublic } from "@/lib/cache";

/** Called by the standalone worker after it changes public data. */
export async function POST(req: NextRequest) {
  if (!internalAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = z.object({ slugs: z.array(z.string().max(200)).max(100) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  await invalidatePublic(body.data.slugs);
  return NextResponse.json({ ok: true });
}
