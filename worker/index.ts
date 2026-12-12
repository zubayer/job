/**
 * Dedicated background worker: `npm run worker` (long-running) or `npm run worker:once`
 * (drain the queue and exit — suitable for a scheduled job). Safe to run several
 * instances: tasks are claimed with SKIP LOCKED and leases expire if a worker dies.
 */
import { hostname } from "node:os";

// Load .env.local / .env for local development (Node 20.12+). Hosted workers use real env vars.
for (const f of [".env.local", ".env"]) { try { process.loadEnvFile(f); } catch { /* optional */ } }

import { serviceClient } from "../src/lib/supabase/admin";
import { defaultDeps, drainQueue, enqueueDueRechecks, processTask } from "../src/lib/pipeline/run";
import { DbQueue } from "../src/lib/queue/db-queue";
import { serverConfig } from "../src/lib/config";

const cfg = serverConfig();
const workerId = `${hostname()}:${process.pid}`;
const once = process.argv.includes("--once");
let stopping = false;

async function revalidate(slugs: string[]) {
  if (!cfg.cronSecret || !cfg.siteUrl) return;
  await fetch(`${cfg.siteUrl}/api/internal/revalidate`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.cronSecret}`, "content-type": "application/json" },
    body: JSON.stringify({ slugs }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => undefined);
}

async function main() {
  const db = serviceClient();
  const deps = defaultDeps(db, revalidate);
  const mode = [deps.extractor ? `AI:${deps.extractor.name}` : "AI:off (degraded)", deps.search ? `search:${deps.search.name}` : "search:off (degraded)"].join(", ");
  console.log(`[worker ${workerId}] started (${once ? "once" : "loop"}; ${mode})`);

  if (once) {
    const due = await enqueueDueRechecks(db, cfg.limits.recheckBatch);
    const n = await drainQueue(deps, { workerId, maxTasks: 500, timeBudgetMs: 50 * 60_000, concurrency: cfg.limits.workerConcurrency });
    console.log(`[worker] queued ${due} rechecks, processed ${n} tasks`);
    return;
  }

  const queue = new DbQueue(db);
  let lastRecheckScan = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastRecheckScan > 15 * 60_000) {
        const due = await enqueueDueRechecks(db, cfg.limits.recheckBatch);
        if (due) console.log(`[worker] queued ${due} due rechecks`);
        lastRecheckScan = Date.now();
      }
      const tasks = await queue.claim(workerId, cfg.limits.workerConcurrency);
      if (!tasks.length) { await new Promise((r) => setTimeout(r, cfg.limits.workerPollMs)); continue; }
      await Promise.all(tasks.map(async (t) => {
        const t0 = Date.now();
        await processTask(t, deps);
        console.log(`[worker] ${t.kind} ${t.id} done in ${Date.now() - t0}ms`);
      }));
    } catch (e) {
      console.error("[worker] loop error:", e instanceof Error ? e.message : e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  console.log("[worker] stopped");
}

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { stopping = true; console.log(`[worker] ${sig} received, finishing current tasks…`); });

main().catch((e) => { console.error(e); process.exit(1); });
