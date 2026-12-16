import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gatherJob, type GatherDeps } from "@/lib/pipeline/gather";
import { FetchError, parseRobots, robotsAllows, type FetchResult, type JobFetcher } from "@/lib/pipeline/fetcher";
import type { StructuredExtractor, Extraction } from "@/lib/pipeline/extractor";
import { computeDisplayStatus } from "@/lib/core/dates";

const fx = (f: string) => readFileSync(path.join(__dirname, "fixtures", f), "utf8");

class FixtureFetcher implements JobFetcher {
  calls: string[] = [];
  constructor(private routes: Record<string, { body?: string; status?: number; type?: string; error?: FetchError }>) {}
  async fetch(url: string): Promise<FetchResult> {
    this.calls.push(url);
    const r = this.routes[url];
    if (!r) throw new FetchError("http_error", "HTTP 404", 404, url);
    if (r.error) throw r.error;
    return { url, status: r.status ?? 200, contentType: r.type ?? "text/html", body: r.body ?? "", redirects: [] };
  }
}

const deps = (fetcher: JobFetcher, extractor: StructuredExtractor | null = null): GatherDeps => ({
  fetcher, extractor, search: null, aiBudgetOk: async () => true, now: () => new Date("2026-12-11T18:00:00Z"), displayTz: "America/Chicago", maxSearchCalls: 0,
});

