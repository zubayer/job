import { NextResponse, type NextRequest } from "next/server";
import { internalAuthorized } from "@/lib/auth";
import { serviceClient } from "@/lib/supabase/admin";
import { defaultDeps, drainQueue, enqueueDueRechecks } from "@/lib/pipeline/run";
import { invalidatePublic } from "@/lib/cache";
import { serverConfig } from "@/lib/config";

export const maxDuration = 300;

/** Daily scheduler endpoint: queue due rechecks (deadline-near first) and process them. */
async function handle(req: NextRequest) {
  if (!internalAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = serviceClient();
  const queued = await enqueueDueRechecks(db, serverConfig().limits.recheckBatch);
  const processed = await drainQueue(defaultDeps(db, invalidatePublic), { workerId: `recheck-${Date.now()}`, maxTasks: 60, timeBudgetMs: 280_000, concurrency: 2 });
  return NextResponse.json({ queued, processed });
}
export const GET = handle;
export const POST = handle;
