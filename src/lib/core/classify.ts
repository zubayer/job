/** Deterministic classification from title/text; AI output may refine it when backed by evidence. */
import type { JobFamily } from "../types";
import { splitSentences, truncate, uniq } from "./text";

const FAMILY_RULES: [JobFamily, RegExp][] = [
  ["internship", /\b(intern|internship|co-?op|summer student|student researcher)\b/i],
  ["postdoc", /\b(post-?doc(toral)?|postdoctoral|post doctoral)\b/i],
  ["faculty", /\b(professor|lecturer|faculty|tenure[- ]track|instructor of)\b/i],
  ["staff_scientist", /\bstaff scientist\b/i],
  ["research_engineer", /\bresearch (and development )?engineer\b|\br&d engineer\b/i],
  ["research_scientist", /\b(research scientist|scientist)\b/i],
  ["research_associate", /\b(research associate|research assistant|research fellow|research technician)\b/i],
  ["industrial_engineer", /\b(industrial engineer|ie engineer|industrial & systems engineer|lean engineer|continuous improvement engineer)\b/i],
  ["manufacturing_engineer", /\b(manufacturing|process|production|quality) engineer\b/i],
  ["systems_engineer", /\bsystems? engineer\b/i],
  ["data_ai", /\b(data scien|data engineer|data analyst|machine learning|ml engineer|\bai\b|artificial intelligence|deep learning|analytics|computer vision|nlp)\b/i],
];

export function classifyFamily(title: string): JobFamily {
  for (const [fam, re] of FAMILY_RULES) if (re.test(title)) return fam;
  return "other";
}

export function seniorityFrom(title: string): string | null {
  if (/\b(principal|distinguished|fellow)\b/i.test(title)) return "principal";
  if (/\b(staff)\b/i.test(title) && !/staff scientist/i.test(title)) return "staff";
  if (/\b(senior|sr\.?|lead)\b/i.test(title)) return "senior";
  if (/\b(junior|jr\.?|entry[- ]level|associate)\b/i.test(title)) return "entry";
  if (/\b(ii|2)\b/i.test(title)) return "mid";
  return null;
}

export function employmentTypeFrom(values: (string | null | undefined)[], text: string): { value: string | null; excerpt: string | null } {
  const joined = values.filter(Boolean).join(" ").toUpperCase();
  if (/INTERN/.test(joined)) return { value: "internship", excerpt: null };
  if (/FULL[_ -]?TIME/.test(joined)) return { value: "full_time", excerpt: null };
  if (/PART[_ -]?TIME/.test(joined)) return { value: "part_time", excerpt: null };
  if (/CONTRACT|CONTRACTOR/.test(joined)) return { value: "contract", excerpt: null };
  if (/TEMPORARY/.test(joined)) return { value: "temporary", excerpt: null };
  for (const s of splitSentences(text).slice(0, 400)) {
    if (/\bfull[- ]time\b/i.test(s)) return { value: "full_time", excerpt: truncate(s, 200) };
    if (/\bpart[- ]time\b/i.test(s)) return { value: "part_time", excerpt: truncate(s, 200) };
  }
  return { value: null, excerpt: null };
}

export function workModeFrom(jobLocationType: unknown, text: string): { value: "remote" | "hybrid" | "on_site" | null; excerpt: string | null } {
  if (typeof jobLocationType === "string" && /TELECOMMUTE/i.test(jobLocationType)) return { value: "remote", excerpt: null };
  for (const s of splitSentences(text).slice(0, 400)) {
    if (/\bhybrid\b/i.test(s) && /\b(work|role|position|schedule|remote|office|on-?site)\b/i.test(s)) return { value: "hybrid", excerpt: truncate(s, 200) };
    if (/\b(fully remote|100% remote|remote position|this (role|position) is remote|work from home|remote-first)\b/i.test(s)) return { value: "remote", excerpt: truncate(s, 200) };
    if (/\b(on-?site|in-?person|in the office)\b/i.test(s) && /\b(required|position|role|work|expected|location)\b|\(on-?site\)/i.test(s)) return { value: "on_site", excerpt: truncate(s, 200) };
  }
  return { value: null, excerpt: null };
}

