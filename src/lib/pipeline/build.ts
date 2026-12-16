/**
 * Pure reconciliation: turns fetched official sources (+ optional AI extraction)
 * into typed job fields, per-field evidence and a publication decision.
 *
 * Precedence: official structured data (JSON-LD / ATS API) > deterministic parsing of
 * the official text > AI values whose verbatim evidence is found in the official text.
 * Anything unsupported stays null / "not_specified".
 */
import type { DeadlineType, Eligibility, EvidenceStatus, JobFamily, References, SourceType } from "../types";
import { SOURCE_TRUST } from "../types";
import { deadlineCutoff, parseHumanDate, parseStructuredDate, type ParsedDate } from "../core/dates";
import { parseDegree, parseEligibility, parseReferences, summarizeEligibility } from "../core/eligibility";
import { classifyFamily, employmentTypeFrom, matchSkills, parseSalary, seniorityFrom, workModeFrom } from "../core/classify";
import { detectClosed, extractTiming } from "../core/timing";
import { decidePublication, type PublishDecision } from "../core/publish";
import { excerptAppearsIn, normalizeForMatch, splitSentences, truncate, uniq } from "../core/text";
import { hostOf, isAggregatorHost, isAtsHost, registrableDomain } from "../core/url";
import type { Extraction } from "./extractor";
import type { PageKind, ParsedPage, StructuredPosting } from "./parse";

export interface SourceDoc {
  key: string;
  url: string;
  sourceType: SourceType;
  httpStatus: number | null;
  title: string | null;
  text: string;
  page: ParsedPage | null;
  structured: StructuredPosting | null;
  retrievedAt: string;
  contentHash: string | null;
}

export interface EvidenceInput {
  field_path: string;
  source_key: string | null;
  excerpt: string | null;
  structured_value?: unknown;
  status: EvidenceStatus;
  derivation?: string | null;
  conflict?: unknown;
}

export interface BuildInput {
  submittedUrl: string;
  primary: SourceDoc;
  pageKind: PageKind;
  extraction: Extraction | null;
  supplementary: SourceDoc[];
  now: Date;
  displayTz: string;
}

export interface JobDraft {
  job: Record<string, unknown>;
  details: Record<string, unknown>;
  evidence: EvidenceInput[];
  notes: string[];
  decision: PublishDecision;
  organization: { name: string | null; domain: string | null; websiteUrl: string | null; structuredLogo: string | null; nameEvidence: string | null };
  statusEvidence: string | null;
}

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States", USA: "United States", "U.S.": "United States", "U.S.A.": "United States", GB: "United Kingdom", UK: "United Kingdom",
  CA: "Canada", DE: "Germany", FR: "France", NL: "Netherlands", CH: "Switzerland", AU: "Australia", JP: "Japan", CN: "China",
  IN: "India", SG: "Singapore", SE: "Sweden", DK: "Denmark", NO: "Norway", FI: "Finland", IT: "Italy", ES: "Spain", IE: "Ireland",
  BE: "Belgium", AT: "Austria", KR: "South Korea", IL: "Israel", BD: "Bangladesh", NZ: "New Zealand", BR: "Brazil", MX: "Mexico",
};
export const countryName = (c: string | null) => (c ? COUNTRY_NAMES[c.trim().toUpperCase()] ?? c.trim() : null);

