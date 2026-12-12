/**
 * Dates, deadlines and display status. Exact source precision is preserved:
 * a date-only deadline never gets an invented time, and "days left" is counted
 * in calendar days in the employer's timezone (or the labeled display timezone).
 */
import type { BaseStatus, DeadlineType } from "../types";

export const DEFAULT_DISPLAY_TZ = "America/Chicago";

export interface ParsedDate {
  date: string;                // YYYY-MM-DD (calendar date as stated)
  at: string | null;           // ISO instant when a time (and zone) was stated
  precision: "date" | "datetime" | "month";
  timezone: string | null;     // IANA zone or fixed offset like "+02:00"
  raw: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};

const TZ_ABBR: Record<string, string> = {
  et: "America/New_York", est: "America/New_York", edt: "America/New_York", eastern: "America/New_York",
  ct: "America/Chicago", cst: "America/Chicago", cdt: "America/Chicago", central: "America/Chicago",
  mt: "America/Denver", mst: "America/Denver", mdt: "America/Denver", mountain: "America/Denver",
  pt: "America/Los_Angeles", pst: "America/Los_Angeles", pdt: "America/Los_Angeles", pacific: "America/Los_Angeles",
  akst: "America/Anchorage", hst: "Pacific/Honolulu",
  utc: "UTC", gmt: "UTC", z: "UTC", bst: "Europe/London", cet: "Europe/Berlin", cest: "Europe/Berlin",
  jst: "Asia/Tokyo", kst: "Asia/Seoul", ist: "Asia/Kolkata", aest: "Australia/Sydney", aedt: "Australia/Sydney",
};

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function validYmd(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isValidTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function dateInTz(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function tzOffsetMinutes(instant: Date, tz: string): number {
  const fixed = tz.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (fixed) return (fixed[1] === "-" ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3]));
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(instant);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  return Math.round((asUtc - instant.getTime()) / 60000);
}

/** Convert a wall-clock time in a zone to a UTC instant (handles DST by iterating). */
export function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, ss: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm, ss);
  let instant = new Date(guess - tzOffsetMinutes(new Date(guess), tz) * 60000);
  instant = new Date(guess - tzOffsetMinutes(instant, tz) * 60000);
  return instant;
}

/** Whole calendar days from date a to date b (YYYY-MM-DD). */
export function calendarDaysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/**
 * Parse a date string from structured data (ISO 8601). "YYYY-MM-DD" and midnight
 * timestamps without an offset are treated as date-only (no invented time).
 */
export function parseStructuredDate(value: unknown): ParsedDate | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]) ? { date: raw, at: null, precision: "date", timezone: null, raw } : null;
  m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return null;
  const [y, mo, d, hh, mi, ss] = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0)];
  if (!validYmd(y, mo, d)) return null;
  const zone = m[7];
  if (!zone) {
    // No offset: a bare midnight is almost always a date-only value serialized as datetime.
    if (hh === 0 && mi === 0 && ss === 0) return { date: ymd(y, mo, d), at: null, precision: "date", timezone: null, raw };
    return { date: ymd(y, mo, d), at: null, precision: "date", timezone: null, raw }; // time without zone is ambiguous → keep date only
  }
  const tz = zone.toUpperCase() === "Z" ? "UTC" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  const at = zonedToUtc(y, mo, d, hh, mi, ss, tz);
  return { date: ymd(y, mo, d), at: at.toISOString(), precision: "datetime", timezone: tz, raw };
}

/**
 * Parse a human-written date (e.g. "December 23, 2026", "23 Dec 2026",
 * "Dec. 23, 2026 at 11:59 PM EST", "2026-12-23"). Numeric dates like 03/04/2026 are
 * only accepted when unambiguous.
 */
export function parseHumanDate(text: string, referenceYear?: number): ParsedDate | null {
  const raw = text.trim();
  const iso = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  let y = 0, mo = 0, d = 0;
  if (iso) { y = +iso[1]; mo = +iso[2]; d = +iso[3]; }
  else {
    const mdy = raw.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
    const dmy = raw.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
    const num = raw.match(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/);
    if (mdy && MONTHS[mdy[1].toLowerCase()]) { mo = MONTHS[mdy[1].toLowerCase()]; d = +mdy[2]; y = +mdy[3]; }
    else if (dmy && MONTHS[dmy[2].toLowerCase()]) { d = +dmy[1]; mo = MONTHS[dmy[2].toLowerCase()]; y = +dmy[3]; }
    else if (num) {
      const a = +num[1], b = +num[2];
      if (a > 12 && b <= 12) { d = a; mo = b; } else if (b > 12 && a <= 12) { mo = a; d = b; } else if (a === b) { mo = a; d = b; } else return null;
      y = +num[3];
    } else {
      const noYear = raw.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
      if (!noYear || !MONTHS[noYear[1].toLowerCase()] || !referenceYear) return null;
      mo = MONTHS[noYear[1].toLowerCase()]; d = +noYear[2]; y = referenceYear;
    }
  }
  if (!validYmd(y, mo, d)) return null;
  const date = ymd(y, mo, d);
  let hh = -1, mi = 0, zoneWord: string | undefined;
  const t12 = raw.match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?(?![a-z])\s*\(?([A-Za-z]{1,7})?\)?/i);
  const t24 = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*\(?([A-Za-z]{2,7})?\)?/);
  if (t12) {
    hh = +t12[1] % 12 + (t12[3].toLowerCase() === "p" ? 12 : 0);
    mi = t12[2] ? +t12[2] : 0;
    zoneWord = t12[4]?.toLowerCase();
  } else if (t24) {
    hh = +t24[1]; mi = +t24[2]; zoneWord = t24[3]?.toLowerCase();
  }
  const tz = zoneWord ? TZ_ABBR[zoneWord] : undefined;
  if (hh >= 0 && hh < 24 && tz) {
    return { date, at: zonedToUtc(y, mo, d, hh, mi, 0, tz).toISOString(), precision: "datetime", timezone: tz, raw };
  }
  return { date, at: null, precision: "date", timezone: null, raw };
}

