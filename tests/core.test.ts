import { describe, expect, test } from "vitest";
import { applyHref, canonicalKey, normalizeUrl, parseSubmittedUrl, safeHref } from "@/lib/core/url";
import { isBlockedAddress, isBlockedHostname } from "@/lib/core/ssrf";
import { computeDisplayStatus, deadlineCutoff, parseHumanDate, parseStructuredDate } from "@/lib/core/dates";
import { parseDegree, parseEligibility, parseReferences } from "@/lib/core/eligibility";
import { detectClosed, extractTiming } from "@/lib/core/timing";
import { classifyFamily, matchSkills, parseSalary } from "@/lib/core/classify";
import { decidePublication } from "@/lib/core/publish";
import { excerptAppearsIn, splitSentences } from "@/lib/core/text";

describe("URL normalization", () => {
  test("strips tracking params but keeps job identifiers", () => {
    const n = normalizeUrl("https://Boards.Greenhouse.io/acme/jobs/123?gh_jid=123&utm_source=x&gclid=abc#apply");
    expect(n).toBe("https://boards.greenhouse.io/acme/jobs/123?gh_jid=123");
    expect(normalizeUrl("https://jobs.example.edu/postings/9?jobId=77&ref=linkedin")).toBe("https://jobs.example.edu/postings/9?jobId=77");
  });
  test("canonical key ignores scheme, www and trailing slash", () => {
    expect(canonicalKey("http://www.example.org/jobs/1/")).toBe(canonicalKey("https://example.org/jobs/1?utm_medium=email"));
  });
  test("rejects invalid, credentialed and non-http URLs", () => {
    expect(() => parseSubmittedUrl("")).toThrow();
    expect(() => parseSubmittedUrl("javascript:alert(1)")).toThrow();
    expect(() => parseSubmittedUrl("ftp://example.com/job")).toThrow();
    expect(() => parseSubmittedUrl("https://user:pw@example.com/job")).toThrow();
    expect(() => parseSubmittedUrl("https://example.com:8080/job")).toThrow();
    expect(parseSubmittedUrl("example.com/jobs/1").toString()).toBe("https://example.com/jobs/1");
  });
  test("safeHref blocks script URLs", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,<script>")).toBeNull();
    expect(safeHref("https://ok.example/apply")).toBe("https://ok.example/apply");
  });
});

describe("SSRF guards", () => {
  test.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1"])("%s is blocked", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });
  test.each(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946", "8.8.8.8"])("%s is allowed", (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
  test("blocks internal hostnames and numeric IP tricks", () => {
    for (const h of ["localhost", "foo.localhost", "metadata.google.internal", "2130706433", "0x7f.0.0.1", "[::1]", "127.1", "db.internal"]) expect(isBlockedHostname(h)).toBe(true);
    expect(isBlockedHostname("jobs.example.edu")).toBe(false);
  });
});

describe("dates and status", () => {
  const base = { status: "open" as const, deadline_type: "fixed" as const, deadline_at: null, deadline_precision: "date" as const, deadline_timezone: "America/Chicago" };

  test("date-only deadline is 'Due today' all day in employer timezone, not closed early", () => {
    const late = new Date("2026-12-23T23:30:00-06:00"); // 11:30pm Chicago
    const s = computeDisplayStatus({ ...base, deadline_date: "2026-12-23" }, late);
    expect(s.key).toBe("due_today");
    const next = computeDisplayStatus({ ...base, deadline_date: "2026-12-23" }, new Date("2026-12-24T00:10:00-06:00"));
    expect(next.key).toBe("past_deadline");
    expect(next.label).toBe("Past stated deadline"); // not "Closed": actual closure unverified
  });

  test("days left counted in calendar days of the employer timezone", () => {
    const now = new Date("2026-12-11T05:00:00Z"); // Dec 10 evening in Los Angeles, Dec 11 in UTC
    const la = computeDisplayStatus({ ...base, deadline_date: "2026-12-23", deadline_timezone: "America/Los_Angeles" }, now);
    expect(la.daysLeft).toBe(13);
    const utc = computeDisplayStatus({ ...base, deadline_date: "2026-12-23", deadline_timezone: "UTC" }, now);
    expect(utc.daysLeft).toBe(12);
  });

  test("closing soon within 7 days only when open", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    expect(computeDisplayStatus({ ...base, deadline_date: "2026-12-23" }, now).key).toBe("closing_soon");
    expect(computeDisplayStatus({ ...base, status: "unverified", deadline_date: "2026-12-23" }, now).key).toBe("unverified");
  });

  test("exact timestamp deadline respected", () => {
    const s = { ...base, deadline_date: "2026-12-23", deadline_at: "2026-12-23T22:59:00Z", deadline_precision: "datetime" as const };
    expect(computeDisplayStatus(s, new Date("2026-12-23T22:58:00Z")).key).toBe("due_today");
    expect(computeDisplayStatus(s, new Date("2026-12-23T23:00:00Z")).key).toBe("past_deadline");
  });

  test("missing deadline stays unknown; rolling review is a deadline type, not open status", () => {
    const none = computeDisplayStatus({ ...base, status: "unverified", deadline_type: "not_specified", deadline_date: null, deadline_precision: null });
    expect(none.deadlineText).toBe("Not stated");
    expect(none.daysLeft).toBeNull();
    const rolling = computeDisplayStatus({ ...base, status: "unverified", deadline_type: "rolling", deadline_date: null, deadline_precision: null });
    expect(rolling.deadlineText).toBe("Rolling review");
    expect(rolling.key).toBe("unverified");
  });

  test("temporary inaccessibility is not closed", () => {
    expect(computeDisplayStatus({ ...base, status: "inaccessible", deadline_date: null, deadline_precision: null }).key).toBe("inaccessible");
  });

  test("structured dates keep precision; bare midnight is date-only", () => {
    expect(parseStructuredDate("2026-12-23")?.precision).toBe("date");
    expect(parseStructuredDate("2026-12-23T00:00:00")?.precision).toBe("date");
    const dt = parseStructuredDate("2026-12-23T23:59:00-05:00");
    expect(dt?.precision).toBe("datetime");
    expect(dt?.at).toBe("2026-12-24T04:59:00.000Z");
    expect(parseStructuredDate("not a date")).toBeNull();
  });

  test("human dates", () => {
    expect(parseHumanDate("Application deadline: December 23, 2026")?.date).toBe("2026-12-23");
    expect(parseHumanDate("Apply by 5 Jan 2027")?.date).toBe("2027-01-05");
    expect(parseHumanDate("due 03/04/2026")).toBeNull(); // ambiguous
    expect(parseHumanDate("due 13/04/2026")?.date).toBe("2026-04-13");
    const t = parseHumanDate("Applications due Jan 15, 2027 at 11:59 PM EST");
    expect(t?.precision).toBe("datetime");
    expect(t?.timezone).toBe("America/New_York");
    expect(t?.at).toBe("2027-01-16T04:59:00.000Z");
  });

  test("deadline cutoff for date-only uses end of day in zone", () => {
    expect(deadlineCutoff({ date: "2026-12-23", at: null, precision: "date", timezone: "America/Chicago" })).toBe("2026-12-24T06:00:00.000Z");
  });
});

