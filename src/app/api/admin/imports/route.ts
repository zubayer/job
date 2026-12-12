import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOwnerApi } from "@/lib/auth";
import { canonicalKey, normalizeUrl, parseSubmittedUrl, UrlValidationError } from "@/lib/core/url";
import { isBlockedHostname } from "@/lib/core/ssrf";
import { DbQueue } from "@/lib/queue/db-queue";
import { kickQueue } from "@/lib/kick";
import { serverConfig } from "@/lib/config";

export const maxDuration = 60;
const Body = z.object({ url: z.string().min(1).max(2048) });

/** Owner-only: validate and enqueue one URL; returns 202 with the task ID. */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send JSON: { url }" }, { status: 400 });

  let url: URL;
  try { url = parseSubmittedUrl(parsed.data.url); } catch (e) {
    return NextResponse.json({ error: e instanceof UrlValidationError ? e.message : "Invalid URL", code: e instanceof UrlValidationError ? e.code : "invalid_url" }, { status: 422 });
  }
  if (isBlockedHostname(url.hostname)) return NextResponse.json({ error: "That address is not allowed.", code: "blocked_address" }, { status: 422 });

  const { supabase, userId } = auth;
  // Rate limit (per owner, rolling hour).
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await supabase.from("import_tasks").select("id", { count: "exact", head: true }).eq("created_by", userId).gte("created_at", since);
  if ((count ?? 0) >= serverConfig().limits.importsPerHour) return NextResponse.json({ error: "Import rate limit reached. Try again later." }, { status: 429 });

  const normalized = normalizeUrl(url);
  const key = canonicalKey(url);
  const { data: existingJob } = await supabase.from("jobs").select("id, slug, publication_state").eq("canonical_key", key).maybeSingle();
  if (existingJob) {
    return NextResponse.json({ duplicate: true, jobId: existingJob.id, slug: existingJob.slug, message: "This job is already saved. Use Refresh on the job to re-check it." }, { status: 200 });
  }

  const queue = new DbQueue(supabase);
  const { task, existing } = await queue.enqueue({ kind: "import", url: url.toString(), normalizedUrl: normalized, idempotencyKey: `url:${key}`, createdBy: userId });
  kickQueue(1);
  return NextResponse.json({ taskId: task.id, state: task.state, stage: task.stage, existing }, { status: 202 });
}

/** Owner-only: recent tasks for the import queue / inbox. */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.supabase.from("import_tasks")
    .select("id, kind, url, state, stage, attempts, max_attempts, failure_code, failure_message, notes, job_id, created_at, updated_at, run_after, jobs(slug, title, publication_state)")
    .order("created_at", { ascending: false }).limit(40);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tasks: data });
}
