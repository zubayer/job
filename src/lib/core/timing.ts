/** Deterministic extraction of deadline / review / posting dates and closure wording from visible text. */
import type { DeadlineType } from "../types";
import { parseHumanDate, type ParsedDate } from "./dates";
import { splitSentences, truncate } from "./text";

export interface TimingResult {
  deadline: ParsedDate | null;
  deadlineExcerpt: string | null;
  deadlineType: DeadlineType;
  deadlineTypeExcerpt: string | null;
  reviewBegins: ParsedDate | null;
  reviewExcerpt: string | null;
  posted: ParsedDate | null;
  postedExcerpt: string | null;
  deadlineConflict: { values: string[]; excerpts: string[] } | null;
}

const DEADLINE_RE = /\b(application deadline|deadline( to apply| for applications)?|apply by|apply before|closing date|close[sd]? on|closes|applications? (are |is |must be |should be )?(due|received|submitted)( by| before| no later than| on)?|submit (your |all )?(application|materials)[^.]{0,40}\b(by|before|no later than)|no later than|last date (to|for) appl(y|ication)|end date)\b/i;
const REVIEW_RE = /\b(review of (applications|applicants|candidates) (will )?(begin|start|commence)|applications will be reviewed (beginning|starting)|(priority|first) (consideration|review|deadline)|screening (will )?(begin|start)s?)\b/i;
const ROLLING_RE = /\b(rolling basis|on a rolling|rolling review|reviewed as (they are )?received|reviewed continuously|continuous(ly)? review)\b/i;
const UNTIL_FILLED_RE = /\b(until (the )?(position|job|role|vacancy) (is|has been) filled|open until filled|until filled|until a suitable candidate)\b/i;
const POSTED_RE = /\b(date posted|posted on|posting date|posted:|published on|publication date|opening date|open date|date opened)\b/i;

export const CLOSED_RE = /\b(no longer (accepting|available|open|active)|position has been filled|(job|position|posting|requisition|vacancy|role) (is|has been) (closed|filled|removed|expired|cancelled|canceled)|posting has expired|applications? (are |is )?(now )?closed|job (is )?no longer available|not accepting (new )?applications|this job (posting )?(has )?expired|recruitment (is |has )?(closed|ended)|(job|position|posting|role|vacancy|opening)\b[^.!?]{0,60}\b(has been|was|is now) (filled|closed|removed)|no longer exists)\b/i;

export function extractTiming(text: string, referenceYear: number): TimingResult {
  const r: TimingResult = {
    deadline: null, deadlineExcerpt: null, deadlineType: "not_specified", deadlineTypeExcerpt: null,
    reviewBegins: null, reviewExcerpt: null, posted: null, postedExcerpt: null, deadlineConflict: null,
  };
  const deadlines: { d: ParsedDate; s: string }[] = [];

  for (const s of splitSentences(text)) {
    if (REVIEW_RE.test(s)) {
      const d = parseHumanDate(s, referenceYear);
      if (d && !r.reviewBegins) { r.reviewBegins = d; r.reviewExcerpt = truncate(s, 300); }
      if (ROLLING_RE.test(s) || /until (the position is )?filled/i.test(s)) { /* fallthrough to deadline-type checks */ }
      else continue;
    }
    if (UNTIL_FILLED_RE.test(s) && r.deadlineType !== "rolling") { r.deadlineType = "open_until_filled"; r.deadlineTypeExcerpt = truncate(s, 300); }
    if (ROLLING_RE.test(s)) { r.deadlineType = "rolling"; r.deadlineTypeExcerpt = truncate(s, 300); }
    if (DEADLINE_RE.test(s) && !REVIEW_RE.test(s)) {
      const d = parseHumanDate(s, referenceYear);
      if (d) deadlines.push({ d, s });
    }
    if (!r.posted && POSTED_RE.test(s)) {
      const d = parseHumanDate(s, undefined);
      if (d) { r.posted = d; r.postedExcerpt = truncate(s, 300); }
    }
  }

  if (deadlines.length) {
    const distinct = [...new Set(deadlines.map((x) => x.d.date))];
    r.deadline = deadlines[0].d;
    r.deadlineExcerpt = truncate(deadlines[0].s, 300);
    if (distinct.length > 1) r.deadlineConflict = { values: distinct, excerpts: deadlines.map((x) => truncate(x.s, 300)!) };
    if (r.deadlineType === "not_specified") r.deadlineType = "fixed";
  }
  return r;
}

export function detectClosed(text: string): string | null {
  for (const s of splitSentences(text)) {
    // "...until the position is filled" describes an open posting, not a closed one.
    const cleaned = s.replace(/\buntil (the |a |this )?(position|job|role|vacancy) (is|has been) filled\b/gi, "");
    if (CLOSED_RE.test(cleaned)) return truncate(s, 300);
  }
  return null;
}
