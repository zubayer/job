/**
 * Adapters for applicant-tracking systems that publish public, documented job-board
 * APIs. They return the same normalized structure as JSON-LD. Access goes through
 * the SafeFetcher (SSRF controls, robots.txt).
 */
import { htmlToText } from "../core/text";
import type { JobFetcher } from "./fetcher";
import type { StructuredPosting } from "./parse";

export interface AtsMatch {
  ats: "greenhouse" | "lever" | "ashby" | "workday";
  apiUrl: string;
  id: string;
  board: string;
}

export function matchAts(rawUrl: string): AtsMatch | null {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return null; }
  const host = u.hostname.toLowerCase();
  let m: RegExpMatchArray | null;

  if ((host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") && (m = u.pathname.match(/^\/([^/]+)\/jobs\/(\d+)/))) {
    return { ats: "greenhouse", board: m[1], id: m[2], apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(m[1])}/jobs/${m[2]}?pay_transparency=true` };
  }
  if (host === "jobs.lever.co" && (m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i))) {
    return { ats: "lever", board: m[1], id: m[2], apiUrl: `https://api.lever.co/v0/postings/${encodeURIComponent(m[1])}/${m[2]}` };
  }
  if (host === "jobs.ashbyhq.com" && (m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i))) {
    return { ats: "ashby", board: m[1], id: m[2], apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(m[1])}?includeCompensation=true` };
  }
  if ((m = host.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/))) {
    const tenant = m[1];
    const parts = u.pathname.split("/").filter(Boolean);
    const jobIdx = parts.indexOf("job");
    if (jobIdx >= 1) {
      const site = parts[jobIdx - 1];
      const rest = parts.slice(jobIdx).join("/");
      return { ats: "workday", board: tenant, id: parts[parts.length - 1], apiUrl: `https://${host}/wday/cxs/${tenant}/${site}/${rest}` };
    }
  }
  return null;
}

/**
 * Career sites that front a Workday job board but only show job details after JavaScript
 * runs (e.g. Phenom-hosted sites). Their links carry the Workday requisition ID (R1234),
 * so the job can be looked up on the employer's own Workday board instead.
 * Extend with WORKDAY_ALIASES="host=tenant.wdN/site,host2=..." if needed.
 */
const DEFAULT_WORKDAY_ALIASES: Record<string, { host: string; tenant: string; site: string }> = {
  "jpl.jobs": { host: "citjpl.wd5.myworkdayjobs.com", tenant: "citjpl", site: "jobs" },
};

function workdayAliases() {
  const map = { ...DEFAULT_WORKDAY_ALIASES };
  for (const entry of (process.env.WORKDAY_ALIASES ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
    const m = entry.match(/^([a-z0-9.-]+)=([a-z0-9-]+)\.(wd\d+)\/([A-Za-z0-9_-]+)$/i);
    if (m) map[m[1].toLowerCase()] = { host: `${m[2]}.${m[3]}.myworkdayjobs.com`, tenant: m[2], site: m[4] };
  }
  return map;
}

/** For an alias site link like https://www.jpl.jobs/job/R6402/..., return the Workday board and requisition ID. */
export function matchWorkdayAlias(rawUrl: string): { host: string; tenant: string; site: string; reqId: string } | null {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const board = workdayAliases()[host];
  if (!board) return null;
  const req = u.pathname.match(/\/(R\d{3,})(?:\/|$)/i)?.[1];
  return req ? { ...board, reqId: req.toUpperCase() } : null;
}

/** Find the exact requisition on the Workday board (search by ID, then require an exact ID match). */
export async function findWorkdayByReqId(alias: NonNullable<ReturnType<typeof matchWorkdayAlias>>, fetcher: JobFetcher): Promise<AtsMatch | null> {
  const res = await fetcher.fetch(`https://${alias.host}/wday/cxs/${alias.tenant}/${alias.site}/jobs`, {
    accept: "json", method: "POST", body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: alias.reqId }),
  });
  const data = JSON.parse(res.body) as { jobPostings?: { externalPath?: string; bulletFields?: string[] }[] };
  const hit = (data.jobPostings ?? []).find((p) =>
    (p.externalPath ?? "").toUpperCase().endsWith(`_${alias.reqId}`) || (p.bulletFields ?? []).some((b) => b.toUpperCase() === alias.reqId));
  if (!hit?.externalPath) return null;
  const path = hit.externalPath.startsWith("/") ? hit.externalPath : `/${hit.externalPath}`;
  return { ats: "workday", board: alias.tenant, id: alias.reqId, apiUrl: `https://${alias.host}/wday/cxs/${alias.tenant}/${alias.site}${path}` };
}

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function splitLocation(name: string | null) {
  if (!name) return [];
  const parts = name.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) return [{ city: parts[0], region: parts[1], country: parts.slice(2).join(", "), worksite: null }];
  if (parts.length === 2) return [{ city: parts[0], region: parts[1], country: null, worksite: null }];
  return [{ city: null, region: null, country: null, worksite: name }];
}

