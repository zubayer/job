import type { JobRow } from "./types";

export const REQ_LABEL: Record<string, string> = {
  required: "Required", explicitly_not_required: "Explicitly not required", conditional: "Conditional — see wording",
  not_specified: "Not specified", conflicting: "Conflicting statements",
};
export const SPONSOR_LABEL: Record<string, string> = {
  available: "Available", not_available: "Not available", conditional: "Conditional — see wording", not_specified: "Not specified", conflicting: "Conflicting statements",
};
export const OPT_LABEL: Record<string, string> = {
  accepted: "Explicitly accepted", not_accepted: "Explicitly not accepted", conditional: "Mentioned — see wording", not_specified: "Not specified", conflicting: "Conflicting statements",
};
export const MODE_LABEL: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", on_site: "On-site" };
export const EMPLOYMENT_LABEL: Record<string, string> = { full_time: "Full-time", part_time: "Part-time", contract: "Contract", temporary: "Temporary", internship: "Internship" };
export const DEGREE_LABEL: Record<string, string> = { phd: "PhD", masters: "Master's", bachelors: "Bachelor's", associate: "Associate", high_school: "High school", none: "None" };

export function citizenshipShort(j: Pick<JobRow, "citizenship" | "permanent_residency" | "eligibility_summary">): string {
  if (j.citizenship === "conditional" && j.permanent_residency === "conditional") return "Citizen or permanent resident";
  if (j.citizenship === "required") return "Citizenship required";
  if (j.citizenship === "explicitly_not_required") return "Not required (stated)";
  if (j.citizenship === "conflicting") return "Conflicting";
  if (j.citizenship === "conditional") return "Conditions apply";
  if (j.permanent_residency === "required") return "Permanent residency required";
  return "Not specified";
}

/** "Not specified" — never "No" — when the posting is silent. */
export function lettersShort(j: Pick<JobRow, "letters_required" | "letter_count" | "reference_contact_count">): string {
  if (j.letter_count) return `${j.letter_count} letter${j.letter_count === 1 ? "" : "s"}`;
  if (j.letters_required === true) return "Required (count not stated)";
  if (j.letters_required === false) return "Not required (stated)";
  if (j.reference_contact_count) return `${j.reference_contact_count} referee contacts (not letters)`;
  return "Not specified";
}

export function salaryText(j: Pick<JobRow, "salary_min" | "salary_max" | "salary_currency" | "salary_period">): string | null {
  if (j.salary_min == null && j.salary_max == null) return null;
  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: j.salary_currency ?? "USD", maximumFractionDigits: 0 }).format(n);
  const range = j.salary_min != null && j.salary_max != null && j.salary_min !== j.salary_max ? `${fmt(j.salary_min)}–${fmt(j.salary_max)}` : fmt((j.salary_min ?? j.salary_max)!);
  return j.salary_period ? `${range} / ${j.salary_period}` : range;
}
