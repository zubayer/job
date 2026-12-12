import { after } from "next/server";
import { serviceClient } from "./supabase/admin";
import { defaultDeps, drainQueue } from "./pipeline/run";
import { invalidatePublic } from "./cache";

/**
 * Start processing right after the response is sent (Vercel keeps the function alive
 * via waitUntil). The task is already persisted, so if this run dies, the worker or the
 * scheduled endpoint reclaims it after the lease expires — nothing relies on memory.
 */
export function kickQueue(maxTasks = 1) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  after(async () => {
    try {
      await drainQueue(defaultDeps(serviceClient(), invalidatePublic), { workerId: `web-after-${Date.now()}`, maxTasks, timeBudgetMs: 55_000 });
    } catch (e) {
      console.error("[kick] processing failed; task remains queued", e);
    }
  });
}
