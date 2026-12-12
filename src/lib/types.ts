export const JOB_FAMILIES = [
  "postdoc", "research_scientist", "research_associate", "staff_scientist", "faculty",
  "research_engineer", "industrial_engineer", "manufacturing_engineer", "systems_engineer",
  "data_ai", "internship", "other",
] as const;
export type JobFamily = (typeof JOB_FAMILIES)[number];

export const JOB_FAMILY_LABEL: Record<JobFamily, string> = {
  postdoc: "Postdoc",
  research_scientist: "Research Scientist",
  research_associate: "Research Associate",
  staff_scientist: "Staff Scientist",
  faculty: "Faculty",
  research_engineer: "Research Engineer",
  industrial_engineer: "Industrial Engineer",
  manufacturing_engineer: "Manufacturing Engineer",
  systems_engineer: "Systems Engineer",
  data_ai: "Data / AI",
  internship: "Internship",
  other: "Other",
};

export type Requirement = "required" | "explicitly_not_required" | "conditional" | "not_specified" | "conflicting";
export type Sponsorship = "available" | "not_available" | "conditional" | "not_specified" | "conflicting";
export type OptCpt = "accepted" | "not_accepted" | "conditional" | "not_specified" | "conflicting";
export type DeadlineType = "fixed" | "rolling" | "open_until_filled" | "not_specified";
export type BaseStatus = "open" | "closed" | "unverified" | "inaccessible";
export type PublicationState = "draft" | "published" | "needs_attention" | "hidden" | "archived";
export type EvidenceStatus =
  | "verified_official" | "secondary_only" | "inferred" | "not_specified" | "conflicting" | "owner_override" | "derived";
export type SourceType =
  | "official_posting" | "ats_api" | "official_document" | "official_employer" | "secondary" | "aggregator" | "search_snippet";

export const SOURCE_TRUST: Record<SourceType, number> = {
  official_posting: 1, ats_api: 1, official_document: 1, official_employer: 2, secondary: 3, aggregator: 4, search_snippet: 5,
};

export interface Eligibility {
  citizenship: Requirement;
  permanent_residency: Requirement;
  work_authorization: Requirement;
  sponsorship: Sponsorship;
  opt_cpt: OptCpt;
  clearance: Requirement;
  export_control: Requirement;
  /** Exact short supporting sentences from the source, joined. */
  conditions_text: string | null;
  /** Plain-language summary that preserves alternatives (e.g. "U.S. citizen or permanent resident"). */
  summary: string | null;
}

export interface References {
  letters_required: boolean | null;
  letter_count: number | null;
  contact_count: number | null;
  later_stage: boolean | null;
  optional: boolean | null;
  text: string | null;
}

/** Public row shape used by feed and detail pages. */
export interface JobRow {
  id: string;
  slug: string;
  publication_state: PublicationState;
  title: string;
  job_family: JobFamily;
  discipline_tags: string[];
  skills: string[];
  seniority: string | null;
  employment_type: string | null;
  work_mode: string | null;
  organization_id: string | null;
  organization_name: string;
  department: string | null;
  lab: string | null;
  hiring_manager: string | null;
  requisition_id: string | null;
  original_url: string;
  canonical_url: string;
  application_url: string | null;
  language: string | null;
  summary: string | null;
  summary_en: string | null;
  research_topic: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  worksite: string | null;
  remote_geography: string | null;
  location_text: string | null;
  posted_at: string | null;
  posted_precision: string | null;
  added_at: string;
  deadline_at: string | null;
  deadline_date: string | null;
  deadline_timezone: string | null;
  deadline_tz_assumed: boolean;
  deadline_precision: "date" | "datetime" | null;
  deadline_type: DeadlineType;
  deadline_cutoff: string | null;
  review_begins_at: string | null;
  start_date: string | null;
  duration: string | null;
  status: BaseStatus;
  status_reason: string | null;
  checked_at: string | null;
  citizenship: Requirement;
  permanent_residency: Requirement;
  work_authorization: Requirement;
  sponsorship: Sponsorship;
  opt_cpt: OptCpt;
  clearance: Requirement;
  export_control: Requirement;
  eligibility_summary: string | null;
  letters_required: boolean | null;
  letter_count: number | null;
  reference_contact_count: number | null;
  degree_required: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
  salary_text: string | null;
  updated_at: string;
  organizations?: OrganizationRow | null;
}

export interface OrganizationRow {
  id: string;
  slug: string;
  name: string;
  official_domain: string | null;
  website_url: string | null;
  logo_url: string | null;
  logo_source: string | null;
  sector: string | null;
  overview: string | null;
  overview_source_url: string | null;
  mission: string | null;
}
