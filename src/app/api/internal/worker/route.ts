import { NextResponse, type NextRequest } from "next/server";
import { internalAuthorized } from "@/lib/auth";
import { serviceClient } from "@/lib/supabase/admin";
import { defaultDeps, drainQueue } from "@/lib/pipeline/run";
import { invalidatePublic } from "@/lib/cache";

export const maxDuration = 300;

/** Scheduler endpoint (CRON_SECRET bearer): drains queued/reclaimed tasks within a time budget. */
async function handle(req: NextRequest) {
  if (!internalAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const n = await drainQueue(defaultDeps(serviceClient(), invalidatePublic), { workerId: `cron-${Date.now()}`, maxTasks: 50, timeBudgetMs: 280_000, concurrency: 2 });
  return NextResponse.json({ processed: n });
}
export const GET = handle;
export const POST = handle;
