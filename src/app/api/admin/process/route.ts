import { NextResponse, type NextRequest } from "next/server";
import { requireOwnerApi } from "@/lib/auth";
import { serviceClient } from "@/lib/supabase/admin";
import { defaultDeps, drainQueue } from "@/lib/pipeline/run";
import { invalidatePublic } from "@/lib/cache";

export const maxDuration = 60;

/** Owner-only nudge: process one queued task now (awaited), if no worker picked it up. */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "Server is missing SUPABASE_SERVICE_ROLE_KEY; run the worker instead." }, { status: 503 });
  const n = await drainQueue(defaultDeps(serviceClient(), invalidatePublic), { workerId: `web-nudge-${Date.now()}`, maxTasks: 1, timeBudgetMs: 55_000 });
  return NextResponse.json({ processed: n });
}