describe("eligibility", () => {
  test("U.S. citizen OR permanent resident is preserved as alternatives", () => {
    const { eligibility } = parseEligibility("Applicants must be U.S. citizens or lawful permanent residents at the time of application.");
    expect(eligibility.citizenship).toBe("conditional");
    expect(eligibility.permanent_residency).toBe("conditional");
    expect(eligibility.summary).toMatch(/either one/);
  });
  test("citizenship alone", () => {
    expect(parseEligibility("Must be a U.S. Citizen.").eligibility.citizenship).toBe("required");
  });
  test("silence is not_specified (never 'No')", () => {
    const { eligibility } = parseEligibility("We study molecular dynamics with lasers. The candidate will write papers.");
    for (const k of ["citizenship", "permanent_residency", "sponsorship", "opt_cpt", "clearance", "export_control", "work_authorization"] as const) expect(eligibility[k]).toBe("not_specified");
    expect(eligibility.summary).toBeNull();
  });
  test("no sponsorship does not imply anything about OPT/CPT", () => {
    const { eligibility } = parseEligibility("The university is unable to sponsor H-1B visas for this position.");
    expect(eligibility.sponsorship).toBe("not_available");
    expect(eligibility.opt_cpt).toBe("not_specified");
    expect(eligibility.citizenship).toBe("not_specified");
  });
  test("explicit OPT wording", () => {
    expect(parseEligibility("Candidates on F-1 OPT are eligible to apply.").eligibility.opt_cpt).toBe("accepted");
    expect(parseEligibility("Students on OPT or CPT are not eligible for this role.").eligibility.opt_cpt).toBe("not_accepted");
    expect(parseEligibility("Please opt in to email alerts.").eligibility.opt_cpt).toBe("not_specified");
  });
  test("sponsorship available vs conflicting", () => {
    expect(parseEligibility("Visa sponsorship is available for the successful candidate.").eligibility.sponsorship).toBe("available");
    expect(parseEligibility("Visa sponsorship is available. We will not sponsor visas for this role.").eligibility.sponsorship).toBe("conflicting");
  });
  test("clearance and export control are separate from citizenship", () => {
    const { eligibility } = parseEligibility("Must be able to obtain a DOE Q clearance. This position involves access to export-controlled information subject to ITAR.");
    expect(eligibility.clearance).toBe("conditional");
    expect(eligibility.export_control).toBe("required");
    expect(eligibility.citizenship).toBe("not_specified");
  });
  test("citizenship explicitly not required", () => {
    expect(parseEligibility("Applicants of all nationalities are welcome; citizenship is not required.").eligibility.citizenship).toBe("explicitly_not_required");
  });
});

