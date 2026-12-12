/**
 * HTML parsing: JSON-LD JobPosting, meta tags, main visible text, links and icons.
 * All page content is treated as untrusted data.
 */
import * as cheerio from "cheerio";
import { htmlToText } from "../core/text";

export interface StructuredLocation { city: string | null; region: string | null; country: string | null; worksite: string | null }

/** Normalized structured posting from JSON-LD or an ATS API. */
export interface StructuredPosting {
  source: "json_ld" | "greenhouse_api" | "lever_api" | "ashby_api" | "workday_api";
  title: string | null;
  descriptionText: string | null;
  organizationName: string | null;
  organizationUrl: string | null;
  organizationLogo: string | null;
  datePosted: string | null;
  validThrough: string | null;
  employmentType: string[];
  locations: StructuredLocation[];
  jobLocationType: string | null;
  remoteGeography: string | null;
  requisitionId: string | null;
  applyUrl: string | null;
  directApply: boolean | null;
  salary: { min: number | null; max: number | null; currency: string | null; period: string | null } | null;
  department: string | null;
  language: string | null;
  /** ATS APIs only list active postings; true means the ATS reports it as live. */
  activeOnAts: boolean;
  raw: unknown;
}

export interface ParsedPage {
  title: string | null;
  h1: string | null;
  ogTitle: string | null;
  ogSiteName: string | null;
  metaDescription: string | null;
  canonical: string | null;
  lang: string | null;
  text: string;
  postings: StructuredPosting[];
  ldOrganizations: { name: string | null; url: string | null; logo: string | null }[];
  applyLinks: string[];
  jobLikeLinkCount: number;
  icons: { href: string; sizes: number; rel: string }[];
}

