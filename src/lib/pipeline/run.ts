/**
 * Task processing with persistence: import/refresh (full extraction) and recheck
 * (availability/status). Writes go through the service role on the server only, and
 * the job bundle is committed atomically by the commit_job_bundle SQL function.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { EXTRACTOR_VERSION, serverConfig } from "../config";
import { canonicalKey, hostOf, normalizeUrl, registrableDomain } from "../core/url";
import { slugify, truncate } from "../core/text";
import { detectClosed } from "../core/timing";
import { DbQueue, type ImportTask } from "../queue/db-queue";
import { FetchError, SafeFetcher, type JobFetcher } from "./fetcher";
import { getExtractor, type StructuredExtractor } from "./extractor";
import { getSearchProvider, type SearchProvider } from "./search";
import { OfficialLogoResolver, type LogoResolver } from "./logo";
import { gatherJob, hash } from "./gather";
import { parseHtml } from "./parse";
import { fetchAtsPosting, findWorkdayByReqId, matchAts, matchWorkdayAlias } from "./ats";
import { trustRank } from "./build";

export interface RunDeps {
  db: SupabaseClient;
  fetcher: JobFetcher;
  extractor: StructuredExtractor | null;
  search: SearchProvider | null;
  logo: LogoResolver;
  now: () => Date;
  /** Called with affected job slugs after public data changes (cache invalidation). */
  onPublicChange?: (slugs: string[]) => Promise<void>;
}

export function defaultDeps(db: SupabaseClient, onPublicChange?: RunDeps["onPublicChange"]): RunDeps {
  return { db, fetcher: new SafeFetcher(), extractor: getExtractor(), search: getSearchProvider(), logo: new OfficialLogoResolver(), now: () => new Date(), onPublicChange };
}

class PermanentError extends Error {}

/** Fields an owner can lock; locked values survive refreshes. */
export const LOCKABLE_FIELDS = [
  "title", "organization_name", "job_family", "summary", "location_text", "city", "region", "country", "work_mode", "employment_type",
  "posted_at", "deadline_date", "deadline_at", "deadline_timezone", "deadline_precision", "deadline_type", "review_begins_at",
  "status", "application_url", "citizenship", "permanent_residency", "work_authorization", "sponsorship", "opt_cpt",
  "clearance", "export_control", "eligibility_summary", "letters_required", "letter_count", "reference_contact_count",
  "degree_required", "salary_min", "salary_max", "salary_currency", "salary_period", "skills", "requisition_id",
] as const;

async function aiSpentToday(db: SupabaseClient): Promise<number> {
  const since = new Date(); since.setUTCHours(0, 0, 0, 0);
  const { data } = await db.from("import_tasks").select("metrics").gte("updated_at", since.toISOString()).limit(2000);
  return (data ?? []).reduce((sum, r) => sum + Number((r.metrics as Record<string, number>)?.cost_usd ?? 0), 0);
}

function nextCheckAt(now: Date, deadlineCutoff: string | null, failures = 0): string {
  const hours = failures > 0 ? Math.min(24, 2 ** failures) : deadlineCutoff && new Date(deadlineCutoff).getTime() - now.getTime() < 7 * 86400_000 ? 12 : 24;
  return new Date(now.getTime() + hours * 3600_000).toISOString();
}

