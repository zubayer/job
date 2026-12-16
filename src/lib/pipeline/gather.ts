/**
 * Retrieval + reconciliation for one URL, independent of the database so it can be
 * tested with fixtures: fetch official source (ATS API / page), parse, optionally
 * render, optionally run AI extraction, optionally search for missing facts, build.
 */
import { createHash } from "node:crypto";
import { canonicalKey, hostOf, isAggregatorHost, isAtsHost, normalizeUrl, registrableDomain } from "../core/url";
import { normalizeForMatch } from "../core/text";
import { FetchError, renderWithService, type JobFetcher } from "./fetcher";
import { classifyPage, parseHtml, type PageKind, type ParsedPage, type StructuredPosting } from "./parse";
import { fetchAtsPosting, findWorkdayByReqId, matchAts, matchWorkdayAlias } from "./ats";
import type { StructuredExtractor } from "./extractor";
import type { SearchProvider, SearchResult } from "./search";
import { buildJobDraft, type JobDraft, type SourceDoc } from "./build";
import { detectClosed } from "../core/timing";

export interface GatherDeps {
  fetcher: JobFetcher;
  extractor: StructuredExtractor | null;
  search: SearchProvider | null;
  /** Returns false when the daily AI budget is exhausted. */
  aiBudgetOk: () => Promise<boolean>;
  now: () => Date;
  displayTz: string;
  maxSearchCalls: number;
}

export type GatherOutcome =
  | { kind: "draft"; draft: JobDraft; sources: SourceDoc[]; canonicalUrl: string; canonicalKey: string; leads: SearchResult[]; notes: string[]; usage: { input_tokens: number; output_tokens: number; cost_usd: number; search_calls: number; llm_calls: number }; model: string | null }
  | { kind: "rejected"; code: string; message: string; retryable: boolean; notes: string[]; usage: { search_calls: number; llm_calls: number; cost_usd: number } };

export const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