const str = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  if (v && typeof v === "object" && "name" in (v as Record<string, unknown>)) return str((v as Record<string, unknown>).name);
  if (v && typeof v === "object" && "@value" in (v as Record<string, unknown>)) return str((v as Record<string, unknown>)["@value"]);
  return null;
};
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v == null ? [] : [v as T]);
const absUrl = (href: string | null | undefined, base: string): string | null => {
  if (!href) return null;
  try {
    const u = new URL(href, base);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch { return null; }
};

function hasType(node: Record<string, unknown>, type: string): boolean {
  return arr<string>(node["@type"]).some((t) => typeof t === "string" && t.toLowerCase().replace(/^.*[/#]/, "") === type.toLowerCase());
}

function collectNodes(data: unknown, out: Record<string, unknown>[] = [], depth = 0): Record<string, unknown>[] {
  if (depth > 6 || data == null) return out;
  if (Array.isArray(data)) { for (const d of data) collectNodes(d, out, depth + 1); return out; }
  if (typeof data === "object") {
    const node = data as Record<string, unknown>;
    out.push(node);
    if (node["@graph"]) collectNodes(node["@graph"], out, depth + 1);
    if (node.mainEntity) collectNodes(node.mainEntity, out, depth + 1);
    if (node.itemListElement) collectNodes(arr(node.itemListElement).map((i) => (i as Record<string, unknown>)?.item ?? i), out, depth + 1);
  }
  return out;
}

function lenientJson(raw: string): unknown {
  const cleaned = raw.replace(/^\s*<!--|-->\s*$/g, "").replace(/[\u0000-\u0019]+/g, " ").trim();
  try { return JSON.parse(cleaned); } catch { /* try removing trailing commas */ }
  try { return JSON.parse(cleaned.replace(/,\s*([}\]])/g, "$1")); } catch { return null; }
}

function parseSalary(base: unknown): StructuredPosting["salary"] {
  const b = (Array.isArray(base) ? base[0] : base) as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return null;
  const value = b.value as Record<string, unknown> | number | undefined;
  const v = typeof value === "object" && value ? value : { value };
  const n = (x: unknown) => (x == null || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : null);
  const min = n(v.minValue) ?? n(v.value);
  const max = n(v.maxValue) ?? n(v.value);
  if (min == null && max == null) return null;
  const unit = String(v.unitText ?? b.unitText ?? "").toLowerCase();
  const period = /hour/.test(unit) ? "hour" : /day/.test(unit) ? "day" : /week/.test(unit) ? "week" : /month/.test(unit) ? "month" : /year|annual/.test(unit) ? "year" : null;
  return { min, max, currency: str(b.currency) ?? str(v.currency), period };
}

export function postingFromJsonLd(node: Record<string, unknown>, baseUrl: string): StructuredPosting {
  const org = (Array.isArray(node.hiringOrganization) ? node.hiringOrganization[0] : node.hiringOrganization) as Record<string, unknown> | string | undefined;
  const orgObj = typeof org === "object" && org ? org : {};
  const locations = arr<Record<string, unknown>>(node.jobLocation).map((loc) => {
    const addr = (loc?.address ?? loc) as Record<string, unknown>;
    return {
      city: str(addr?.addressLocality),
      region: str(addr?.addressRegion),
      country: str(addr?.addressCountry),
      worksite: str(loc?.name),
    };
  }).filter((l) => l.city || l.region || l.country || l.worksite);
  const ident = node.identifier as Record<string, unknown> | string | undefined;
  const reqId = typeof ident === "object" && ident ? str(ident.value) ?? str(ident.name) : str(ident);
  const desc = str(node.description);
  return {
    source: "json_ld",
    title: str(node.title) ?? str(node.name),
    descriptionText: desc ? htmlToText(desc) : null,
    organizationName: typeof org === "string" ? org.trim() : str(orgObj.name) ?? str(orgObj.legalName),
    organizationUrl: absUrl(str(orgObj.sameAs) ?? str(orgObj.url), baseUrl),
    organizationLogo: absUrl(str((orgObj.logo as Record<string, unknown>)?.url) ?? str(orgObj.logo), baseUrl),
    datePosted: str(node.datePosted),
    validThrough: str(node.validThrough),
    employmentType: arr(node.employmentType).map((e) => String(e)),
    locations,
    jobLocationType: str(node.jobLocationType),
    remoteGeography: arr(node.applicantLocationRequirements).map((a) => str(a)).filter(Boolean).join(", ") || null,
    requisitionId: reqId,
    applyUrl: absUrl(str(node.url) ?? null, baseUrl),
    directApply: typeof node.directApply === "boolean" ? node.directApply : null,
    salary: parseSalary(node.baseSalary),
    department: str((node as Record<string, unknown>).department) ?? null,
    language: str(node.inLanguage),
    activeOnAts: false,
    raw: node,
  };
}

const MAIN_SELECTORS = ["[itemtype*='JobPosting']", "main", "article", "[role='main']", "#job-description", ".job-description", "#content", ".content", "body"];

export function parseHtml(html: string, url: string): ParsedPage {
  const $ = cheerio.load(html);
  const postings: StructuredPosting[] = [];
  const ldOrganizations: ParsedPage["ldOrganizations"] = [];

  $("script[type='application/ld+json']").each((_, el) => {
    const data = lenientJson($(el).contents().text());
    for (const node of collectNodes(data)) {
      if (hasType(node, "JobPosting")) postings.push(postingFromJsonLd(node, url));
      else if (hasType(node, "Organization") || hasType(node, "CollegeOrUniversity") || hasType(node, "EducationalOrganization") || hasType(node, "GovernmentOrganization") || hasType(node, "Corporation")) {
        ldOrganizations.push({ name: str(node.name), url: absUrl(str(node.url), url), logo: absUrl(str((node.logo as Record<string, unknown>)?.url) ?? str(node.logo), url) });
      }
    }
  });

  const meta = (sel: string) => $(sel).attr("content")?.trim() || null;
  const icons: ParsedPage["icons"] = [];
  $("link[rel]").each((_, el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase();
    if (!/icon/.test(rel)) return;
    const href = absUrl($(el).attr("href"), url);
    if (!href) return;
    const sizes = Number(/(\d+)x\d+/.exec($(el).attr("sizes") ?? "")?.[1] ?? (rel.includes("apple") ? 180 : /\.svg($|\?)/.test(href) ? 256 : 32));
    icons.push({ href, sizes, rel });
  });

  const applyLinks: string[] = [];
  let jobLikeLinkCount = 0;
  $("a[href], button").each((_, el) => {
    const t = $(el).text().replace(/\s+/g, " ").trim();
    const href = $(el).is("a") ? absUrl($(el).attr("href"), url) : null;
    if (/^(apply|apply now|apply for this (job|position)|apply online|submit application|start application)\b/i.test(t) || $(el).attr("data-automation-id") === "adventureButton") {
      applyLinks.push(href ?? url);
    }
    if (href && /\/(jobs?|careers?|positions?|postings?|vacanc(y|ies)|openings?|requisitions?)\/[^/?#]*\d/i.test(new URL(href).pathname)) jobLikeLinkCount++;
  });

  const lang = $("html").attr("lang")?.trim() || null;
  const titleTag = $("title").first().text().replace(/\s+/g, " ").trim() || null;
  const h1 = $("h1").first().text().replace(/\s+/g, " ").trim() || null;

  // Visible text: drop non-content elements and hidden nodes, then pick the main region.
  $("script, style, noscript, template, svg, iframe, nav, header, footer, aside, form, [hidden], [aria-hidden='true'], [style*='display:none'], [style*='display: none']").remove();
  let text = "";
  for (const sel of MAIN_SELECTORS) {
    const el = $(sel).first();
    if (!el.length) continue;
    el.find("br").replaceWith("\n");
    el.find("p, div, li, h1, h2, h3, h4, h5, h6, tr, section, dd, dt").each((_, n) => { $(n).append("\n"); });
    el.find("li").each((_, n) => { $(n).prepend("• "); });
    const t = el.text().replace(/[ \t ]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
    if (t.length > 400 || sel === "body") { text = t; break; }
  }

  return {
    title: titleTag,
    h1,
    ogTitle: meta("meta[property='og:title']"),
    ogSiteName: meta("meta[property='og:site_name']"),
    metaDescription: meta("meta[name='description']") ?? meta("meta[property='og:description']"),
    canonical: absUrl($("link[rel='canonical']").attr("href"), url),
    lang,
    text: text.slice(0, 400_000),
    postings,
    ldOrganizations,
    applyLinks: [...new Set(applyLinks)].slice(0, 20),
    jobLikeLinkCount,
    icons,
  };
}

const JOB_CUES = [/responsibilit/i, /qualification/i, /requirement/i, /\bapply\b/i, /salary|compensation|stipend/i, /\b(position|role|vacancy|opening)\b/i, /\bcandidate/i, /\bexperience\b/i, /\bdegree\b/i, /deadline/i, /full[- ]time|part[- ]time/i];

export type PageKind = "single_job" | "multi_job" | "listing" | "not_job";

export function classifyPage(page: ParsedPage): { kind: PageKind; reason: string } {
  const titles = new Set(page.postings.map((p) => (p.title ?? "").toLowerCase().trim()).filter(Boolean));
  if (titles.size > 1) return { kind: "multi_job", reason: `${titles.size} different job postings were found on this page.` };
  if (page.postings.length >= 1) return { kind: "single_job", reason: "Structured JobPosting data found." };
  const cues = JOB_CUES.filter((re) => re.test(page.text)).length;
  if (page.jobLikeLinkCount >= 8 && page.text.length < 6000 && cues < 5) return { kind: "listing", reason: "This looks like a careers listing page rather than a single job." };
  if (cues < 3 || page.text.length < 200) return { kind: "not_job", reason: "The page does not appear to describe a job opening." };
  return { kind: "single_job", reason: "Job-related content found in page text." };
}