async function upsertOrganization(deps: RunDeps, org: { name: string | null; domain: string | null; websiteUrl: string | null; structuredLogo: string | null }): Promise<string | null> {
  if (!org.name) return null;
  const { db } = deps;
  let existing: { id: string; enriched_at: string | null; logo_url: string | null } | null = null;
  if (org.domain) {
    const { data } = await db.from("organizations").select("id, enriched_at, logo_url").ilike("official_domain", org.domain).maybeSingle();
    existing = data;
  }
  if (!existing) {
    const { data } = await db.from("organizations").select("id, enriched_at, logo_url").ilike("name", org.name).is("official_domain", null).limit(1).maybeSingle();
    existing = data;
  }
  let id = existing?.id ?? null;
  if (!id) {
    const slug = `${slugify(org.name, 50)}-${hash(org.domain ?? org.name).slice(0, 5)}`;
    const { data, error } = await db.from("organizations").insert({ slug, name: org.name, official_domain: org.domain, website_url: org.websiteUrl }).select("id").single();
    if (error) {
      // Race with a concurrent import: re-read.
      const { data: again } = await db.from("organizations").select("id").or(`official_domain.ilike.${org.domain ?? "__none__"},slug.eq.${slug}`).limit(1).maybeSingle();
      if (!again) throw error;
      id = again.id;
    } else id = data.id;
  }

  // Enrichment (cached ~30 days): official homepage description + permitted logo.
  const stale = !existing?.enriched_at || Date.now() - new Date(existing.enriched_at).getTime() > 30 * 86400_000;
  if (stale) {
    const patch: Record<string, unknown> = { enriched_at: new Date().toISOString() };
    let homepage = null;
    let homepageUrl: string | null = null;
    if (org.domain) {
      for (const candidate of [org.websiteUrl, `https://www.${org.domain}`, `https://${org.domain}`].filter(Boolean) as string[]) {
        try {
          const res = await deps.fetcher.fetch(candidate, { accept: "html", timeoutMs: 10000, maxBytes: 1_500_000 });
          if (registrableDomain(hostOf(res.url)) !== org.domain) continue; // redirected off the official domain
          homepage = parseHtml(res.body, res.url);
          homepageUrl = res.url;
          break;
        } catch { /* try next */ }
      }
    }
    if (homepage?.metaDescription && homepage.metaDescription.length > 40) {
      patch.overview = truncate(homepage.metaDescription, 400);
      patch.overview_source_url = homepageUrl;
    }
    const logo = deps.logo.resolve({ structuredLogo: org.structuredLogo, officialDomain: org.domain, homepage, homepageUrl });
    if (logo && !existing?.logo_url) { patch.logo_url = logo.url; patch.logo_source = logo.source; }
    if (homepageUrl) patch.website_url = homepageUrl;
    await db.from("organizations").update(patch).eq("id", id);
  }
  return id;
}

export async function processTask(task: ImportTask, deps: RunDeps): Promise<void> {
  const queue = new DbQueue(deps.db);
  const started = Date.now();
  try {
    if (task.kind === "recheck") await runRecheck(task, deps, queue);
    else await runImport(task, deps, queue, started);
  } catch (e) {
    const transient = e instanceof FetchError ? e.transient : !(e instanceof PermanentError) && ((e as { transient?: boolean }).transient ?? true);
    const message = e instanceof Error ? e.message : String(e);
    if (transient) {
      const outcome = await queue.retryLater(task, e instanceof FetchError ? e.code : "transient_error", message);
      if (outcome === "dead" && task.job_id) await markInaccessible(deps, task.job_id, message);
    } else {
      await queue.complete(task.id, { state: "needs_attention", stage: "needs_attention", failure_code: "error", failure_message: message.slice(0, 500) });
    }
  }
}