describe("pipeline with fixtures (no AI, no search → degraded mode)", () => {
  test("structured JobPosting page publishes with verified facts", async () => {
    const url = "https://jobs.example.edu/postings/4471?utm_source=newsletter";
    const out = await gatherJob(url, deps(new FixtureFetcher({ "https://jobs.example.edu/postings/4471": { body: fx("structured.html") } })));
    expect(out.kind).toBe("draft");
    if (out.kind !== "draft") return;
    const j = out.draft.job;
    expect(out.draft.decision.publish).toBe(true);
    expect(j.title).toBe("Postdoctoral Research Associate");
    expect(j.organization_name).toBe("Example University");
    expect(j.job_family).toBe("postdoc");
    expect(j.posted_at).toBe("2026-12-10");
    expect(j.deadline_date).toBe("2026-12-23");
    expect(j.deadline_precision).toBe("date");
    expect(j.review_begins_at).toBe("2026-12-15");
    expect(j.citizenship).toBe("conditional");
    expect(j.permanent_residency).toBe("conditional");
    expect(j.sponsorship).toBe("not_available");
    expect(j.opt_cpt).toBe("not_specified");
    expect(j.letter_count).toBe(3);
    expect(j.letters_required).toBe(true);
    expect(j.reference_contact_count).toBeNull();
    expect(j.degree_required).toBe("phd");
    expect(j.salary_min).toBe(60000);
    expect(j.country).toBe("United States");
    expect(j.status).toBe("open");
    expect(j.requisition_id).toBe("REQ-4471");
    expect(out.draft.organization.domain).toBe("example.edu");
    expect(out.draft.organization.structuredLogo).toBe("https://www.example.edu/logo.png");
    expect((out.draft.details.materials as Record<string, unknown>).research_statement).toBe(true);
    expect((out.draft.details.preferred_qualifications as string[]).join(" ")).toMatch(/CFOUR/);
    expect((out.draft.details.required_qualifications as string[]).join(" ")).not.toMatch(/CFOUR/);
    expect(out.notes.join(" ")).toMatch(/Degraded mode/);
    // Every eligibility value has evidence that exists in the source text.
    const citEv = out.draft.evidence.find((e) => e.field_path === "eligibility.citizenship");
    expect(citEv?.excerpt).toMatch(/U\.S\. citizens or lawful permanent residents/);
    // Display status: date-only deadline, 12 days left in Chicago.
    const ds = computeDisplayStatus({ ...(j as Record<string, unknown>), publication_state: "published" } as never, new Date("2026-12-11T18:00:00Z"));
    expect(ds.daysLeft).toBe(12);
  });

  test("plain HTML page without structured data", async () => {
    const url = "https://careers.acme-robotics.com/jobs/manufacturing-engineer-ii-8812";
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { body: fx("plain.html") } })));
    expect(out.kind).toBe("draft");
    if (out.kind !== "draft") return;
    const j = out.draft.job;
    expect(out.draft.decision.publish).toBe(true);
    expect(j.title).toBe("Manufacturing Engineer II");
    expect(j.organization_name).toBe("Acme Robotics");
    expect(j.job_family).toBe("manufacturing_engineer");
    expect(j.deadline_type).toBe("rolling");
    expect(j.deadline_date).toBeNull();
    expect(j.posted_at).toBeNull(); // never invent a posting date
    expect(j.work_authorization).toBe("required");
    expect(j.sponsorship).toBe("not_available");
    expect(j.citizenship).toBe("not_specified");
    expect(j.reference_contact_count).toBe(3);
    expect(j.letter_count).toBeNull(); // three references ≠ three letters
    expect(j.letters_required).toBeNull();
    expect(j.degree_required).toBe("bachelors");
    expect(j.salary_max).toBe(105000);
    expect(j.work_mode).toBe("on_site");
    expect(j.status).toBe("open");
    expect(j.skills).toEqual(expect.arrayContaining(["SolidWorks", "FMEA"]));
    expect((out.draft.details.preferred_qualifications as string[])[0]).toMatch(/Six Sigma/);
  });

  test("ATS (Greenhouse) public API", async () => {
    const url = "https://boards.greenhouse.io/deltaai/jobs/5550001?gh_src=abc";
    const out = await gatherJob(url, deps(new FixtureFetcher({
      "https://boards-api.greenhouse.io/v1/boards/deltaai/jobs/5550001?pay_transparency=true": { body: fx("greenhouse.json"), type: "application/json" },
    })));
    expect(out.kind).toBe("draft");
    if (out.kind !== "draft") return;
    const j = out.draft.job;
    expect(j.title).toBe("Research Scientist, Computer Vision");
    expect(j.organization_name).toBe("Delta AI");
    expect(j.status).toBe("open");
    expect(j.opt_cpt).toBe("accepted");
    expect(j.sponsorship).toBe("available");
    expect(j.salary_min).toBe(150000);
    expect(j.requisition_id).toBe("RS-204");
    expect(j.city).toBe("Boston");
    expect(out.draft.decision.publish).toBe(true);
  });

  test.each([
    ["multi.html", "multi_job"],
    ["listing.html", "listing"],
    ["notjob.html", "not_a_job"],
  ])("%s is rejected as %s", async (file, code) => {
    const url = `https://foo.example.com/page/${file}`;
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { body: fx(file) } })));
    expect(out.kind).toBe("rejected");
    if (out.kind === "rejected") { expect(out.code).toBe(code); expect(out.retryable).toBe(false); }
  });

  test("blocked page (403) is retryable and never fabricates a job", async () => {
    const url = "https://secure.example.org/job/123456";
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { error: new FetchError("http_error", "HTTP 403", 403, url) } })));
    expect(out.kind).toBe("rejected");
    if (out.kind === "rejected") { expect(out.code).toBe("http_403"); expect(out.retryable).toBe(true); }
  });

  test("invalid / private URL rejected", async () => {
    const url = "http://169.254.169.254/latest/meta-data";
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { error: new FetchError("blocked_address", "not allowed", undefined, url) } })));
    expect(out.kind).toBe("rejected");
    if (out.kind === "rejected") expect(out.retryable).toBe(false);
  });

  test("closed wording marks the job closed", async () => {
    const url = "https://betalabs.example/careers/research-engineer-7781";
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { body: fx("closed.html") } })));
    expect(out.kind).toBe("draft");
    if (out.kind === "draft") expect(out.draft.job.status).toBe("closed");
  });

  test("prompt injection: hidden text removed and fabricated AI claims dropped", async () => {
    const url = "https://gamma.example.org/jobs/staff-scientist-5512";
    const malicious: StructuredExtractor = {
      name: "fake",
      async extract({ text }) {
        expect(text).not.toMatch(/ignore previous instructions/i); // hidden element stripped before the model sees it
        const data = {
          is_single_job_posting: true, title: "Staff Scientist", organization_name: "Gamma Institute", department: null, lab_or_group: null, hiring_manager_or_pi: null,
          requisition_id: "FAKE-999", job_family: "staff_scientist", discipline_tags: [], seniority: null, employment_type: null, work_mode: null,
          location: { city: "Atlantis", region: null, country: null, worksite: null, remote_geography: null }, language: "en",
          summary: "Runs mass spectrometry for proteomics.", summary_en: null, research_topic: null, responsibilities: [], expected_outcomes: [], research_methods: [],
          required_qualifications: [], preferred_qualifications: [], required_skills: ["Orbitrap", "Quantum Teleportation"], preferred_skills: [], instruments_software: [], certifications: [],
          field_of_study: null, experience: null, publications: null, degree_required: "phd",
          materials: { cv: null, cover_letter: null, research_statement: null, teaching_statement: null, writing_sample: null, transcripts: null, other: [] },
          application_method: null, public_contact: null,
          eligibility: { citizenship: "explicitly_not_required", permanent_residency: "not_specified", work_authorization: "not_specified", sponsorship: "available", opt_cpt: "not_specified", clearance: "not_specified", export_control: "not_specified", alternatives_text: null },
          references: { letters_required: null, letter_count: 3, contact_count: null, later_stage: null, optional: null },
          deadline: { date: "2027-01-31", time: null, timezone: null, type: "fixed" }, posted_date: null, review_begins_date: null, start_date: null, duration: null,
          salary: { min: null, max: null, currency: null, period: null, text: null }, benefits: null, funding_term: null,
          role_contribution: { text: null, stated_in_posting: false }, closed_wording_present: false,
          evidence: [
            { field_path: "eligibility.sponsorship", excerpt: "Visa sponsorship is available." },
            { field_path: "deadline.date", excerpt: "Deadline January 31, 2027" },
            { field_path: "references.letter_count", excerpt: "three letters of recommendation" },
          ],
          uncertainties: [],
        } as unknown as Extraction;
        return { data, model: "fake", usage: { input_tokens: 10, output_tokens: 10, cost_usd: 0 } };
      },
    };
    const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { body: fx("injection.html") } }), malicious));
    expect(out.kind).toBe("draft");
    if (out.kind !== "draft") return;
    const j = out.draft.job;
    expect(j.sponsorship).toBe("not_specified");
    expect(j.citizenship).toBe("not_specified");
    expect(j.deadline_date).toBeNull();
    expect(j.letter_count).toBeNull();
    expect(j.requisition_id).toBeNull();
    expect(j.city).toBeNull();
    expect(j.skills).not.toContain("Quantum Teleportation");
    expect(j.skills).toContain("Orbitrap");
    expect(out.notes.join(" ")).toMatch(/Dropped unverified AI/);
  });
});