describe("references", () => {
  test("three references is NOT three letters", () => {
    const { references } = parseReferences("Please provide the names and contact information of three references.");
    expect(references.contact_count).toBe(3);
    expect(references.letter_count).toBeNull();
    expect(references.letters_required).toBeNull();
  });
  test("explicit letters", () => {
    const { references } = parseReferences("Applicants should arrange for three letters of recommendation to be sent to the search committee.");
    expect(references.letter_count).toBe(3);
    expect(references.letters_required).toBe(true);
  });
  test("later-stage letters", () => {
    const { references } = parseReferences("Letters of reference will be requested from shortlisted candidates at a later stage.");
    expect(references.later_stage).toBe(true);
    expect(references.letters_required).toBeNull();
  });
  test("nothing stated → null, not false", () => {
    const { references } = parseReferences("Submit a CV and cover letter.");
    expect(references.letters_required).toBeNull();
    expect(references.letter_count).toBeNull();
  });
});

describe("timing, closure, classification", () => {
  test("rolling review differs from deadline", () => {
    const t = extractTiming("Review of applications will begin January 5, 2027 and continue on a rolling basis until the position is filled.", 2026);
    expect(t.reviewBegins?.date).toBe("2027-01-05");
    expect(t.deadline).toBeNull();
    expect(t.deadlineType).toBe("rolling");
  });
  test("fixed deadline and conflicting deadlines flagged", () => {
    const t = extractTiming("Application deadline: December 23, 2026.\nApplications must be received by January 2, 2027.", 2026);
    expect(t.deadline?.date).toBe("2026-12-23");
    expect(t.deadlineConflict?.values).toEqual(["2026-12-23", "2027-01-02"]);
  });
  test("closure wording", () => {
    expect(detectClosed("Sorry, this job is no longer accepting applications.")).toBeTruthy();
    expect(detectClosed("Apply now for this open position.")).toBeNull();
  });
  test("families, skills, salary, degree", () => {
    expect(classifyFamily("Postdoctoral Research Associate")).toBe("postdoc");
    expect(classifyFamily("Senior Manufacturing Engineer")).toBe("manufacturing_engineer");
    expect(matchSkills("Experience with Python and rotational spectroscopy; Python scripting.")).toEqual(["Python", "Rotational Spectroscopy"]);
    expect(matchSkills("Researchers in our group work hard.")).toEqual([]);
    expect(parseSalary("The salary range is $60,000 - $65,000 per year.")).toMatchObject({ min: 60000, max: 65000, currency: "USD", period: "year" });
    expect(parseSalary("Competitive salary.").min).toBeNull();
    expect(parseDegree("A Ph.D. in chemistry or physics is required. Master's preferred.").degree).toBe("phd");
  });
});

describe("evidence and publishing", () => {
  test("excerpt must exist in source", () => {
    const src = "Applicants must be U.S. citizens or lawful permanent residents.";
    expect(excerptAppearsIn("must be U.S. citizens or lawful permanent residents", src)).toBe(true);
    expect(excerptAppearsIn("Visa sponsorship is available", src)).toBe(false);
  });
  test("sentence splitter keeps U.S. Citizens together", () => {
    expect(splitSentences("Must be a U.S. Citizen. Apply now.")).toEqual(["Must be a U.S. Citizen.", "Apply now."]);
  });
  test("publication requires identity and official source", () => {
    const ok = decidePublication({ title: "X", titleVerified: true, organizationName: "Y", organizationVerified: true, officialSourceOk: true, descriptionChars: 900, multiJob: false, notAJob: false, identityConflicts: [] });
    expect(ok.publish).toBe(true);
    const blocked = decidePublication({ title: "X", titleVerified: true, organizationName: "Y", organizationVerified: true, officialSourceOk: false, descriptionChars: 900, multiJob: false, notAJob: false, identityConflicts: [] });
    expect(blocked.state).toBe("needs_attention");
  });
});

test("'until the position is filled' is not closure wording", () => {
  expect(detectClosed("Applications are reviewed on a rolling basis until the position is filled.")).toBeNull();
  expect(detectClosed("The position has been filled.")).toBeTruthy();
});

test("more closure phrasings", () => {
  expect(detectClosed("We're sorry… the job you are trying to apply for has been filled.")).toBeTruthy();
  expect(detectClosed("Applications will be reviewed until the position has been filled.")).toBeNull();
});

describe("applyHref", () => {
  const base = { original_url: "https://jobs.example.gov/job/123/", canonical_url: "https://jobs.example.gov/job/123", application_url: "https://ats.example.com/apply/9", locked_fields: [] as string[] };
  test("sends visitors to the pasted link, not a parser-guessed application URL", () => {
    expect(applyHref(base)).toBe("https://jobs.example.gov/job/123/");
  });
  test("a curator-edited (locked) application URL wins", () => {
    expect(applyHref({ ...base, locked_fields: ["application_url"] })).toBe("https://ats.example.com/apply/9");
  });
  test("never returns a non-http link", () => {
    expect(applyHref({ ...base, original_url: "javascript:alert(1)", canonical_url: null, application_url: null })).toBeNull();
  });
});