async function runImport(task: ImportTask, deps: RunDeps, queue: DbQueue, started: number) {
  const cfg = serverConfig();
  const { db } = deps;
  await queue.setStage(task.id, "fetching");

  const outcome = await gatherJob(task.url, {
    fetcher: deps.fetcher,
    extractor: deps.extractor,
    search: deps.search,
    aiBudgetOk: async () => (await aiSpentToday(db)) < cfg.llm.dailyBudgetUsd,
    now: deps.now,
    displayTz: cfg.displayTz,
    maxSearchCalls: cfg.search.maxCallsPerImport,
  });

  if (outcome.kind === "rejected") {
    if (outcome.retryable && task.attempts < task.max_attempts) {
      await queue.retryLater(task, outcome.code, outcome.message);
      return;
    }
    if (task.job_id) {
      // Refresh of an existing job failed: never unpublish or close because of it.
      if (outcome.retryable) await markInaccessible(deps, task.job_id, outcome.message);
    }
    await queue.complete(task.id, {
      state: "needs_attention", stage: "needs_attention", failure_code: outcome.code, failure_message: outcome.message,
      notes: outcome.notes, metrics: { duration_ms: Date.now() - started, ...outcome.usage },
    });
    return;
  }

  await queue.setStage(task.id, "verifying");
  const { draft } = outcome;

  // Duplicate check: same canonical URL or same employer + requisition ID.
  let jobId = task.job_id;
  let existing: Record<string, unknown> | null = null;
  if (!jobId) {
    const keys = [...new Set([outcome.canonicalKey, canonicalKey(outcome.canonicalUrl), canonicalKey(task.normalized_url)])];
    const { data } = await db.from("jobs").select("id").in("canonical_key", keys).limit(1).maybeSingle();
    if (data) jobId = data.id;
  }

  await queue.setStage(task.id, "enriching");
  const orgId = await upsertOrganization(deps, draft.organization).catch(() => null);
  if (!jobId && orgId && draft.job.requisition_id) {
    const { data } = await db.from("jobs").select("id").eq("organization_id", orgId).ilike("requisition_id", String(draft.job.requisition_id)).limit(1).maybeSingle();
    if (data) { jobId = data.id; outcome.notes.push("Matched an existing job with the same employer and requisition ID."); }
  }
  if (jobId) {
    const { data } = await db.from("jobs").select("*").eq("id", jobId).single();
    existing = data;
  }

  const now = deps.now();
  const jobPayload: Record<string, unknown> = {
    ...draft.job,
    organization_id: orgId,
    canonical_url: outcome.canonicalUrl,
    next_check_at: nextCheckAt(now, (draft.job.deadline_cutoff as string) ?? null),
    consecutive_failures: 0,
    consecutive_gone: 0,
  };

  if (!existing) {
    jobPayload.slug = `${slugify(`${draft.job.title}-${draft.job.organization_name}`, 70)}-${hash(task.normalized_url).slice(0, 6)}`;
    jobPayload.original_url = task.url;
    jobPayload.canonical_key = outcome.canonicalKey;
  } else {
    // Preserve owner-locked fields and owner publication decisions.
    const locked = (existing.locked_fields as string[]) ?? [];
    for (const f of locked) if (f in existing) jobPayload[f] = existing[f];
    const prevState = existing.publication_state as string;
    if (prevState === "hidden" || prevState === "archived") jobPayload.publication_state = prevState;
    else if (prevState === "published" && jobPayload.publication_state !== "published") {
      jobPayload.publication_state = "published";
      outcome.notes.push("Refresh could not fully re-verify identity; the job stays published with previous identity facts. Please review.");
      for (const f of ["title", "organization_name"]) jobPayload[f] = existing[f];
    }
    if (locked.includes("status")) { jobPayload.status = existing.status; jobPayload.status_reason = existing.status_reason; }
  }

  const sourcesPayload = outcome.sources.map((s) => ({
    key: s.key, url: s.url, source_type: s.sourceType, trust_rank: trustRank(s.sourceType), title: truncate(s.title, 200),
    http_status: s.httpStatus, content_hash: s.contentHash, retrieved_at: s.retrievedAt,
    content_text: s.text.slice(0, 200_000), structured: s.structured ? (s.structured.raw as object) : null,
  }));
  for (const lead of outcome.leads.slice(0, 5)) sourcesPayload.push({ key: `lead-${lead.url}`, url: lead.url, source_type: "search_snippet", trust_rank: 5, title: truncate(lead.title, 200), http_status: null, content_hash: null, retrieved_at: now.toISOString(), content_text: truncate(lead.snippet, 400) ?? "", structured: null });

  const { data: committedId, error } = await db.rpc("commit_job_bundle", {
    p_job_id: existing ? (existing.id as string) : null,
    p_expected_revision: existing ? (existing.revision as number) : null,
    p_job: jobPayload,
    p_details: draft.details,
    p_sources: sourcesPayload,
    p_evidence: draft.evidence,
    p_extractor_version: `${EXTRACTOR_VERSION}${outcome.model ? `+${outcome.model}` : "+rules"}`,
    p_event: existing ? "refreshed" : jobPayload.publication_state === "published" ? "imported_published" : "imported_needs_attention",
  });
  if (error) {
    if (error.code === "40001") throw Object.assign(new Error("Owner edited the job during refresh; will retry."), { transient: true });
    if (error.code === "23505") throw new PermanentError("A job with the same identity already exists.");
    throw Object.assign(new Error(`Database commit failed: ${error.message}`), { transient: true });
  }
  const finalId = (committedId as string) ?? (existing?.id as string);

  const published = jobPayload.publication_state === "published";
  const reasons = draft.decision.reasons;
  await queue.complete(task.id, {
    state: published ? "succeeded" : "needs_attention",
    stage: published ? "published" : "needs_attention",
    job_id: finalId,
    failure_code: published ? null : "insufficient_evidence",
    failure_message: published ? null : reasons.join(" "),
    notes: outcome.notes.slice(0, 40),
    metrics: { duration_ms: Date.now() - started, ...outcome.usage },
  });

  if (deps.onPublicChange) {
    const { data } = await db.from("jobs").select("slug").eq("id", finalId).single();
    await deps.onPublicChange(data ? [data.slug] : []).catch(() => undefined);
  }
}