const ID_TOKEN = /(?:^|[/=_-])((?:JR|R|REQ|JOB)?-?\d{4,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:$|[/?&#_-])/i;

export async function gatherJob(rawUrl: string, deps: GatherDeps): Promise<GatherOutcome> {
  const notes: string[] = [];
  const usage = { input_tokens: 0, output_tokens: 0, cost_usd: 0, search_calls: 0, llm_calls: 0 };
  const now = deps.now();
  const url = normalizeUrl(rawUrl);
  const reject = (code: string, message: string, retryable = false): GatherOutcome => ({ kind: "rejected", code, message, retryable, notes, usage });

  // 1) Official structured source: ATS public API when the URL is a known ATS posting.
  let structured: StructuredPosting | null = null;
  let atsUrl: string | null = null;
  let ats = matchAts(url);
  // Alias career sites (JavaScript-only pages) → the employer's own Workday board, by requisition ID.
  const alias = ats ? null : matchWorkdayAlias(url);
  if (alias) {
    try {
      ats = await findWorkdayByReqId(alias, deps.fetcher);
      if (ats) notes.push(`Read job ${alias.reqId} from the employer's Workday board (${alias.host}); the career-site page only shows details after JavaScript runs.`);
      else notes.push(`Job ${alias.reqId} was not found on the employer's Workday board (${alias.host}).`);
    } catch (e) {
      notes.push(`Workday lookup for ${alias.reqId} failed (${e instanceof Error ? e.message : "error"}).`);
    }
  }
  if (ats) {
    try {
      structured = await fetchAtsPosting(ats, deps.fetcher);
      atsUrl = ats.apiUrl;
      if (!structured) return reject("ats_not_listed", "The applicant-tracking system no longer lists this job (it may be closed or removed).");
    } catch (e) {
      if (e instanceof FetchError && e.status === 404) return reject("not_found", "The applicant-tracking system reports this job does not exist (HTTP 404).");
      notes.push(`ATS API unavailable (${e instanceof Error ? e.message : "error"}); falling back to the page.`);
    }
  }

  // 2) The page itself.
  let page: ParsedPage | null = null;
  let finalUrl = url;
  let httpStatus: number | null = null;
  let fetchError: FetchError | null = null;
  try {
    const res = await deps.fetcher.fetch(url, { accept: "html" });
    finalUrl = res.url;
    httpStatus = res.status;
    page = parseHtml(res.body, res.url);
  } catch (e) {
    fetchError = e instanceof FetchError ? e : new FetchError("network_error", e instanceof Error ? e.message : String(e));
  }

  // JS-heavy page: little text and no structured data → optional compliant renderer.
  if (page && !structured && page.postings.length === 0 && page.text.length < 600) {
    const rendered = await renderWithService(finalUrl).catch(() => null);
    if (rendered) { page = parseHtml(rendered, finalUrl); notes.push("Page rendered with the configured rendering service."); }
    else notes.push("Page has little server-rendered text; a rendering service is not configured (RENDERER_URL).");
  }

  if (!page && !structured) {
    const fe = fetchError!;
    if (fe.code === "bad_content_type" && /pdf/i.test(fe.message)) return reject("pdf_posting", "This link is a PDF. PDF postings are not parsed yet; link the HTML posting page if one exists.");
    // Blocked/inaccessible: try to locate the exact same job elsewhere on the official domain.
    if (deps.search) {
      const alt = await findExactJobViaSearch(url, deps, usage).catch(() => null);
      if (alt) { page = alt.page; finalUrl = alt.url; httpStatus = 200; notes.push(`Original link was inaccessible (${fe.message}); used the same job on ${alt.url}.`); }
    }
    if (!page) {
      const retryable = fe.transient;
      const why = fe.code === "robots_disallowed" ? fe.message
        : fe.code === "blocked_address" || fe.code === "invalid_url" ? `This address cannot be fetched: ${fe.message}`
        : fe.code === "http_error" && fe.status === 404 ? "The page was not found (HTTP 404)."
        : fe.code === "http_error" && (fe.status === 401 || fe.status === 403) ? `The site refused automated access (HTTP ${fe.status}). Logins and bot checks are not bypassed.`
        : fe.message;
      return reject(fe.code === "http_error" ? `http_${fe.status}` : fe.code, why, retryable);
    }
  }

  // 3) Structured data from the page if no ATS API.
  let pageKind: PageKind = "single_job";
  if (page) {
    const cls = classifyPage(page);
    pageKind = structured ? "single_job" : cls.kind;
    if (!structured && page.postings.length === 1) structured = page.postings[0];
    // A filled/removed posting often leaves a near-empty page: say so plainly.
    if (pageKind !== "single_job") {
      const closed = detectClosed([page.h1, page.title, page.text].filter(Boolean).join("\n"));
      if (closed && !structured) {
        // Some career sites (e.g. Phenom-based ones) serve a "filled" placeholder to non-browser
        // clients and load the real job with JavaScript, so this is not proof the job is closed.
        return reject("closed_or_js_page", `The page JobFeed received says: "${closed}" If the job is still open in your browser, this site loads job details with JavaScript. Tap Apply on the job page and paste the application-system link (for example a myworkdayjobs.com URL) instead. Nothing was published.`);
      }
    }
    if (pageKind === "multi_job" || pageKind === "listing" || pageKind === "not_job") {
      return reject(pageKind === "not_job" ? "not_a_job" : pageKind, cls.reason);
    }
  }

  const host = hostOf(finalUrl);
  const primary: SourceDoc = {
    key: "primary",
    url: atsUrl && !page ? atsUrl : finalUrl,
    sourceType: isAggregatorHost(host) ? "aggregator" : structured && structured.source !== "json_ld" && !page ? "ats_api" : "official_posting",
    httpStatus: httpStatus ?? 200,
    title: page?.title ?? structured?.title ?? null,
    text: page?.text ?? structured?.descriptionText ?? "",
    page,
    structured,
    retrievedAt: now.toISOString(),
    contentHash: hash((structured?.descriptionText ?? "") + (page?.text ?? "")),
  };
  if (primary.sourceType === "aggregator") notes.push("This link is a job aggregator; the official employer posting is needed for automatic publishing.");

  // 4) AI extraction (optional; budgeted).
  let extraction = null;
  let model: string | null = null;
  if (deps.extractor) {
    if (await deps.aiBudgetOk()) {
      try {
        const r = await deps.extractor.extract({
          sourceId: primary.key,
          url: primary.url,
          text: [structured?.descriptionText ? `STRUCTURED DESCRIPTION:\n${structured.descriptionText}` : "", `PAGE TEXT:\n${primary.text}`].filter(Boolean).join("\n\n"),
          hints: { title: structured?.title ?? page?.h1 ?? null, organization: structured?.organizationName ?? page?.ogSiteName ?? null, datePosted: structured?.datePosted ?? null, validThrough: structured?.validThrough ?? null },
        });
        extraction = r.data;
        model = r.model;
        usage.input_tokens += r.usage.input_tokens; usage.output_tokens += r.usage.output_tokens; usage.cost_usd += r.usage.cost_usd; usage.llm_calls++;
      } catch (e) {
        if ((e as { transient?: boolean }).transient) throw e; // retry the task later
        notes.push(`AI extraction failed (${e instanceof Error ? e.message.slice(0, 160) : "error"}); used direct extraction only.`);
      }
    } else notes.push("Daily AI budget reached; used direct extraction only.");
  } else notes.push("Degraded mode: no AI provider configured; used structured data and rule-based extraction only.");

  // 5) Build once to learn what's missing, then search official sources for missing timing.
  const supplementary: SourceDoc[] = [];
  const leads: SearchResult[] = [];
  let draft = buildJobDraft({ submittedUrl: rawUrl, primary, pageKind, extraction, supplementary, now, displayTz: deps.displayTz });
  const missingTiming = !draft.job.deadline_date && draft.job.deadline_type === "not_specified";
  if (deps.search && missingTiming && draft.decision.publish && usage.search_calls < deps.maxSearchCalls) {
    try {
      const officialDomains = new Set([draft.organization.domain, isAtsHost(host) || isAggregatorHost(host) ? null : registrableDomain(host)].filter(Boolean) as string[]);
      const q = `"${draft.job.title}" "${draft.job.organization_name}"${draft.job.requisition_id ? ` ${draft.job.requisition_id}` : ""}`;
      usage.search_calls++;
      const results = await deps.search.search(q, { count: 8 });
      for (const r of results) {
        const rd = registrableDomain(hostOf(r.url));
        if (canonicalKey(r.url) === canonicalKey(finalUrl)) continue;
        if (!officialDomains.has(rd)) { leads.push(r); continue; }
        try {
          const res = await deps.fetcher.fetch(r.url, { accept: "html" });
          const p = parseHtml(res.body, res.url);
          // Must be the exact job: title (and requisition ID when known) present.
          const t = normalizeForMatch(p.text);
          const sameJob = t.includes(normalizeForMatch(String(draft.job.title))) && (!draft.job.requisition_id || t.includes(normalizeForMatch(String(draft.job.requisition_id))));
          if (!sameJob) continue;
          supplementary.push({ key: `supp${supplementary.length}`, url: res.url, sourceType: "official_employer", httpStatus: res.status, title: p.title, text: p.text, page: p, structured: null, retrievedAt: deps.now().toISOString(), contentHash: hash(p.text) });
          if (supplementary.length >= 2) break;
        } catch { /* ignore unreachable leads */ }
      }
      if (supplementary.length) draft = buildJobDraft({ submittedUrl: rawUrl, primary, pageKind, extraction, supplementary, now, displayTz: deps.displayTz });
    } catch (e) {
      notes.push(`Search unavailable (${e instanceof Error ? e.message.slice(0, 120) : "error"}).`);
    }
  } else if (!deps.search && missingTiming) {
    notes.push("Degraded mode: no search provider configured; missing deadline was not researched.");
  }

  const canonical = page?.canonical && registrableDomain(hostOf(page.canonical)) === registrableDomain(host) ? normalizeUrl(page.canonical) : normalizeUrl(finalUrl);
  return {
    kind: "draft", draft, sources: [primary, ...supplementary], canonicalUrl: canonical, canonicalKey: canonicalKey(url),
    leads, notes: [...notes, ...draft.notes], usage, model,
  };
}

/** Locate the exact job (same ID token) on an official domain when the link is inaccessible. */
async function findExactJobViaSearch(url: string, deps: GatherDeps, usage: { search_calls: number }): Promise<{ url: string; page: ParsedPage } | null> {
  const token = ID_TOKEN.exec(new URL(url).pathname + new URL(url).search)?.[1];
  if (!token || !deps.search || usage.search_calls >= deps.maxSearchCalls) return null;
  usage.search_calls++;
  const domain = registrableDomain(hostOf(url));
  const results = await deps.search.search(`"${token}" ${isAtsHost(domain) ? "" : `site:${domain}`}`.trim(), { count: 6 });
  for (const r of results) {
    if (canonicalKey(r.url) === canonicalKey(url) || isAggregatorHost(hostOf(r.url))) continue;
    try {
      const res = await deps.fetcher.fetch(r.url, { accept: "html" });
      const page = parseHtml(res.body, res.url);
      if (page.text.includes(token) || page.postings.some((p) => p.requisitionId === token)) return { url: res.url, page };
    } catch { /* try next */ }
  }
  return null;
}