/** Curated vocabulary for skill tags; only matched terms are used (no invention). */
const SKILL_VOCAB = [
  "Python", "R", "MATLAB", "C++", "C#", "Java", "JavaScript", "TypeScript", "SQL", "Julia", "Fortran", "Rust", "Go", "Scala", "SAS", "SPSS", "Stata",
  "PyTorch", "TensorFlow", "scikit-learn", "Spark", "Hadoop", "Tableau", "Power BI", "Excel", "Git", "Linux", "Docker", "Kubernetes", "AWS", "Azure", "GCP",
  "Machine Learning", "Deep Learning", "Computer Vision", "NLP", "Statistics", "Data Analysis", "Optimization", "Simulation", "Reinforcement Learning",
  "Spectroscopy", "Microwave Spectroscopy", "Rotational Spectroscopy", "Mass Spectrometry", "NMR", "X-ray Crystallography", "Microscopy", "Electron Microscopy", "Laser",
  "Quantum Chemistry", "Molecular Dynamics", "DFT", "Physical Chemistry", "Analytical Chemistry", "Organic Synthesis", "Electrochemistry", "Materials Science",
  "Cell Culture", "CRISPR", "PCR", "Bioinformatics", "Genomics", "Proteomics", "Immunology", "Neuroscience",
  "CAD", "SolidWorks", "AutoCAD", "CATIA", "Creo", "ANSYS", "COMSOL", "FEA", "CFD", "CNC", "PLC", "LabVIEW",
  "Lean", "Six Sigma", "Kaizen", "Value Stream Mapping", "Root Cause Analysis", "FMEA", "SPC", "DOE", "Supply Chain", "Logistics", "Operations Research",
  "Discrete Event Simulation", "Arena", "Simio", "AnyLogic", "ERP", "SAP", "Project Management", "Quality Assurance", "ISO 9001", "GD&T",
  "Systems Engineering", "MBSE", "SysML", "Requirements Management", "Reliability Engineering", "Human Factors", "Ergonomics", "Safety Engineering",
  "Transportation", "Traffic Safety", "GIS", "Signal Processing", "Embedded Systems", "FPGA", "Robotics", "Control Systems", "Power Systems",
];

export function matchSkills(text: string, limit = 12): string[] {
  const counts = new Map<string, number>();
  for (const skill of SKILL_VOCAB) {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = skill.length <= 2 ? new RegExp(`(?<![\\w-])${escaped}(?![\\w+#-])`, "g") : new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "gi");
    const m = text.match(re);
    if (m && m.length) counts.set(skill, m.length);
  }
  // Single-letter "R" needs a programming context to avoid false positives.
  if (counts.has("R") && !/\b(R programming|R\/|\/R\b|R, Python|Python, R|R or Python|Python or R|in R\b|R language|RStudio)\b/.test(text)) counts.delete("R");
  if (counts.has("Go") && !/\b(Golang|Go programming|Go,\s|, Go\b)/.test(text)) counts.delete("Go");
  // Prefer the more specific term when both match (e.g. "Rotational Spectroscopy" over "Spectroscopy").
  for (const k of [...counts.keys()]) for (const other of counts.keys()) if (other !== k && other.toLowerCase().includes(k.toLowerCase())) counts.delete(k);
  return uniq([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)).slice(0, limit);
}

export function parseSalary(text: string): { min: number | null; max: number | null; currency: string | null; period: string | null; text: string | null } {
  for (const s of splitSentences(text)) {
    const m = s.match(/([$€£])\s?([\d,]+(?:\.\d+)?)\s*([kK])?\s*(?:-|–|—|to)\s*\1?\s?([\d,]+(?:\.\d+)?)\s*([kK])?(?:\s*(?:USD|EUR|GBP|CAD|AUD))?\s*(?:per|\/|a|an)?\s*(year|yr|annum|annually|hour|hr|hourly|month|monthly|week)?/);
    const single = !m && s.match(/\b(salary|stipend|compensation|pay)\b[^.]{0,40}?([$€£])\s?([\d,]+(?:\.\d+)?)\s*([kK])?\s*(?:per|\/|a|an)?\s*(year|yr|annum|annually|hour|hr|month)?/i);
    if (!m && !single) continue;
    const cur = (sym: string) => (sym === "$" ? (/\b(CAD|AUD|NZD|SGD|HKD)\b/.exec(s)?.[1] ?? "USD") : sym === "€" ? "EUR" : "GBP");
    const num = (v: string, k?: string) => Number(v.replace(/,/g, "")) * (k ? 1000 : 1);
    const per = (p?: string) => !p ? null : /hour|hr/.test(p) ? "hour" : /month/.test(p) ? "month" : /week/.test(p) ? "week" : "year";
    if (m) {
      const min = num(m[2], m[3]), max = num(m[4], m[5] ?? m[3]);
      if (!(min > 0 && max >= min)) continue;
      return { min, max, currency: cur(m[1]), period: per(m[6]?.toLowerCase()) ?? (min > 1000 ? "year" : null), text: truncate(s, 200) };
    }
    if (single) {
      const v = num(single[3], single[4]);
      if (v > 0) return { min: v, max: v, currency: cur(single[2]), period: per(single[5]?.toLowerCase()) ?? (v > 1000 ? "year" : null), text: truncate(s, 200) };
    }
  }
  return { min: null, max: null, currency: null, period: null, text: null };
}