const base = (source: StructuredPosting["source"], raw: unknown): StructuredPosting => ({
  source, title: null, descriptionText: null, organizationName: null, organizationUrl: null, organizationLogo: null,
  datePosted: null, validThrough: null, employmentType: [], locations: [], jobLocationType: null, remoteGeography: null,
  requisitionId: null, applyUrl: null, directApply: null, salary: null, department: null, language: null, activeOnAts: true, raw,
});

export async function fetchAtsPosting(match: AtsMatch, fetcher: JobFetcher): Promise<StructuredPosting | null> {
  const res = await fetcher.fetch(match.apiUrl, { accept: "json" });
  const data = JSON.parse(res.body);

  if (match.ats === "greenhouse") {
    const p = base("greenhouse_api", data);
    p.title = s(data.title);
    // Greenhouse returns HTML-escaped HTML in `content`.
    p.descriptionText = data.content ? htmlToText(htmlToText(String(data.content))) : null;
    p.organizationName = s(data.company_name);
    p.datePosted = s(data.first_published) ?? null;
    p.locations = splitLocation(s(data.location?.name));
    p.requisitionId = s(data.requisition_id);
    p.applyUrl = s(data.absolute_url);
    p.department = s(data.departments?.[0]?.name);
    const pay = data.pay_input_ranges?.[0];
    if (pay) p.salary = { min: pay.min_cents / 100, max: pay.max_cents / 100, currency: s(pay.currency_type), period: null };
    return p;
  }
  if (match.ats === "lever") {
    const p = base("lever_api", data);
    p.title = s(data.text);
    const lists = (data.lists ?? []).map((l: { text: string; content: string }) => `${l.text}\n${htmlToText(l.content ?? "")}`).join("\n");
    p.descriptionText = [s(data.descriptionPlain), lists, s(data.additionalPlain)].filter(Boolean).join("\n");
    p.datePosted = data.createdAt ? new Date(Number(data.createdAt)).toISOString().slice(0, 10) : null;
    p.locations = splitLocation(s(data.categories?.location));
    p.employmentType = data.categories?.commitment ? [String(data.categories.commitment)] : [];
    p.department = s(data.categories?.department) ?? s(data.categories?.team);
    p.jobLocationType = data.workplaceType === "remote" ? "TELECOMMUTE" : null;
    p.applyUrl = s(data.applyUrl) ?? s(data.hostedUrl);
    if (data.salaryRange) p.salary = { min: data.salaryRange.min ?? null, max: data.salaryRange.max ?? null, currency: s(data.salaryRange.currency), period: /hour/i.test(data.salaryRange.interval ?? "") ? "hour" : /year|annual/i.test(data.salaryRange.interval ?? "") ? "year" : null };
    p.organizationName = null; // Lever's company slug is not a verified employer name
    return p;
  }
  if (match.ats === "ashby") {
    const job = (data.jobs ?? []).find((j: { id: string }) => j.id === match.id);
    if (!job) return null; // not listed → not active on the board
    const p = base("ashby_api", job);
    p.title = s(job.title);
    p.descriptionText = s(job.descriptionPlain) ?? (job.descriptionHtml ? htmlToText(job.descriptionHtml) : null);
    p.datePosted = s(job.publishedAt)?.slice(0, 10) ?? null;
    p.locations = splitLocation(s(job.location));
    p.employmentType = job.employmentType ? [String(job.employmentType)] : [];
    p.department = s(job.department);
    p.jobLocationType = job.isRemote ? "TELECOMMUTE" : null;
    p.applyUrl = s(job.applyUrl) ?? s(job.jobUrl);
    return p;
  }
  // workday
  const info = data.jobPostingInfo ?? {};
  const p = base("workday_api", data);
  p.title = s(info.title);
  p.descriptionText = info.jobDescription ? htmlToText(info.jobDescription) : null;
  p.organizationName = s(data.hiringOrganization?.name);
  p.organizationUrl = s(data.hiringOrganization?.url);
  p.locations = splitLocation(s(info.location));
  if (info.country?.descriptor && p.locations[0] && !p.locations[0].country) p.locations[0].country = info.country.descriptor;
  p.employmentType = info.timeType ? [String(info.timeType)] : [];
  p.requisitionId = s(info.jobReqId);
  p.applyUrl = s(info.externalUrl);
  if (!p.requisitionId) p.requisitionId = s(info.jobReqId);
  p.activeOnAts = info.canApply !== false;
  // Workday exposes relative "Posted 30+ Days Ago" text, not a posting date: keep null.
  return p;
}
