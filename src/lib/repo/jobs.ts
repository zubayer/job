/** Public read queries (anon client, RLS-limited to published data), cached by tag "jobs". */
import { unstable_cache } from "next/cache";
import { publicClient } from "../supabase/public";
import { JOB_FAMILIES, type JobRow, type OrganizationRow } from "../types";

export const FEED_COLUMNS = [
  "original_url", "canonical_url", "application_url", "locked_fields",
  "id", "slug", "title", "job_family", "skills", "discipline_tags", "employment_type", "work_mode", "organization_id", "organization_name",
  "location_text", "country", "posted_at", "added_at", "deadline_date", "deadline_at", "deadline_precision", "deadline_timezone", "deadline_tz_assumed",
  "deadline_type", "deadline_cutoff", "status", "checked_at", "summary", "eligibility_summary", "citizenship", "permanent_residency", "sponsorship",
  "opt_cpt", "letters_required", "letter_count", "reference_contact_count", "publication_state", "updated_at", "salary_min", "salary_max",
  "salary_currency", "salary_period", "organizations(id, slug, name, logo_url)",
].join(", ");

export const PAGE_SIZE = 20;

export interface FeedFilters {
  q: string; category: string; location: string; mode: string; deadline: string; status: string; degree: string;
  citizenship: string; sponsorship: string; optcpt: string; letters: string; salary: string; sort: string; page: number;
}

const pick = (v: string | string[] | undefined, allowed?: readonly string[]) => {
  const s = (Array.isArray(v) ? v[0] : v ?? "").toString().slice(0, 120).trim();
  return allowed && s && !allowed.includes(s) ? "" : s;
};

export function parseFilters(sp: Record<string, string | string[] | undefined>): FeedFilters {
  return {
    q: pick(sp.q),
    category: pick(sp.category, JOB_FAMILIES),
    location: pick(sp.location),
    mode: pick(sp.mode, ["remote", "hybrid", "on_site"]),
    deadline: pick(sp.deadline, ["7", "30", "has", "none"]),
    status: pick(sp.status, ["open", "all", "archive"]),
    degree: pick(sp.degree, ["phd", "masters", "bachelors", "associate", "high_school", "none"]),
    citizenship: pick(sp.citizenship, ["restricted", "explicitly_not_required", "not_specified"]),
    sponsorship: pick(sp.sponsorship, ["available", "not_available", "conditional", "not_specified"]),
    optcpt: pick(sp.optcpt, ["accepted", "not_accepted"]),
    letters: pick(sp.letters, ["required", "not_stated"]),
    salary: pick(sp.salary, ["known"]),
    sort: pick(sp.sort, ["posted", "added", "closing", "updated"]) || "added",
    page: Math.max(1, Math.min(500, Number(pick(sp.page)) || 1)),
  };
}

export function filtersToQuery(f: Partial<FeedFilters>, override: Partial<FeedFilters> = {}): string {
  const merged = { ...f, ...override };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === "" || (k === "page" && Number(v) <= 1) || (k === "sort" && v === "added")) continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function queryFeed(f: FeedFilters, nowIso: string) {
  let q = publicClient().from("jobs").select(FEED_COLUMNS, { count: "exact" }).eq("publication_state", "published");

  if (f.status === "archive") q = q.or(`status.eq.closed,deadline_cutoff.lt.${nowIso}`);
  else {
    q = q.neq("status", "closed").or(`deadline_cutoff.is.null,deadline_cutoff.gte.${nowIso}`);
    if (f.status === "open") q = q.eq("status", "open");
  }
  if (f.q) q = q.textSearch("search", f.q, { type: "websearch", config: "simple" });
  if (f.category) q = q.eq("job_family", f.category);
  if (f.location) q = q.ilike("location_text", `%${escapeLike(f.location)}%`);
  if (f.mode) q = q.eq("work_mode", f.mode);
  if (f.deadline === "7" || f.deadline === "30") q = q.lte("deadline_cutoff", new Date(Date.parse(nowIso) + Number(f.deadline) * 86400_000).toISOString());
  if (f.deadline === "has") q = q.not("deadline_date", "is", null);
  if (f.deadline === "none") q = q.is("deadline_date", null);
  if (f.degree) q = q.eq("degree_required", f.degree);
  if (f.citizenship === "restricted") q = q.in("citizenship", ["required", "conditional"]);
  else if (f.citizenship) q = q.eq("citizenship", f.citizenship);
  if (f.sponsorship) q = q.eq("sponsorship", f.sponsorship);
  if (f.optcpt) q = q.eq("opt_cpt", f.optcpt);
  if (f.letters === "required") q = q.eq("letters_required", true);
  if (f.letters === "not_stated") q = q.is("letters_required", null);
  if (f.salary === "known") q = q.not("salary_min", "is", null);

  if (f.sort === "posted") q = q.order("posted_at", { ascending: false, nullsFirst: false }).order("added_at", { ascending: false });
  else if (f.sort === "closing") q = q.order("deadline_cutoff", { ascending: true, nullsFirst: false }).order("added_at", { ascending: false });
  else if (f.sort === "updated") q = q.order("updated_at", { ascending: false });
  else q = q.order("added_at", { ascending: false });

  const from = (f.page - 1) * PAGE_SIZE;
  const { data, count, error } = await q.range(from, from + PAGE_SIZE - 1);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as unknown as JobRow[], total: count ?? 0 };
}

