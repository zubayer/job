/**
 * URL normalization and job identity.
 * Removes tracking parameters but keeps parameters that identify a job.
 */

const TRACKING_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_name",
  "gclid", "fbclid", "msclkid", "dclid", "yclid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "igshid",
  "ref", "ref_src", "referrer", "src", "source", "sourcetype", "trk", "trackingid", "si", "spm",
  "gh_src", "lever-source", "lever-origin", "codes", "cmp", "campaign",
]);

/** Parameters that are commonly the job identifier; never removed. */
const JOB_ID_PARAMS = new Set([
  "gh_jid", "jobid", "job_id", "jid", "id", "reqid", "req_id", "requisitionid", "postingid", "posting_id",
  "jobreqid", "positionid", "position_id", "vacancyid", "opening", "job", "pid", "folderid", "jobpostingid",
]);

export class UrlValidationError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** Parse and validate an owner-submitted URL (syntax only; network checks happen in the fetcher). */
export function parseSubmittedUrl(raw: string): URL {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) throw new UrlValidationError("empty_url", "Paste a job URL.");
  if (trimmed.length > 2048) throw new UrlValidationError("url_too_long", "That URL is too long.");
  if (/\s/.test(trimmed)) throw new UrlValidationError("invalid_url", "URLs cannot contain spaces.");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new UrlValidationError("invalid_url", "That does not look like a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new UrlValidationError("unsupported_scheme", "Only http and https links are supported.");
  if (url.username || url.password)
    throw new UrlValidationError("credentials_in_url", "URLs containing usernames or passwords are not allowed.");
  if (!url.hostname || !url.hostname.includes("."))
    throw new UrlValidationError("invalid_host", "The URL must use a public domain name.");
  if (url.port && !["80", "443", ""].includes(url.port))
    throw new UrlValidationError("unsupported_port", "Only standard web ports (80/443) are allowed.");
  return url;
}

export function normalizeUrl(input: string | URL): string {
  const url = new URL(typeof input === "string" ? input : input.toString());
  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) url.port = "";
  const kept: [string, string][] = [];
  for (const [k, v] of url.searchParams) {
    const key = k.toLowerCase();
    if (JOB_ID_PARAMS.has(key)) { kept.push([k, v]); continue; }
    if (TRACKING_PARAMS.has(key) || key.startsWith("utm_")) continue;
    kept.push([k, v]);
  }
  kept.sort(([a], [b]) => a.localeCompare(b));
  url.search = "";
  for (const [k, v] of kept) url.searchParams.append(k, v);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

/** Stable identity key for deduplication (scheme-insensitive, www-insensitive). */
export function canonicalKey(input: string | URL): string {
  const u = new URL(normalizeUrl(input));
  const host = u.hostname.replace(/^www\./, "");
  return `${host}${u.pathname}${u.search}`.toLowerCase();
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}

/** Approximate registrable domain (eTLD+1) with common multi-part suffixes. */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, "");
  const parts = h.split(".");
  const twoPartSuffixes = ["co.uk", "ac.uk", "gov.uk", "org.uk", "edu.au", "com.au", "ac.jp", "co.jp", "ac.in", "edu.cn", "com.cn", "ac.kr", "co.kr", "com.br", "edu.br", "ac.nz", "co.nz", "ac.za", "edu.sg", "com.sg"];
  const last2 = parts.slice(-2).join(".");
  if (parts.length >= 3 && twoPartSuffixes.includes(last2)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

/** Hosts of applicant-tracking systems; their domain is not the employer's domain. */
export const ATS_HOSTS = [
  "myworkdayjobs.com", "myworkdaysite.com", "greenhouse.io", "lever.co", "ashbyhq.com", "smartrecruiters.com",
  "icims.com", "taleo.net", "successfactors.com", "successfactors.eu", "jobvite.com", "bamboohr.com", "workable.com",
  "applytojob.com", "recruitee.com", "peopleadmin.com", "silkroad.com", "ultipro.com", "ukg.com", "oraclecloud.com",
  "brassring.com", "interfolio.com", "academicjobsonline.org", "csod.com", "paylocity.com", "adp.com", "dayforcehcm.com",
  "jobs.lever.co", "breezy.hr", "pinpointhq.com", "teamtailor.com", "personio.de", "personio.com", "rippling.com",
];

export function isAtsHost(host: string): boolean {
  const h = host.toLowerCase();
  return ATS_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Known aggregators: acceptable as leads, never as the official source of a job. */
export const AGGREGATOR_HOSTS = [
  "indeed.com", "linkedin.com", "glassdoor.com", "ziprecruiter.com", "monster.com", "simplyhired.com",
  "higheredjobs.com", "chroniclevitae.com", "jobs.ac.uk", "euraxess.ec.europa.eu", "naturecareers.com",
  "sciencecareers.org", "jobs.sciencecareers.org", "careerbuilder.com", "dice.com", "wellfound.com", "builtin.com",
  "talent.com", "jooble.org", "adzuna.com", "postdocjobs.com", "academickeys.com", "mendeley.com", "researchgate.net",
];

export function isAggregatorHost(host: string): boolean {
  const h = host.toLowerCase();
  return AGGREGATOR_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Only http(s) links are ever rendered as hrefs. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Where "Apply" sends a visitor: the exact link the curator pasted, unless the curator
 * deliberately edited the application URL (a locked field), which then wins.
 */
export function applyHref(job: {
  original_url?: string | null;
  canonical_url?: string | null;
  application_url?: string | null;
  locked_fields?: string[] | null;
}): string | null {
  const edited = (job.locked_fields ?? []).includes("application_url") ? safeHref(job.application_url) : null;
  return edited ?? safeHref(job.original_url) ?? safeHref(job.canonical_url) ?? safeHref(job.application_url);
}