/**
 * Instant after which the stated deadline has passed.
 * Date-only: end of that calendar day in the employer timezone (or display timezone).
 */
export function deadlineCutoff(opts: { date: string | null; at: string | null; precision: "date" | "datetime" | null; timezone: string | null; displayTz?: string }): string | null {
  if (opts.precision === "datetime" && opts.at) return opts.at;
  if (!opts.date) return null;
  const tz = opts.timezone && (isValidTimeZone(opts.timezone) || /^[+-]\d{2}:\d{2}$/.test(opts.timezone)) ? opts.timezone : (opts.displayTz ?? DEFAULT_DISPLAY_TZ);
  const [y, m, d] = opts.date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return zonedToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0, tz).toISOString();
}

export type DisplayStatusKey =
  | "open" | "closing_soon" | "due_today" | "past_deadline" | "closed" | "unverified" | "inaccessible" | "archived";

export interface DisplayStatus {
  key: DisplayStatusKey;
  label: string;
  tone: "positive" | "warning" | "critical" | "neutral";
  daysLeft: number | null;
  deadlineText: string;       // e.g. "Dec 23 · 12 days left", "Rolling review", "Not stated"
  timezoneNote: string | null;
}

export interface StatusInput {
  status: BaseStatus;
  publication_state?: string;
  deadline_type: DeadlineType;
  deadline_date: string | null;
  deadline_at: string | null;
  deadline_precision: "date" | "datetime" | null;
  deadline_timezone: string | null;
  deadline_tz_assumed?: boolean;
}

export function formatDate(date: string | null, opts: { withYear?: boolean } = {}): string {
  if (!date) return "Not stated";
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: opts.withYear ? "numeric" : undefined, timeZone: "UTC" });
}

export function formatInstant(iso: string | null, tz: string): string {
  if (!iso) return "Not stated";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short" });
}

export function computeDisplayStatus(job: StatusInput, now: Date = new Date(), displayTz = DEFAULT_DISPLAY_TZ): DisplayStatus {
  const tz = job.deadline_timezone && (isValidTimeZone(job.deadline_timezone) || /^[+-]\d{2}:\d{2}$/.test(job.deadline_timezone))
    ? job.deadline_timezone : displayTz;
  const tzNote = job.deadline_date && (!job.deadline_timezone || job.deadline_tz_assumed) ? `Days counted in ${displayTz}` : null;

  let daysLeft: number | null = null;
  let pastDeadline = false;
  let dueToday = false;
  let deadlineText = "Not stated";

  if (job.deadline_type === "rolling") deadlineText = "Rolling review";
  if (job.deadline_type === "open_until_filled") deadlineText = "Open until filled";

  if (job.deadline_date) {
    const today = /^[+-]/.test(tz)
      ? new Date(now.getTime() + tzOffsetMinutes(now, tz) * 60000).toISOString().slice(0, 10)
      : dateInTz(now, tz);
    daysLeft = calendarDaysBetween(today, job.deadline_date);
    if (job.deadline_precision === "datetime" && job.deadline_at) {
      pastDeadline = now.getTime() > new Date(job.deadline_at).getTime();
      dueToday = !pastDeadline && daysLeft === 0;
    } else {
      pastDeadline = daysLeft < 0;
      dueToday = daysLeft === 0; // a date-only deadline is not closed early on its own day
    }
    const base = formatDate(job.deadline_date);
    deadlineText = pastDeadline ? `${base} · passed`
      : dueToday ? `${base} · Due today`
      : `${base} · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left`;
    if (job.deadline_type === "rolling") deadlineText = `Rolling review · ${deadlineText}`;
  }

  if (job.publication_state === "archived") return { key: "archived", label: "Archived", tone: "neutral", daysLeft, deadlineText, timezoneNote: tzNote };
  if (job.status === "closed") return { key: "closed", label: "Closed", tone: "critical", daysLeft, deadlineText, timezoneNote: tzNote };
  if (pastDeadline) return { key: "past_deadline", label: "Past stated deadline", tone: "critical", daysLeft, deadlineText, timezoneNote: tzNote };
  if (job.status === "inaccessible") return { key: "inaccessible", label: "Temporarily inaccessible", tone: "warning", daysLeft, deadlineText, timezoneNote: tzNote };
  if (dueToday) return { key: "due_today", label: "Due today", tone: "warning", daysLeft, deadlineText, timezoneNote: tzNote };
  if (job.status === "open") {
    if (daysLeft !== null && daysLeft <= 7) return { key: "closing_soon", label: "Closing soon", tone: "warning", daysLeft, deadlineText, timezoneNote: tzNote };
    return { key: "open", label: "Open", tone: "positive", daysLeft, deadlineText, timezoneNote: tzNote };
  }
  return { key: "unverified", label: "Status unverified", tone: "neutral", daysLeft, deadlineText, timezoneNote: tzNote };
}