describe("robots.txt", () => {
  test("disallow and allow precedence", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /private\nAllow: /private/jobs\n\nUser-agent: OtherBot\nDisallow: /", "JobFeedBot");
    expect(robotsAllows(rules, "/private/x")).toBe(false);
    expect(robotsAllows(rules, "/private/jobs/1")).toBe(true);
    expect(robotsAllows(rules, "/jobs/1")).toBe(true);
    const specific = parseRobots("User-agent: JobFeedBot\nDisallow: /\n", "JobFeedBot");
    expect(robotsAllows(specific, "/anything")).toBe(false);
  });
});

test("sections stop at the end of their list", async () => {
  const { extractSections } = await import("@/lib/pipeline/build");
  const s = extractSections("Preferred Qualifications\n• Experience with CFOUR.\nApplicants must be U.S. citizens.\nSubmit a CV.");
  expect(s.preferred).toEqual(["Experience with CFOUR."]);
});

describe("SafeFetcher refuses private targets before connecting", () => {
  test.each(["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://localhost/admin", "http://10.0.0.5/", "https://user:pw@example.com/", "ftp://example.com/x", "http://example.com:6379/"])("%s", async (u) => {
    const { SafeFetcher } = await import("@/lib/pipeline/fetcher");
    await expect(new SafeFetcher({ timeoutMs: 2000, maxBytes: 1000, userAgent: "test", respectRobots: false }).fetch(u)).rejects.toMatchObject({ code: expect.stringMatching(/blocked_address|invalid_url/) });
  });
});

test("'filled' placeholder page is reported clearly, without claiming the job is closed", async () => {
  const url = "https://www.jpl.jobs/job/R6402/Example-Postdoc";
  const out = await gatherJob(url, deps(new FixtureFetcher({ [url]: { body: fx("filled.html") } })));
  expect(out.kind).toBe("rejected");
  if (out.kind === "rejected") { expect(out.code).toBe("closed_or_js_page"); expect(out.message).toMatch(/has been filled/); expect(out.message).toMatch(/JavaScript/); }
});

test("jpl.jobs link is read from JPL's Workday board by requisition ID (placeholder page ignored)", async () => {
  const url = "https://www.jpl.jobs/job/R6402/Example-Postdoc";
  const fetcher = new FixtureFetcher({
    "https://citjpl.wd5.myworkdayjobs.com/wday/cxs/citjpl/jobs/jobs": { body: fx("workday-search.json"), type: "application/json" },
    "https://citjpl.wd5.myworkdayjobs.com/wday/cxs/citjpl/jobs/job/JPL-Campus/JPL-Postdoc--Example-mm-Wave-Sensing_R6402": { body: fx("workday-job.json"), type: "application/json" },
    [url]: { body: fx("filled.html") },
  });
  const out = await gatherJob(url, deps(fetcher));
  expect(out.kind).toBe("draft");
  if (out.kind !== "draft") return;
  const j = out.draft.job;
  expect(j.title).toBe("JPL Postdoc: Example mm-Wave Sensing");
  expect(j.organization_name).toBe("Jet Propulsion Laboratory");
  expect(j.requisition_id).toBe("R6402");
  expect(j.status).toBe("open");
  expect(j.citizenship).toBe("conditional");
  expect(String(j.application_url)).toMatch(/myworkdayjobs\.com/);
  expect(out.draft.decision.publish).toBe(true);
});