const SECTION_HEADINGS: [string, RegExp][] = [
  ["responsibilities", /^(key |main |primary |essential )?(responsibilities|duties|job duties|what you('ll| will) do|the role|role description|position description|your role|tasks)\b/i],
  ["required", /^(required|minimum|basic|essential|mandatory)?\s*(qualifications|requirements|skills|experience)( required| and experience)?\b|^(what you('ll)? need|who you are|you have|must have)/i],
  ["preferred", /^(preferred|desired|additional|desirable|bonus|nice[- ]to[- ]have)\s*(qualifications|requirements|skills|experience)?\b|^nice to have/i],
];

/** Collect bullet-like lines under common section headings. */
export function extractSections(text: string): Record<"responsibilities" | "required" | "preferred", string[]> {
  const out = { responsibilities: [] as string[], required: [] as string[], preferred: [] as string[] };
  let current: keyof typeof out | null = null;
  let sawBullet = false;
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    const isBullet = /^[•\-*–·▪◦]\s|^\d{1,2}[.)]\s/.test(trimmed);
    const line = trimmed.replace(/^[•\-*–·▪◦\d.)\s]+/, "").trim();
    if (!line) continue;
    const isHeading = !isBullet && trimmed.length < 70 && !/[.;]$/.test(trimmed);
    if (isHeading) {
      const h = SECTION_HEADINGS.find(([, re]) => re.test(line.replace(/[:\s]+$/, "")));
      if (h) {
        current = (h[0] === "preferred" ? "preferred" : h[0] === "required" ? (/(preferred|desired|nice)/i.test(line) ? "preferred" : "required") : "responsibilities") as keyof typeof out;
        sawBullet = false;
        continue;
      }
      if (current) { current = null; continue; } // any other heading ends the section
    }
    if (!current) continue;
    // A plain paragraph after a bulleted list ends the section (prevents swallowing later text).
    if (!isBullet && sawBullet) { current = null; continue; }
    if (isBullet) sawBullet = true;
    if (line.length >= 12 && line.length <= 400 && out[current].length < 15) out[current].push(line);
    else if (!isBullet && line.length > 400) current = null;
  }
  return out;
}

const MATERIAL_PATTERNS: Record<string, RegExp> = {
  cv: /\b(cv|curriculum vita(e|ae)|resume|résumé)\b/i,
  cover_letter: /\b(cover letter|letter of (interest|application|motivation)|motivation letter)\b/i,
  research_statement: /\b(research (statement|plan|proposal|interests? statement)|statement of research)\b/i,
  teaching_statement: /\b(teaching (statement|philosophy))\b/i,
  writing_sample: /\bwriting samples?\b/i,
  transcripts: /\btranscripts?\b/i,
};
const SUBMIT_CUE = /\b(submit|include|upload|attach|send|provide|application (should|must) (include|contain)|materials|documents|apply with|along with)\b/i;

function detectMaterials(text: string): { materials: Record<string, boolean | null>; excerpts: Record<string, string> } {
  const materials: Record<string, boolean | null> = { cv: null, cover_letter: null, research_statement: null, teaching_statement: null, writing_sample: null, transcripts: null };
  const excerpts: Record<string, string> = {};
  for (const s of splitSentences(text)) {
    if (!SUBMIT_CUE.test(s) && !/^•/.test(s)) continue;
    for (const [k, re] of Object.entries(MATERIAL_PATTERNS)) {
      if (materials[k] === null && re.test(s)) { materials[k] = true; excerpts[k] = truncate(s, 300)!; }
    }
  }
  return { materials, excerpts };
}

function cleanTitle(t: string | null, org: string | null): string | null {
  if (!t) return null;
  let title = t.replace(/\s+/g, " ").trim();
  if (org) {
    const esc = org.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title.replace(new RegExp(`\\s*[|\\-–—:@]\\s*${esc}.*$`, "i"), "").replace(new RegExp(`^${esc}\\s*[|\\-–—:]\\s*`, "i"), "");
  }
  title = title.replace(/\s*[|–—]\s*(careers?|jobs?|job details|apply).*$/i, "").trim();
  return title.length >= 3 && title.length <= 200 ? title : null;
}

export function buildJobDraft(input: BuildInput): JobDraft {
  const { primary, extraction: ai, now } = input;
  const s = primary.structured;
  const page = primary.page;
  const officialText = [s?.descriptionText ?? "", primary.text].join("\n");
  const structuredBlob = s ? JSON.stringify(s.raw) : "";
  const evidence: EvidenceInput[] = [];
  const notes: string[] = [];
  const conflicts: string[] = [];
  const P = primary.key;

  const aiEvidence = (path: string): string | null => {
    if (!ai) return null;
    const item = ai.evidence.find((e) => e.field_path === path || e.field_path.startsWith(`${path}.`) || path.startsWith(`${e.field_path}.`));
    return item && excerptAppearsIn(item.excerpt, officialText) ? truncate(item.excerpt, 380) : null;
  };
  const verifiedAi = <T>(path: string, value: T | null | undefined): T | null => {
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return null;
    const ex = aiEvidence(path);
    if (ex) { evidence.push({ field_path: path, source_key: P, excerpt: ex, status: "verified_official" }); return value; }
    // Value strings that literally appear in the source also count as verified.
    if (typeof value === "string" && value.length >= 3 && excerptAppearsIn(value, officialText)) {
      evidence.push({ field_path: path, source_key: P, excerpt: truncate(value, 380), status: "verified_official" });
      return value;
    }
    notes.push(`Dropped unverified AI value for ${path} (no matching evidence in the official source).`);
    return null;
  };
  const structuredEv = (path: string, value: unknown, label: string) =>
    evidence.push({ field_path: path, source_key: P, excerpt: null, structured_value: value, status: "verified_official", derivation: label });
  const textEv = (path: string, excerpt: string | null, status: EvidenceStatus = "verified_official") => {
    if (excerpt) evidence.push({ field_path: path, source_key: P, excerpt: truncate(excerpt, 380), status });
  };
  const structLabel = s ? (s.source === "json_ld" ? "JobPosting structured data" : `${s.source.replace("_api", "").replace(/^\w/, (c) => c.toUpperCase())} job-board API`) : "";

  // ---------------- Organization ----------------
  let orgName: string | null = null;
  let orgNameEvidence: string | null = null;
  if (s?.organizationName) { orgName = s.organizationName; orgNameEvidence = structLabel; structuredEv("organization_name", orgName, structLabel); }
  else if (ai?.organization_name) {
    const v = verifiedAi("organization_name", ai.organization_name);
    if (v) { orgName = v; orgNameEvidence = "Official page text"; }
  }
  if (!orgName && page?.ldOrganizations[0]?.name) { orgName = page.ldOrganizations[0].name; orgNameEvidence = "Organization structured data"; structuredEv("organization_name", orgName, "Organization structured data on the posting page"); }
  if (!orgName && page?.ogSiteName && !isAtsHost(hostOf(primary.url))) { orgName = page.ogSiteName; orgNameEvidence = "Site name (og:site_name)"; structuredEv("organization_name", orgName, "og:site_name of the official page"); }

  const postingHost = hostOf(primary.url);
  let orgDomain: string | null = null;
  let orgWebsite: string | null = null;
  if (s?.organizationUrl && !isAtsHost(hostOf(s.organizationUrl)) && !isAggregatorHost(hostOf(s.organizationUrl))) { orgDomain = registrableDomain(hostOf(s.organizationUrl)); orgWebsite = s.organizationUrl; }
  else if (page?.ldOrganizations[0]?.url && !isAtsHost(hostOf(page.ldOrganizations[0].url!))) { orgDomain = registrableDomain(hostOf(page.ldOrganizations[0].url!)); orgWebsite = page.ldOrganizations[0].url; }
  else if (!isAtsHost(postingHost) && !isAggregatorHost(postingHost)) { orgDomain = registrableDomain(postingHost); orgWebsite = `https://${orgDomain}`; }

  // ---------------- Title ----------------
  let title: string | null = null;
  let titleVerified = false;
  if (s?.title) { title = s.title.trim(); titleVerified = true; structuredEv("title", title, structLabel); }
  else {
    const candidates = [page?.h1, cleanTitle(page?.ogTitle ?? null, orgName), cleanTitle(page?.title ?? null, orgName)].filter(Boolean) as string[];
    const aiTitle = ai?.title && excerptAppearsIn(ai.title, officialText + "\n" + candidates.join("\n")) ? ai.title : null;
    title = aiTitle ?? candidates[0] ?? null;
    if (title) { titleVerified = true; evidence.push({ field_path: "title", source_key: P, excerpt: truncate(title, 380), status: "verified_official", derivation: aiTitle ? "Title found in official page" : "Page heading" }); }
  }
  if (title && s?.title && page?.h1 && normalizeForMatch(page.h1) !== normalizeForMatch(s.title) && !normalizeForMatch(page.h1).includes(normalizeForMatch(s.title)) && !normalizeForMatch(s.title).includes(normalizeForMatch(page.h1)) && page.h1.length > 8 && !/apply|careers|jobs/i.test(page.h1)) {
    notes.push(`Page heading "${truncate(page.h1, 80)}" differs from structured title "${truncate(s.title, 80)}".`);
  }

  // ---------------- Classification ----------------
  const ruleFamily: JobFamily = title ? classifyFamily(title) : "other";
  let jobFamily: JobFamily = ruleFamily;
  if (ai && ai.job_family !== "other" && ruleFamily === "other") jobFamily = ai.job_family;
  evidence.push({ field_path: "job_family", source_key: null, excerpt: null, status: "derived", derivation: ruleFamily === jobFamily ? "Classified from the job title" : "Classified by AI from the posting text", structured_value: jobFamily });

  const empl = employmentTypeFrom([...(s?.employmentType ?? [])], officialText);
  let employmentType = empl.value ?? (ai?.employment_type ? verifiedAi("employment_type", ai.employment_type) : null);
  if (jobFamily === "internship" && !employmentType) employmentType = "internship";
  if (empl.value) s?.employmentType.length ? structuredEv("employment_type", s.employmentType, structLabel) : textEv("employment_type", empl.excerpt);
  const wm = workModeFrom(s?.jobLocationType, officialText);
  const workMode = wm.value ?? (ai?.work_mode ? verifiedAi("work_mode", ai.work_mode) : null);
  if (wm.value) wm.excerpt ? textEv("work_mode", wm.excerpt) : structuredEv("work_mode", s?.jobLocationType, structLabel);

  // ---------------- Location ----------------
  const loc = s?.locations[0] ?? null;
  let city = loc?.city ?? null, region = loc?.region ?? null, country = countryName(loc?.country ?? null), worksite = loc?.worksite ?? null;
  if (loc) structuredEv("location", s!.locations, structLabel);
  else if (ai) {
    city = verifiedAi("location.city", ai.location.city);
    region = verifiedAi("location.region", ai.location.region);
    country = countryName(verifiedAi("location.country", ai.location.country));
    worksite = verifiedAi("location.worksite", ai.location.worksite);
  }
  const remoteGeography = s?.remoteGeography ?? (ai ? verifiedAi("location.remote_geography", ai.location.remote_geography) : null);
  const extraLocations = (s?.locations.length ?? 0) > 1 ? ` +${s!.locations.length - 1} more` : "";
  const locationText = [city, region, country].filter(Boolean).join(", ") + extraLocations || worksite || (workMode === "remote" ? "Remote" : null);

  // ---------------- Timing ----------------
  const refYear = Number(new Intl.DateTimeFormat("en-US", { timeZone: input.displayTz, year: "numeric" }).format(now));
  const timing = extractTiming(officialText, refYear);

  let posted: ParsedDate | null = parseStructuredDate(s?.datePosted ?? null) ?? (s?.datePosted ? parseHumanDate(s.datePosted) : null);
  if (posted) structuredEv("posted_at", s?.datePosted, structLabel);
  else if (timing.posted) { posted = timing.posted; textEv("posted_at", timing.postedExcerpt); }
  else if (ai?.posted_date) { const v = verifiedAi("posted_date", ai.posted_date); posted = v ? parseStructuredDate(v) ?? parseHumanDate(v) : null; }

  let deadline: ParsedDate | null = parseStructuredDate(s?.validThrough ?? null);
  let deadlineType: DeadlineType = timing.deadlineType;
  if (deadline) {
    structuredEv("deadline", s?.validThrough, structLabel);
    if (timing.deadline && timing.deadline.date !== deadline.date) {
      conflicts.push(`Deadline differs between structured data (${deadline.date}) and page text (${timing.deadline.date}).`);
      evidence.push({ field_path: "deadline", source_key: P, excerpt: timing.deadlineExcerpt, status: "conflicting", conflict: { structured: deadline.date, text: timing.deadline.date } });
    }
    if (deadlineType === "not_specified") deadlineType = "fixed";
  } else if (timing.deadline) {
    deadline = timing.deadline;
    textEv("deadline", timing.deadlineExcerpt);
    if (timing.deadlineConflict) {
      conflicts.push(`The posting states different deadlines: ${timing.deadlineConflict.values.join(" vs ")}.`);
      for (const ex of timing.deadlineConflict.excerpts.slice(1)) evidence.push({ field_path: "deadline", source_key: P, excerpt: ex, status: "conflicting", conflict: timing.deadlineConflict.values });
    }
  } else if (ai?.deadline.date) {
    const v = verifiedAi("deadline.date", ai.deadline.date);
    if (v) {
      const tz = ai.deadline.timezone && aiEvidence("deadline.timezone") ? ai.deadline.timezone : null;
      deadline = parseStructuredDate(v) ?? parseHumanDate(v);
      if (deadline && ai.deadline.time && tz) {
        const p = parseHumanDate(`${v} ${ai.deadline.time} ${tz}`);
        if (p?.precision === "datetime") deadline = p;
      }
      if (deadline && deadlineType === "not_specified") deadlineType = "fixed";
    }
  }
  if (timing.deadlineTypeExcerpt && (deadlineType === "rolling" || deadlineType === "open_until_filled")) textEv("deadline_type", timing.deadlineTypeExcerpt);
  else if (deadlineType === "not_specified" && ai && ai.deadline.type !== "not_specified" && ai.deadline.type !== "fixed" && aiEvidence("deadline.type")) {
    deadlineType = ai.deadline.type; verifiedAi("deadline.type", ai.deadline.type);
  }

  let reviewBegins = timing.reviewBegins?.date ?? null;
  if (reviewBegins) textEv("review_begins_at", timing.reviewExcerpt);
  else if (ai?.review_begins_date) { const v = verifiedAi("review_begins_date", ai.review_begins_date); reviewBegins = v ? (parseStructuredDate(v) ?? parseHumanDate(v))?.date ?? null : null; }

  const cutoff = deadline ? deadlineCutoff({ date: deadline.date, at: deadline.at, precision: deadline.precision === "datetime" ? "datetime" : "date", timezone: deadline.timezone, displayTz: input.displayTz }) : null;
  if (cutoff) evidence.push({ field_path: "deadline_cutoff", source_key: null, excerpt: null, status: "derived", derivation: deadline!.timezone ? `End of deadline in ${deadline!.timezone}` : `End of ${deadline!.date} in ${input.displayTz} (employer timezone not stated)`, structured_value: cutoff });

  // ---------------- Status (from this fetch) ----------------
  let status: "open" | "closed" | "unverified" = "unverified";
  let statusReason = "Open status not verified on the official site.";
  // When the employer's ATS API reports the job active, page text (possibly a JavaScript placeholder) can't override it.
  const atsActive = !!s && s.source !== "json_ld" && s.activeOnAts;
  const closedText = atsActive ? null : detectClosed(primary.text);
  if (closedText) { status = "closed"; statusReason = "Official page says the posting is closed."; textEv("status", closedText); }
  else if (s && s.source !== "json_ld" && s.activeOnAts) { status = "open"; statusReason = "Listed as active on the employer's applicant-tracking system."; structuredEv("status", "active", structLabel); }
  else if (primary.httpStatus === 200 && (page?.applyLinks.length || s?.directApply) && primary.sourceType === "official_posting") { status = "open"; statusReason = "Official posting is live with an application link."; evidence.push({ field_path: "status", source_key: P, excerpt: null, status: "verified_official", derivation: "Live official page with an Apply link", structured_value: page?.applyLinks.slice(0, 2) }); }

  // ---------------- Eligibility & references ----------------
  const det = parseEligibility(officialText);
  const elig: Eligibility = { ...det.eligibility };
  for (const h of det.hits) textEv(h.field, h.excerpt);
  if (ai) {
    const keys = ["citizenship", "permanent_residency", "work_authorization", "sponsorship", "opt_cpt", "clearance", "export_control"] as const;
    for (const k of keys) {
      const aiVal = ai.eligibility[k];
      if (aiVal === "not_specified") continue;
      if (elig[k] === "not_specified") {
        const ex = aiEvidence(`eligibility.${k}`);
        if (ex) { (elig as unknown as Record<string, string>)[k] = aiVal; textEv(`eligibility.${k}`, ex); }
        else notes.push(`Dropped unverified AI eligibility value for ${k}.`);
      } else if (elig[k] !== aiVal) {
        notes.push(`Rule parser (${elig[k]}) and AI (${aiVal}) read ${k} differently; kept the rule-based reading. Please review.`);
      }
    }
  }
  let altSummary: string | null = det.eligibility.summary?.includes("either one") ? det.eligibility.summary.split(" · ")[0] : null;
  if (ai && !altSummary && elig.citizenship === "conditional" && ai.eligibility.alternatives_text && excerptAppearsIn(ai.eligibility.alternatives_text, officialText)) {
    altSummary = `Either: ${truncate(ai.eligibility.alternatives_text, 160)}`;
  }
  elig.summary = summarizeEligibility(elig, altSummary);

  const detRefs = parseReferences(officialText);
  const refs: References = { ...detRefs.references };
  for (const h of detRefs.hits) if (h.field !== "references.text") textEv(h.field, h.excerpt);
  if (ai) {
    if (refs.letter_count === null && ai.references.letter_count !== null && aiEvidence("references.letter_count") && /letter/i.test(aiEvidence("references.letter_count")!)) { refs.letter_count = ai.references.letter_count; textEv("references.letter_count", aiEvidence("references.letter_count")); }
    if (refs.contact_count === null && ai.references.contact_count !== null && aiEvidence("references.contact_count")) { refs.contact_count = ai.references.contact_count; textEv("references.contact_count", aiEvidence("references.contact_count")); }
    if (refs.letters_required === null && ai.references.letters_required !== null && aiEvidence("references.letters_required")) refs.letters_required = ai.references.letters_required;
    if (refs.later_stage === null && ai.references.later_stage && aiEvidence("references.later_stage")) refs.later_stage = true;
  }

  // ---------------- Requirements, skills, materials ----------------
  const sections = extractSections(s?.descriptionText ?? primary.text);
  const keepVerifiedList = (path: string, list: string[] | undefined) => (list ?? []).filter((item) => excerptAppearsIn(item, officialText) || aiEvidence(path) !== null).slice(0, 15);
  const responsibilities = ai?.responsibilities.length ? keepVerifiedList("responsibilities", ai.responsibilities) : sections.responsibilities;
  const requiredQ = ai?.required_qualifications.length ? keepVerifiedList("required_qualifications", ai.required_qualifications) : sections.required;
  const preferredQ = ai?.preferred_qualifications.length ? keepVerifiedList("preferred_qualifications", ai.preferred_qualifications) : sections.preferred;
  if (!ai && (sections.responsibilities.length || sections.required.length)) notes.push("Requirements were taken from section headings on the page (no AI extraction).");

  const inText = (term: string) => new RegExp(`(?<![\\w])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "i").test(officialText);
  const aiSkills = uniq([...(ai?.required_skills ?? []), ...(ai?.instruments_software ?? [])].filter((x) => x.length <= 40 && inText(x)));
  const vocabSkills = matchSkills(officialText);
  const skills = uniq([...aiSkills, ...vocabSkills]).slice(0, 8);
  if (skills.length) evidence.push({ field_path: "skills", source_key: P, excerpt: null, status: "derived", derivation: "Terms that appear in the official posting text", structured_value: skills });
  const disciplineTags = uniq((ai?.discipline_tags ?? []).filter((t) => t.length <= 40)).slice(0, 5);

  const mats = detectMaterials(officialText);
  for (const [k, ex] of Object.entries(mats.excerpts)) textEv(`materials.${k}`, ex);
  const otherMaterials = (ai?.materials.other ?? []).filter((m) => inText(m)).slice(0, 6);

  const deg = parseDegree(officialText);
  let degree = deg.degree;
  if (degree) textEv("degree_required", deg.excerpt);
  else if (ai?.degree_required) degree = verifiedAi("degree_required", ai.degree_required);

  // ---------------- Compensation ----------------
  let salary = s?.salary && (s.salary.min || s.salary.max) ? { ...s.salary, text: null as string | null } : null;
  if (salary) structuredEv("salary", s!.salary, structLabel);
  else {
    const ps = parseSalary(officialText);
    if (ps.min) { salary = { min: ps.min, max: ps.max, currency: ps.currency, period: ps.period, text: ps.text }; textEv("salary", ps.text); }
    else if (ai?.salary.min && ai.salary.text && excerptAppearsIn(ai.salary.text, officialText)) {
      salary = { min: ai.salary.min, max: ai.salary.max, currency: ai.salary.currency, period: ai.salary.period, text: ai.salary.text };
      textEv("salary", ai.salary.text);
    }
  }

  // ---------------- Summary & role contribution ----------------
  let summary: string | null = null;
  if (ai?.summary) {
    summary = truncate(ai.summary, 600);
    evidence.push({ field_path: "summary", source_key: P, excerpt: null, status: "inferred", derivation: "AI-assisted summary of the official posting" });
  } else {
    const desc = s?.descriptionText ?? primary.text;
    const meta = page?.metaDescription && page.metaDescription.length > 60 && !/cookies|javascript/i.test(page.metaDescription) ? page.metaDescription : null;
    // Opening paragraph only (not bullets, eligibility or application instructions further down).
    const firstPara = desc.split("\n").map((l) => l.trim()).find((l) => l.length > 80 && !/^[•\-*–·]/.test(l) && !/^(about us|apply|share|posted|location)/i.test(l)) ?? "";
    const firstSentences = splitSentences(firstPara).slice(0, 2).join(" ");
    summary = truncate(meta ?? firstSentences, 320);
    if (summary) evidence.push({ field_path: "summary", source_key: P, excerpt: summary, status: "derived", derivation: meta ? "Official page description" : "Opening sentences of the official posting" });
  }
  let roleContribution: string | null = null;
  let roleInferred = false;
  if (ai?.role_contribution.text) {
    if (ai.role_contribution.stated_in_posting) {
      const ex = aiEvidence("role_contribution");
      if (ex) { roleContribution = truncate(ai.role_contribution.text, 500); textEv("role_contribution", ex); }
    } else {
      roleContribution = truncate(ai.role_contribution.text, 500);
      roleInferred = true;
      evidence.push({ field_path: "role_contribution", source_key: P, excerpt: null, status: "inferred", derivation: "Interpretation of the posting; not stated by the employer" });
    }
  }

  // ---------------- Identity / application link ----------------
  const reqId = s?.requisitionId ?? (ai?.requisition_id ? verifiedAi("requisition_id", ai.requisition_id) : null);
  if (s?.requisitionId) structuredEv("requisition_id", reqId, structLabel);
  const applyCandidates = [s?.applyUrl, page?.applyLinks[0], primary.url].filter(Boolean) as string[];
  const applicationUrl = applyCandidates.find((u) => !isAggregatorHost(hostOf(u))) ?? null;
  const officialSourceOk = (primary.sourceType === "official_posting" || primary.sourceType === "ats_api") && !isAggregatorHost(postingHost) && (primary.httpStatus ?? 200) < 400;
  const descriptionChars = (s?.descriptionText ?? primary.text).length;
  if (ai && ai.is_single_job_posting === false && input.pageKind === "single_job" && !s) notes.push("AI did not consider this page a single job posting; please review.");

  const decision = decidePublication({
    title, titleVerified, organizationName: orgName, organizationVerified: !!orgName,
    officialSourceOk, descriptionChars,
    multiJob: input.pageKind === "multi_job", notAJob: input.pageKind === "not_job" || input.pageKind === "listing",
    identityConflicts: [],
  });

  // Supplementary official pages (found via search) can fill missing timing only.
  for (const doc of input.supplementary) {
    if (!deadline || !posted) {
      const t = extractTiming(doc.text, refYear);
      if (!deadline && t.deadline) {
        deadline = t.deadline;
        if (deadlineType === "not_specified") deadlineType = "fixed";
        evidence.push({ field_path: "deadline", source_key: doc.key, excerpt: t.deadlineExcerpt, status: doc.sourceType === "official_posting" || doc.sourceType === "official_employer" || doc.sourceType === "official_document" ? "verified_official" : "secondary_only" });
      }
      if (!posted && t.posted) { posted = t.posted; evidence.push({ field_path: "posted_at", source_key: doc.key, excerpt: t.postedExcerpt, status: "verified_official" }); }
    }
  }
  const finalCutoff = deadline ? deadlineCutoff({ date: deadline.date, at: deadline.at, precision: deadline.precision === "datetime" ? "datetime" : "date", timezone: deadline.timezone, displayTz: input.displayTz }) : null;
  if (conflicts.length) notes.push(...conflicts);

  const job: Record<string, unknown> = {
    title: title ?? "Untitled posting",
    job_family: jobFamily,
    discipline_tags: disciplineTags,
    skills,
    seniority: title ? seniorityFrom(title) : null,
    employment_type: employmentType,
    work_mode: workMode,
    organization_name: orgName ?? "Unknown employer",
    department: s?.department ?? (ai ? verifiedAi("department", ai.department) : null),
    lab: ai ? verifiedAi("lab_or_group", ai.lab_or_group) : null,
    hiring_manager: ai ? verifiedAi("hiring_manager_or_pi", ai.hiring_manager_or_pi) : null,
    requisition_id: reqId,
    application_url: applicationUrl,
    language: s?.language ?? page?.lang?.slice(0, 2) ?? ai?.language ?? null,
    summary,
    summary_en: ai?.summary_en ? truncate(ai.summary_en, 600) : null,
    research_topic: ai?.research_topic ? truncate(ai.research_topic, 300) : null,
    city, region, country, worksite, remote_geography: remoteGeography, location_text: locationText || null,
    posted_at: posted?.date ?? null,
    posted_precision: posted ? (posted.precision === "datetime" ? "datetime" : "day") : null,
    deadline_at: deadline?.precision === "datetime" ? deadline.at : null,
    deadline_date: deadline?.date ?? null,
    deadline_timezone: deadline?.timezone ?? null,
    deadline_tz_assumed: !!deadline && !deadline.timezone,
    deadline_precision: deadline ? (deadline.precision === "datetime" ? "datetime" : "date") : null,
    deadline_type: deadline ? (deadlineType === "not_specified" ? "fixed" : deadlineType) : deadlineType,
    deadline_cutoff: finalCutoff ?? cutoff,
    review_begins_at: reviewBegins,
    start_date: ai ? verifiedAi("start_date", ai.start_date) : null,
    duration: ai ? verifiedAi("duration", ai.duration) : null,
    status,
    status_reason: statusReason,
    checked_at: primary.retrievedAt,
    citizenship: elig.citizenship,
    permanent_residency: elig.permanent_residency,
    work_authorization: elig.work_authorization,
    sponsorship: elig.sponsorship,
    opt_cpt: elig.opt_cpt,
    clearance: elig.clearance,
    export_control: elig.export_control,
    eligibility_summary: elig.summary,
    letters_required: refs.letters_required,
    letter_count: refs.letter_count,
    reference_contact_count: refs.contact_count,
    degree_required: degree,
    salary_min: salary?.min ?? null,
    salary_max: salary?.max ?? null,
    salary_currency: salary?.currency ?? null,
    salary_period: salary?.period ?? null,
    salary_text: salary?.text ?? null,
    publication_state: decision.state,
  };

  const details: Record<string, unknown> = {
    responsibilities,
    expected_outcomes: ai ? keepVerifiedList("expected_outcomes", ai.expected_outcomes) : [],
    research_methods: ai ? keepVerifiedList("research_methods", ai.research_methods) : [],
    required_qualifications: requiredQ,
    preferred_qualifications: preferredQ,
    required_skills: ai ? ai.required_skills.filter((x) => inText(x)).slice(0, 15) : [],
    preferred_skills: ai ? ai.preferred_skills.filter((x) => inText(x)).slice(0, 15) : [],
    instruments_software: ai ? ai.instruments_software.filter((x) => inText(x)).slice(0, 15) : [],
    certifications: ai ? ai.certifications.filter((x) => inText(x)).slice(0, 10) : [],
    field_of_study: ai ? verifiedAi("field_of_study", ai.field_of_study) : null,
    experience: ai ? verifiedAi("experience", ai.experience) : null,
    publications: ai ? verifiedAi("publications", ai.publications) : null,
    materials: { ...mats.materials, other: otherMaterials },
    application_method: ai ? verifiedAi("application_method", ai.application_method) : null,
    public_contact: ai ? verifiedAi("public_contact", ai.public_contact) : null,
    references_text: refs.text,
    reference_later_stage: refs.later_stage,
    references_optional: refs.optional,
    eligibility_text: elig.conditions_text,
    eligibility_source_url: elig.conditions_text ? primary.url : null,
    benefits: ai ? truncate(verifiedAi("benefits", ai.benefits), 500) : null,
    funding_term: ai ? verifiedAi("funding_term", ai.funding_term) : null,
    role_contribution: roleContribution,
    role_contribution_inferred: roleInferred,
  };

  return {
    job, details, evidence, notes: uniq(notes), decision,
    organization: { name: orgName, domain: orgDomain, websiteUrl: orgWebsite, structuredLogo: s?.organizationLogo ?? page?.ldOrganizations[0]?.logo ?? null, nameEvidence: orgNameEvidence },
    statusEvidence: closedText,
  };
}

export function trustRank(t: SourceType) { return SOURCE_TRUST[t]; }
