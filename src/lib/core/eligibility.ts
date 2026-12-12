/**
 * Deterministic eligibility and reference parsing from the posting's own words.
 * Rules:
 *  - Silence is "not_specified", never "not required" or "No".
 *  - Citizenship, permanent residency, work authorization, sponsorship, OPT/CPT,
 *    clearance and export control are separate fields.
 *  - Alternatives are preserved ("U.S. citizen OR permanent resident" → both conditional).
 *  - Nothing is inferred from employer type, reputation or location.
 */
import type { Eligibility, OptCpt, References, Requirement, Sponsorship } from "../types";
import { parseCount, splitSentences, truncate, uniq } from "./text";

export interface FieldHit { field: string; excerpt: string; value: string | number | boolean }

const REQ_CUE = /\b(must|required|requires?|requirement|only|limited to|restricted to|need to be|needs to be|eligible|eligibility|open to|mandatory|necessary)\b/i;

/** "U.S." → "US" for matching; original sentence is kept for evidence. */
const norm = (s: string) => s.replace(/\bU\.\s?S\.(\s?A\.)?/g, "US").replace(/\bUnited States( of America)?\b/gi, "US").toLowerCase();

function combine<T extends string>(found: T[], conflicting: T, notSpecified: T, conflictPairs: [T, T][]): T {
  const set = uniq(found);
  if (set.length === 0) return notSpecified;
  if (set.length === 1) return set[0];
  for (const [a, b] of conflictPairs) if (set.includes(a) && set.includes(b)) return conflicting;
  // e.g. both "required" and "conditional": keep the stricter, explicit one
  return set[0];
}