async function markInaccessible(deps: RunDeps, jobId: string, message: string) {
  const { data: job } = await deps.db.from("jobs").select("id, status, locked_fields, consecutive_failures, deadline_cutoff").eq("id", jobId).single();
  if (!job) return;
  const failures = (job.consecutive_failures ?? 0) + 1;
  const statusLocked = (job.locked_fields ?? []).includes("status");
  const now = deps.now();
  await deps.db.from("jobs").update({
    ...(statusLocked ? {} : { status: failures >= 5 ? "unverified" : "inaccessible", status_reason: failures >= 5 ? `Official source unreachable on ${failures} consecutive checks; status is stale.` : `Temporarily inaccessible: ${truncate(message, 160)}` }),
    consecutive_failures: failures,
    checked_at: now.toISOString(),
    next_check_at: nextCheckAt(now, job.deadline_cutoff, failures),
  }).eq("id", jobId);
  await deps.db.from("source_checks").insert({ job_id: jobId, http_status: null, outcome: "inaccessible", evidence: truncate(message, 300) });
}

/**
 * Recheck: lightweight availability/status check. Never closes a job because of a
 * temporary failure (403/429/5xx/timeout). Closure requires closure wording on the
 * official page, or "gone" (404/410 / delisted from ATS) on two consecutive checks.
 * If the content changed, a full refresh is queued (which preserves owner locks).
 */
async function runRecheck(task: ImportTask, deps: RunDeps, queue: DbQueue) {
  const { db } = deps;
  if (!task.job_id) { await queue.complete(task.id, { state: "failed", stage: "failed", failure_code: "no_job" }); return; }
  const { data: job } = await db.from("jobs").select("*").eq("id", task.job_id).single();
  if (!job) { await queue.complete(task.id, { state: "failed", stage: "failed", failure_code: "job_missing" }); return; }
  const now = deps.now();
  const locked: string[] = job.locked_fields ?? [];
  const { data: lastSrc } = await db.from("sources").select("content_hash").eq("job_id", job.id).eq("trust_rank", 1).order("retrieved_at", { ascending: false }).limit(1).maybeSingle();

  let outcome: "available" | "closed_evidence" | "gone" | "inaccessible" = "available";
  let evidence: string | null = null;
  let httpStatus: number | null = null;
  let contentHash: string | null = null;
  let hasApply = false;

  try {
    const alias = matchAts(job.original_url) ? null : matchWorkdayAlias(job.original_url);
    const ats = matchAts(job.original_url) ?? (alias ? await findWorkdayByReqId(alias, deps.fetcher) : null);
    if (alias && !ats) { outcome = "gone"; evidence = `Job ${alias.reqId} is no longer listed on the employer's Workday board.`; }
    else if (ats) {
      const p = await fetchAtsPosting(ats, deps.fetcher);
      if (!p || !p.activeOnAts) { outcome = "gone"; evidence = "No longer listed as active on the applicant-tracking system."; }
      else { contentHash = hash((p.descriptionText ?? "")); hasApply = true; httpStatus = 200; }
    } else {
      const res = await deps.fetcher.fetch(job.canonical_url ?? job.original_url, { accept: "html" });
      httpStatus = res.status;
      const page = parseHtml(res.body, res.url);
      const closed = detectClosed(page.text);
      if (closed) { outcome = "closed_evidence"; evidence = closed; }
      contentHash = hash((page.postings[0]?.descriptionText ?? "") + page.text);
      hasApply = page.applyLinks.length > 0 || page.postings[0]?.directApply === true;
    }
  } catch (e) {
    const fe = e instanceof FetchError ? e : null;
    httpStatus = fe?.status ?? null;
    if (fe && fe.code === "http_error" && (fe.status === 404 || fe.status === 410)) { outcome = "gone"; evidence = `Official page returned HTTP ${fe.status}.`; }
    else { outcome = "inaccessible"; evidence = e instanceof Error ? e.message : String(e); }
  }

  const patch: Record<string, unknown> = { checked_at: now.toISOString() };
  let event: string | null = null;
  if (outcome === "available") {
    patch.consecutive_failures = 0; patch.consecutive_gone = 0;
    if (!locked.includes("status")) {
      if (hasApply && job.status !== "open") { patch.status = "open"; patch.status_reason = "Official posting is live with an application link."; event = "status_open"; }
      else if (!hasApply && job.status === "inaccessible") { patch.status = "unverified"; patch.status_reason = "Official page reachable; open status not verified."; }
    }
  } else if (outcome === "closed_evidence") {
    if (!locked.includes("status") && job.status !== "closed") { patch.status = "closed"; patch.status_reason = "Official page says the posting is closed."; event = "status_closed"; }
  } else if (outcome === "gone") {
    const gone = (job.consecutive_gone ?? 0) + 1;
    patch.consecutive_gone = gone;
    if (gone >= 2 && !locked.includes("status") && job.status !== "closed") { patch.status = "closed"; patch.status_reason = `${evidence} Confirmed on two consecutive checks.`; event = "status_closed"; }
  } else {
    const failures = (job.consecutive_failures ?? 0) + 1;
    patch.consecutive_failures = failures;
    if (!locked.includes("status")) {
      patch.status = failures >= 5 ? "unverified" : "inaccessible";
      patch.status_reason = failures >= 5 ? `Official source unreachable on ${failures} consecutive checks; status is stale.` : `Temporarily inaccessible: ${truncate(evidence, 160)}`;
    }
  }
  patch.next_check_at = nextCheckAt(now, job.deadline_cutoff, outcome === "inaccessible" ? (patch.consecutive_failures as number) : outcome === "gone" ? 1 : 0);

  await db.from("jobs").update(patch).eq("id", job.id);
  await db.from("source_checks").insert({ job_id: job.id, http_status: httpStatus, outcome, evidence: truncate(evidence, 300), next_check_at: patch.next_check_at });
  if (event) await db.from("job_revisions").insert({ job_id: job.id, actor: "worker", event, changes: { status: patch.status, reason: patch.status_reason } });

  // Content changed → queue a full refresh (locks are respected there).
  if (outcome === "available" && contentHash && lastSrc?.content_hash && contentHash !== lastSrc.content_hash) {
    await queue.enqueue({ kind: "refresh", url: job.original_url, normalizedUrl: normalizeUrl(job.original_url), idempotencyKey: `job:${job.id}`, jobId: job.id }).catch(() => undefined);
  }
  await queue.complete(task.id, { state: "succeeded", stage: "done", notes: [`Recheck: ${outcome}${evidence ? ` — ${truncate(evidence, 160)}` : ""}`] });
  if (deps.onPublicChange && (event || patch.status !== undefined)) await deps.onPublicChange([job.slug]).catch(() => undefined);
}