/** Cached for 5 minutes per filter set; invalidated on any job change. */
export function listJobs(f: FeedFilters) {
  const now = new Date();
  now.setUTCSeconds(0, 0);
  now.setUTCMinutes(now.getUTCMinutes() - (now.getUTCMinutes() % 5));
  const nowIso = now.toISOString();
  return unstable_cache(() => queryFeed(f, nowIso), ["feed", JSON.stringify(f), nowIso], { tags: ["jobs"], revalidate: 300 })();
}

export interface JobDetail {
  job: JobRow;
  organization: OrganizationRow | null;
  details: Record<string, unknown> | null;
  evidence: { field_path: string; excerpt: string | null; status: string; derivation: string | null; source_id: string | null; observed_at: string; structured_value: unknown }[];
  sources: { id: string; url: string; source_type: string; title: string | null; retrieved_at: string; http_status: number | null }[];
  related: Pick<JobRow, "slug" | "title" | "location_text" | "deadline_date">[];
}

export const getJobBySlug = (slug: string) =>
  unstable_cache(async (): Promise<JobDetail | null> => {
    const db = publicClient();
    const { data: job } = await db.from("jobs").select("*, organizations(*)").eq("slug", slug).eq("publication_state", "published").maybeSingle();
    if (!job) return null;
    const [details, evidence, sources, related] = await Promise.all([
      db.from("job_details").select("*").eq("job_id", job.id).maybeSingle(),
      db.from("field_evidence").select("field_path, excerpt, status, derivation, source_id, observed_at, structured_value").eq("job_id", job.id).order("field_path"),
      db.from("sources").select("id, url, source_type, title, retrieved_at, http_status").eq("job_id", job.id).order("trust_rank"),
      job.organization_id
        ? db.from("jobs").select("slug, title, location_text, deadline_date").eq("organization_id", job.organization_id).eq("publication_state", "published").neq("id", job.id).neq("status", "closed").order("added_at", { ascending: false }).limit(5)
        : Promise.resolve({ data: [] }),
    ]);
    const { organizations, ...rest } = job as JobRow & { organizations: OrganizationRow | null };
    return {
      job: rest as JobRow,
      organization: organizations,
      details: details.data,
      evidence: (evidence.data ?? []) as JobDetail["evidence"],
      sources: (sources.data ?? []) as JobDetail["sources"],
      related: (related.data ?? []) as JobDetail["related"],
    };
  }, ["job", slug], { tags: ["jobs", `job:${slug}`], revalidate: 600 })();

export const getOrganization = (slug: string) =>
  unstable_cache(async () => {
    const db = publicClient();
    const { data: org } = await db.from("organizations").select("*").eq("slug", slug).maybeSingle();
    if (!org) return null;
    const { data: jobs } = await db.from("jobs").select(FEED_COLUMNS).eq("organization_id", org.id).eq("publication_state", "published").order("added_at", { ascending: false }).limit(50);
    return { org: org as OrganizationRow, jobs: (jobs ?? []) as unknown as JobRow[] };
  }, ["org", slug], { tags: ["jobs"], revalidate: 600 })();