export function parseEligibility(text: string): { eligibility: Eligibility; hits: FieldHit[] } {
  const sentences = splitSentences(text);
  const hits: FieldHit[] = [];
  const cit: Requirement[] = [], pr: Requirement[] = [], wa: Requirement[] = [], clr: Requirement[] = [], exp: Requirement[] = [];
  const sp: Sponsorship[] = [];
  const opt: OptCpt[] = [];
  const supporting: string[] = [];
  let altSummary: string | null = null;

  const add = (field: string, value: string, s: string) => {
    hits.push({ field, excerpt: truncate(s, 300)!, value });
    supporting.push(truncate(s, 300)!);
  };

  for (const s of sentences) {
    const n = norm(s);

    // --- citizenship / permanent residency --------------------------------
    const mentionsCitizen = /\bcitizen(s|ship)?\b/.test(n);
    const mentionsPR = /\b(permanent residen(t|ts|cy|ce)|green card|lawful permanent|lpr)\b/.test(n);
    if (mentionsCitizen || mentionsPR) {
      if (/(citizenship|nationality) (is |are )?not (required|a requirement|necessary)|regardless of (citizenship|nationality)|all nationalities|no citizenship requirement|irrespective of (citizenship|nationality)/.test(n)) {
        cit.push("explicitly_not_required"); add("eligibility.citizenship", "explicitly_not_required", s);
      } else if (mentionsCitizen && mentionsPR && /citizens?(hip)?[^.;]{0,40}\b(or|and\/or|\/|and)\b[^.;]{0,40}(permanent residen|green card|lawful permanent|lpr)|(permanent residen|green card)[^.;]{0,40}\b(or|and\/or|\/|and)\b[^.;]{0,40}citizen/.test(n) && REQ_CUE.test(n)) {
        cit.push("conditional"); pr.push("conditional");
        add("eligibility.citizenship", "conditional", s);
        add("eligibility.permanent_residency", "conditional", s);
        altSummary = /\bus\b/.test(n) ? "U.S. citizenship or U.S. permanent residency required (either one)" : "Citizenship or permanent residency required (either one; see wording)";
      } else if (mentionsCitizen && REQ_CUE.test(n) && !/\b(preferred|preference|encouraged|welcome)\b/.test(n) && !/\bnon-?citizens?\b/.test(n)) {
        cit.push("required"); add("eligibility.citizenship", "required", s);
      } else if (mentionsPR && REQ_CUE.test(n)) {
        pr.push("required"); add("eligibility.permanent_residency", "required", s);
      }
    }

    // --- work authorization -------------------------------------------------
    if (/\b(authori[sz]ed|authori[sz]ation|eligible|legally (able|permitted)|right|permit)\b[^.;]{0,25}\bto work\b|\bwork (authori[sz]ation|permit|eligibility)\b/.test(n)) {
      if (/not (required|necessary)/.test(n)) { wa.push("explicitly_not_required"); add("eligibility.work_authorization", "explicitly_not_required", s); }
      else if (REQ_CUE.test(n) || /\bmust\b/.test(n)) { wa.push("required"); add("eligibility.work_authorization", "required", s); }
    }

    // --- sponsorship --------------------------------------------------------
    if (/sponsor/.test(n)) {
      if (/(will not|won't|cannot|can't|can ?not|unable to|does not|do not|doesn't|don't|is not able to|are not able to|not able to|not in a position to|no)\s+(currently\s+)?(be able to\s+)?(provide|offer|support)?\s*(any\s+)?(visa|immigration|h-?1b|employment|work)?\s*(visa\s+)?sponsor/.test(n)
        || /sponsorship (is |will |would )?not (be )?(available|provided|offered|possible|considered)/.test(n)
        || /without (the )?(need for )?(current or future |now or in the future |any )?(visa |employer |immigration |employment )?sponsorship/.test(n)
        || /not eligible for (visa |immigration )?sponsorship/.test(n)
        || /\bno (visa |immigration )?sponsorship\b/.test(n)) {
        sp.push("not_available"); add("eligibility.sponsorship", "not_available", s);
      } else if (/\b(may|might|could) (be able to )?(provide )?(visa )?sponsor|sponsorship (may|might|could) be|case[- ]by[- ]case|depending on|subject to/.test(n)) {
        sp.push("conditional"); add("eligibility.sponsorship", "conditional", s);
      } else if (/sponsorship (is |will be )?(available|provided|offered|possible)|\b(will|can|able to|happy to|does) sponsor|we sponsor|visa support (is )?(available|provided)/.test(n)) {
        sp.push("available"); add("eligibility.sponsorship", "available", s);
      }
    }

    // --- OPT / CPT (explicit wording only; case-sensitive acronyms) ---------
    if (/\b(OPT|CPT|F-?1)\b|STEM OPT/.test(s)) {
      if (/\b(not|ineligible|cannot|can't|unable|excluded|exclude|no)\b/.test(n)) { opt.push("not_accepted"); add("eligibility.opt_cpt", "not_accepted", s); }
      else if (/\b(eligible|accepted|accept|welcome|encouraged|may apply|can apply|considered|acceptable)\b/.test(n)) { opt.push("accepted"); add("eligibility.opt_cpt", "accepted", s); }
      else { opt.push("conditional"); add("eligibility.opt_cpt", "conditional", s); }
    }

    // --- security clearance -------------------------------------------------
    if (/\bclearance\b/.test(n) && /(security|secret|ts\/sci|dod|doe|\bq\b|\bl\b|government|federal|public trust|clearance)/.test(n)) {
      if (/no (security )?clearance (is )?(required|needed)|clearance (is )?not (required|needed)/.test(n)) { clr.push("explicitly_not_required"); add("eligibility.clearance", "explicitly_not_required", s); }
      else if (/(ability|able) to (obtain|get|acquire)|eligib(le|ility) (to obtain|for)|obtain and maintain|be granted|may require|may be required/.test(n)) { clr.push("conditional"); add("eligibility.clearance", "conditional", s); }
      else if (/(active|current|must (have|hold|possess)|required|requires|requirement)/.test(n)) { clr.push("required"); add("eligibility.clearance", "required", s); }
    }

    // --- export control -----------------------------------------------------
    if (/export[- ]control|deemed export/.test(n) || /\bITAR\b|\bEAR\b/.test(s)) {
      if (/not subject to (us )?export|no export[- ]control/.test(n)) { exp.push("explicitly_not_required"); add("eligibility.export_control", "explicitly_not_required", s); }
      else if (/\b(may|might|could|if|potentially)\b/.test(n)) { exp.push("conditional"); add("eligibility.export_control", "conditional", s); }
      else { exp.push("required"); add("eligibility.export_control", "required", s); }
    }
  }

  const reqPairs: [Requirement, Requirement][] = [["required", "explicitly_not_required"], ["conditional", "explicitly_not_required"]];
  const eligibility: Eligibility = {
    citizenship: combine(cit, "conflicting", "not_specified", reqPairs),
    permanent_residency: combine(pr, "conflicting", "not_specified", reqPairs),
    work_authorization: combine(wa, "conflicting", "not_specified", reqPairs),
    sponsorship: combine(sp, "conflicting", "not_specified", [["available", "not_available"]]),
    opt_cpt: combine(opt, "conflicting", "not_specified", [["accepted", "not_accepted"]]),
    clearance: combine(clr, "conflicting", "not_specified", reqPairs),
    export_control: combine(exp, "conflicting", "not_specified", reqPairs),
    conditions_text: supporting.length ? uniq(supporting).join(" … ") : null,
    summary: null,
  };
  eligibility.summary = summarizeEligibility(eligibility, altSummary);
  return { eligibility, hits };
}

export function summarizeEligibility(e: Eligibility, altSummary: string | null = null): string | null {
  const parts: string[] = [];
  if (altSummary && e.citizenship === "conditional") parts.push(altSummary);
  else if (e.citizenship === "required") parts.push("Citizenship required (see wording)");
  else if (e.citizenship === "explicitly_not_required") parts.push("Citizenship not required");
  else if (e.citizenship === "conflicting") parts.push("Citizenship: conflicting statements");
  else if (e.citizenship === "conditional") parts.push("Citizenship conditions apply");
  if (e.permanent_residency === "required" && e.citizenship !== "conditional") parts.push("Permanent residency required");
  if (e.work_authorization === "required") parts.push("Work authorization required");
  if (e.sponsorship === "not_available") parts.push("No visa sponsorship");
  else if (e.sponsorship === "available") parts.push("Visa sponsorship available");
  else if (e.sponsorship === "conditional") parts.push("Sponsorship conditional");
  else if (e.sponsorship === "conflicting") parts.push("Sponsorship: conflicting statements");
  if (e.opt_cpt !== "not_specified") parts.push(`OPT/CPT: ${e.opt_cpt.replace("_", " ")}`);
  if (e.clearance === "required") parts.push("Security clearance required");
  else if (e.clearance === "conditional") parts.push("Must be able to obtain clearance");
  if (e.export_control === "required" || e.export_control === "conditional") parts.push("Export-control restrictions");
  return parts.length ? parts.join(" · ") : null;
}

/**
 * References: letters vs. referee contacts vs. later-stage requests are kept apart.
 * Counts are only set when the number is explicit. "Three references" is NOT "three letters".
 */
export function parseReferences(text: string): { references: References; hits: FieldHit[] } {
  const refs: References = { letters_required: null, letter_count: null, contact_count: null, later_stage: null, optional: null, text: null };
  const hits: FieldHit[] = [];
  const matched: string[] = [];
  const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)";

  for (const s of splitSentences(text)) {
    const n = s.toLowerCase();
    if (!/\b(letters?|references?|referees?|recommenders?)\b/.test(n)) continue;
    if (/\b(cross[- ]reference|reference (number|id|code|no\.?)|job reference|ref(erence)? #)\b/.test(n)) continue;
    let used = false;

    const isLetter = /letters? of (recommendation|reference|support)|(recommendation|reference|support) letters?|letters? from (\w+ )?(referees|references|recommenders)/.test(n);
    const isContact = /(names?|contact (information|info|details)|e-?mail (addresses|address)|phone numbers?)[^.;]{0,60}\b(references?|referees?|recommenders?)\b|\b(references?|referees?)\b[^.;]{0,30}\b(names?|contact (information|info|details))/.test(n);
    const later = /(later (stage|date|point)|at a later|subsequent(ly)?|shortlist|short-list|finalists?|upon request|will be (contacted|requested)|may be requested|if (selected|invited)|after (the )?(initial|first) (review|screening)|request(ed)? (letters|references) (from|of) )/.test(n);
    const optional = /\boptional\b|\bnot required\b|\bencouraged but not\b/.test(n);

    if (isLetter) {
      const m = n.match(new RegExp(`\\b${NUM}\\s+(?:\\w+\\s+){0,2}?(?:confidential\\s+|signed\\s+)?(?:letters? of (?:recommendation|reference|support)|(?:recommendation|reference|support) letters?|letters?)\\b`));
      const atLeast = n.match(new RegExp(`at least ${NUM}`));
      const count = parseCount(m?.[1]) ?? null;
      if (count !== null && !/\bor\b\s*\d/.test(n.slice(m!.index!, m!.index! + 20))) { refs.letter_count = count; hits.push({ field: "references.letter_count", excerpt: truncate(s, 300)!, value: count }); }
      else if (atLeast) refs.letter_count = parseCount(atLeast[1]);
      if (later && !/\b(submit|include|upload|attach)\b[^.;]*\b(with|along with|as part of) (your|the) application/.test(n)) { refs.later_stage = true; }
      else if (optional) { refs.optional = true; refs.letters_required = false; }
      else { refs.letters_required = true; hits.push({ field: "references.letters_required", excerpt: truncate(s, 300)!, value: true }); }
      used = true;
    }
    if (isContact) {
      const m = n.match(new RegExp(`\\b${NUM}\\s+(?:\\w+\\s+){0,2}?(?:professional\\s+|academic\\s+)?(?:references?|referees?|recommenders?)\\b`));
      const count = parseCount(m?.[1]);
      if (count !== null) { refs.contact_count = count; hits.push({ field: "references.contact_count", excerpt: truncate(s, 300)!, value: count }); }
      if (later && !isLetter) refs.later_stage = true;
      if (optional && !isLetter) refs.optional = true;
      used = true;
    }
    if (!used && /\b(references?|referees?|recommendation)\b/.test(n) && /\b(submit|provide|include|list|request|required|contact|arrange|names?)\b/.test(n)) {
      if (later) refs.later_stage = true;
      if (optional) refs.optional = true;
      used = true;
    }
    if (used) matched.push(truncate(s, 300)!);
  }
  refs.text = matched.length ? uniq(matched).slice(0, 4).join(" … ") : null;
  if (refs.text) hits.push({ field: "references.text", excerpt: matched[0], value: true });
  return { references: refs, hits };
}

export function parseDegree(text: string): { degree: string | null; excerpt: string | null } {
  const order: [string, RegExp][] = [
    ["phd", /\b(ph\.?\s?d\.?|doctoral degree|doctorate|d\.?phil|sc\.?d\.?)\b/i],
    ["masters", /\b(master'?s|m\.s\.|m\.sc|msc|m\.eng|meng|ms degree)\b/i],
    ["bachelors", /\b(bachelor'?s|b\.s\.|b\.sc|bsc|b\.eng|undergraduate degree|ba\/bs|bs\/ba|b\.a\.)\b/i],
    ["associate", /\bassociate'?s degree\b/i],
    ["high_school", /\b(high school diploma|ged)\b/i],
  ];
  const sentences = splitSentences(text);
  const required = sentences.filter((s) => /\b(required|requires?|must|minimum|qualifications?:?|should have|eligib|completed|hold|possess|awarded)\b/i.test(s) && !/\bpreferred\b/i.test(s));
  for (const pool of [required, sentences]) {
    for (const s of pool) {
      // The lowest degree mentioned in a requirement sentence is the minimum ("Bachelor's or Master's").
      const found = order.filter(([, re]) => re.test(s)).map(([k]) => k);
      if (found.length) return { degree: found[found.length - 1], excerpt: truncate(s, 300) };
    }
  }
  return { degree: null, excerpt: null };
}