/** Enqueue rechecks for published jobs that are due (deadline-near first). */
export async function enqueueDueRechecks(db: SupabaseClient, limit: number): Promise<number> {
  const queue = new DbQueue(db);
  const { data } = await db.from("jobs").select("id, original_url, deadline_cutoff, status")
    .eq("publication_state", "published").neq("status", "closed")
    .lte("next_check_at", new Date().toISOString())
    .order("deadline_cutoff", { ascending: true, nullsFirst: false })
    .limit(limit);
  let n = 0;
  for (const j of data ?? []) {
    // Skip jobs whose stated deadline passed more than 30 days ago.
    if (j.deadline_cutoff && Date.now() - new Date(j.deadline_cutoff).getTime() > 30 * 86400_000) continue;
    const { existing } = await queue.enqueue({ kind: "recheck", url: j.original_url, normalizedUrl: normalizeUrl(j.original_url), idempotencyKey: `job:${j.id}`, jobId: j.id });
    if (!existing) n++;
  }
  return n;
}

/** Process queued tasks until the time budget runs out (used by cron route and worker --once). */
export async function drainQueue(deps: RunDeps, opts: { workerId: string; maxTasks: number; timeBudgetMs: number; concurrency?: number }): Promise<number> {
  const queue = new DbQueue(deps.db);
  const deadline = Date.now() + opts.timeBudgetMs;
  let processed = 0;
  const lastHit = new Map<string, number>();
  while (processed < opts.maxTasks && Date.now() < deadline - 20_000) {
    const tasks = await queue.claim(opts.workerId, Math.min(opts.concurrency ?? 1, opts.maxTasks - processed));
    if (!tasks.length) break;
    await Promise.all(tasks.map(async (t) => {
      // Polite per-domain throttling.
      const d = registrableDomain(hostOf(t.url));
      const wait = (lastHit.get(d) ?? 0) + serverConfig().limits.perDomainDelayMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastHit.set(d, Date.now());
      await processTask(t, deps);
    }));
    processed += tasks.length;
  }
  return processed;
}
