import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getJobBySlug } from "@/lib/repo/jobs";
import { JOB_FAMILY_LABEL } from "@/lib/types";
import { computeDisplayStatus, dateInTz, formatDate, formatInstant } from "@/lib/core/dates";
import { DEGREE_LABEL, EMPLOYMENT_LABEL, MODE_LABEL, OPT_LABEL, REQ_LABEL, salaryText, SPONSOR_LABEL } from "@/lib/labels";
import { safeHref, hostOf } from "@/lib/core/url";
import { serverConfig } from "@/lib/config";
import { OrgLogo } from "@/components/OrgLogo";
import { StatusBadge } from "@/components/StatusBadge";
import { BookmarkButton } from "@/components/BookmarkButton";
import { ShareButton } from "@/components/ShareButton";
import { ExternalIcon } from "@/components/Icons";

export const revalidate = 600;

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const d = await getJobBySlug(slug).catch(() => null);
  if (!d) return { title: "Job not found", robots: { index: false } };
  const title = `${d.job.title} — ${d.job.organization_name}`;
  const description = d.job.summary ?? `${d.job.title} at ${d.job.organization_name}${d.job.location_text ? `, ${d.job.location_text}` : ""}.`;
  return {
    title,
    description,
    alternates: { canonical: `/jobs/${slug}` },
    openGraph: { title, description: `${description} (Curated link — apply on the employer's website.)`, type: "article" },
    robots: d.job.status === "closed" ? { index: false } : undefined,
  };
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="surface p-5">
      <h2 id={id} className="text-base font-semibold mb-3">{title}</h2>
      {children}
    </section>
  );
}

function List({ items, empty = "Not specified in the posting." }: { items: unknown; empty?: string }) {
  const arr = Array.isArray(items) ? (items as string[]).filter(Boolean) : [];
  if (!arr.length) return <p className="meta">{empty}</p>;
  return <ul className="prose-list text-[15px] leading-relaxed">{arr.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-2 border-b border-line last:border-0 sm:grid sm:grid-cols-[200px_1fr] sm:gap-4">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="text-[15px]">{children}</dd>
    </div>
  );
}

const EVIDENCE_LABEL: Record<string, string> = {
  verified_official: "Found in official source", secondary_only: "Secondary source only", inferred: "Interpretation / AI-assisted",
  derived: "Derived", conflicting: "Conflicting statement", owner_override: "Curator correction", not_specified: "Not specified",
};

export default async function JobPage({ params }: { params: Params }) {
  const { slug } = await params;
  const d = await getJobBySlug(slug);
  if (!d) notFound();
  const { job, organization: org, details, evidence, sources, related } = d;
  const { displayTz } = serverConfig();
  const status = computeDisplayStatus(job, new Date(), displayTz);
  const apply = safeHref(job.application_url) ?? safeHref(job.canonical_url);
  const salary = salaryText(job);
  const materials = (details?.materials ?? {}) as Record<string, unknown>;
  const materialList = [
    ["cv", "CV / résumé"], ["cover_letter", "Cover letter"], ["research_statement", "Research statement"], ["teaching_statement", "Teaching statement"],
    ["writing_sample", "Writing sample"], ["transcripts", "Transcripts"],
  ].filter(([k]) => materials[k] === true).map(([, l]) => l).concat(Array.isArray(materials.other) ? (materials.other as string[]) : []);
  const conflicts = evidence.filter((e) => e.status === "conflicting");
  const notOpen = ["closed", "past_deadline", "archived"].includes(status.key);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const eligRows: [string, string, Record<string, string>][] = [
    ["Citizenship", job.citizenship, REQ_LABEL], ["Permanent residency", job.permanent_residency, REQ_LABEL],
    ["Work authorization", job.work_authorization, REQ_LABEL], ["Visa sponsorship", job.sponsorship, SPONSOR_LABEL],
    ["F-1 OPT / CPT", job.opt_cpt, OPT_LABEL], ["Security clearance", job.clearance, REQ_LABEL], ["Export control", job.export_control, REQ_LABEL],
  ];

  const ActionButtons = ({ compact = false }: { compact?: boolean }) => (
    <div className={`flex ${compact ? "gap-2" : "flex-col gap-2"}`}>
      {apply ? (
        <a href={apply} target="_blank" rel="noopener noreferrer nofollow" className={`btn-primary ${compact ? "flex-1" : "w-full"}`}>
          Apply on official website <ExternalIcon />
        </a>
      ) : <p className="meta">No official application link found.</p>}
      <BookmarkButton withLabel job={{ slug: job.slug, title: job.title, organization: job.organization_name, location: job.location_text, deadline: job.deadline_date }} />
    </div>
  );

  return (
    <div className="pb-24 lg:pb-0">
      <nav aria-label="Breadcrumb" className="text-sm mb-4"><Link href="/" className="text-accent hover:underline">← All opportunities</Link></nav>

      {notOpen && (
        <div role="note" className="mb-4 rounded-md border border-[#F2BFBF] bg-[#FDECEC] p-3 text-sm text-[#8A1C1C]">
          {status.key === "closed" ? "The employer's site indicates this posting is closed." : status.key === "past_deadline" ? "The stated deadline has passed. Actual closure has not been verified — check the employer's site." : "This posting is archived."}
        </div>
      )}

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-6">
        <div className="space-y-4 min-w-0">
          <header className="surface p-5">
            <div className="flex gap-4">
              <OrgLogo name={job.organization_name} url={org?.logo_url} size={48} />
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-semibold leading-tight break-words">{job.title}</h1>
                <p className="mt-1 text-ink-muted break-words">
                  {org ? <Link href={`/organizations/${org.slug}`} className="hover:underline">{job.organization_name}</Link> : job.organization_name}
                  {job.department ? ` · ${job.department}` : ""}{job.location_text ? ` · ${job.location_text}` : ""}
                </p>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                  <StatusBadge status={status} />
                  <span>{[JOB_FAMILY_LABEL[job.job_family], job.employment_type ? EMPLOYMENT_LABEL[job.employment_type] : null, job.work_mode ? MODE_LABEL[job.work_mode] : null].filter(Boolean).join(" · ")}</span>
                </p>
              </div>
            </div>
            <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div><dt className="text-ink-muted">Posted</dt><dd className="font-medium">{job.posted_at ? formatDate(job.posted_at, { withYear: true }) : "Not stated"}</dd></div>
              <div><dt className="text-ink-muted">Deadline</dt><dd className="font-medium">{job.deadline_precision === "datetime" && job.deadline_at ? formatInstant(job.deadline_at, job.deadline_timezone && !/^[+-]/.test(job.deadline_timezone) ? job.deadline_timezone : displayTz) : status.deadlineText}</dd></div>
              <div><dt className="text-ink-muted">Review begins</dt><dd className="font-medium">{job.review_begins_at ? formatDate(job.review_begins_at, { withYear: true }) : "Not stated"}</dd></div>
              <div><dt className="text-ink-muted">Job ID</dt><dd className="font-medium break-all">{job.requisition_id ?? "Not stated"}</dd></div>
            </dl>
            {status.timezoneNote && <p className="mt-2 text-xs text-ink-faint">{status.timezoneNote}; the employer did not state a timezone.</p>}
            <div className="mt-4 flex flex-wrap gap-2 lg:hidden"><ShareButton path={`/jobs/${job.slug}`} title={job.title} /></div>
          </header>

          {conflicts.length > 0 && (
            <div role="note" className="rounded-md border border-[#F2D29B] bg-[#FFF4E0] p-3 text-sm text-[#7A4B00]">
              The official source contains conflicting statements ({[...new Set(conflicts.map((c) => c.field_path))].join(", ")}). See source evidence below and confirm with the employer.
            </div>
          )}

          <Section id="overview" title="Overview">
            {job.summary ? <p className="text-[15px] leading-relaxed">{job.summary}</p> : <p className="meta">No summary available.</p>}
            {job.summary_en && <p className="mt-3 text-[15px] leading-relaxed"><span className="tag mr-2">English translation</span>{job.summary_en}</p>}
            {job.research_topic && <p className="mt-3 text-sm"><span className="text-ink-muted">Project / research topic: </span>{job.research_topic}</p>}
            {(job.start_date || job.duration) ? <p className="mt-2 text-sm text-ink-muted">{[job.start_date ? `Start: ${job.start_date}` : null, job.duration ? `Duration: ${job.duration}` : null].filter(Boolean).join(" · ")}</p> : null}
          </Section>

          <Section id="responsibilities" title="Responsibilities">
            <List items={details?.responsibilities} />
            {Array.isArray(details?.research_methods) && (details!.research_methods as string[]).length > 0 && (
              <div className="mt-3"><h3 className="text-sm font-semibold mb-1">Research methods</h3><List items={details!.research_methods} /></div>
            )}
          </Section>

          <Section id="requirements" title="Requirements">
            <dl>
              <Fact label="Degree required">{job.degree_required ? DEGREE_LABEL[job.degree_required] : "Not specified"}</Fact>
              {details?.field_of_study ? <Fact label="Field of study">{String(details.field_of_study)}</Fact> : null}
              {details?.experience ? <Fact label="Experience">{String(details.experience)}</Fact> : null}
            </dl>
            <h3 className="text-sm font-semibold mt-4 mb-1">Required qualifications</h3>
            <List items={details?.required_qualifications} />
            <h3 className="text-sm font-semibold mt-4 mb-1">Preferred qualifications</h3>
            <List items={details?.preferred_qualifications} empty="None listed separately." />
            {job.skills.length > 0 && (
              <>
                <h3 className="text-sm font-semibold mt-4 mb-2">Skills mentioned</h3>
                <ul className="flex flex-wrap gap-1.5">{job.skills.map((s) => <li key={s} className="tag">{s}</li>)}</ul>
              </>
            )}
          </Section>

          <Section id="application" title="Application materials">
            <dl>
              <Fact label="Documents">{materialList.length ? materialList.join(", ") : "Not specified"}</Fact>
              <Fact label="Recommendation letters">
                {job.letter_count ? `${job.letter_count} letter${job.letter_count === 1 ? "" : "s"}` : job.letters_required === true ? "Required (number not stated)" : job.letters_required === false ? "Not required (stated)" : "Not specified"}
                {details?.reference_later_stage ? " · requested at a later stage" : ""}
              </Fact>
              <Fact label="Referee contacts">{job.reference_contact_count ? `${job.reference_contact_count} (names/contact details — not letters)` : "Not specified"}</Fact>
              {details?.references_text ? <Fact label="Exact wording"><q className="text-sm">{String(details.references_text)}</q></Fact> : null}
              {details?.application_method ? <Fact label="How to apply">{String(details.application_method)}</Fact> : null}
              {details?.public_contact ? <Fact label="Listed contact">{String(details.public_contact)}</Fact> : null}
            </dl>
          </Section>

          <Section id="eligibility" title="Eligibility as stated">
            <dl>{eligRows.map(([label, value, map]) => <Fact key={label} label={label}>{map[value] ?? "Not specified"}</Fact>)}</dl>
            {details?.eligibility_text ? (
              <p className="mt-3 text-sm"><span className="text-ink-muted">Supporting text: </span><q>{String(details.eligibility_text)}</q></p>
            ) : null}
            <p className="mt-3 text-xs text-ink-muted leading-relaxed">
              This reflects only what the posting says; “Not specified” means the posting is silent, not that there is no requirement.
              It is not legal advice and does not determine whether any person is eligible. Confirm with the employer{apply ? <> via the <a href={apply} target="_blank" rel="noopener noreferrer nofollow" className="underline">official posting</a></> : ""}.
            </p>
          </Section>

          {(salary || details?.benefits || details?.funding_term) ? (
            <Section id="compensation" title="Compensation">
              <dl>
                <Fact label="Salary">{salary ?? "Not published"}</Fact>
                {job.salary_text ? <Fact label="Original wording"><q className="text-sm">{job.salary_text}</q></Fact> : null}
                {details?.benefits ? <Fact label="Benefits">{String(details.benefits)}</Fact> : null}
                {details?.funding_term ? <Fact label="Funding / term">{String(details.funding_term)}</Fact> : null}
              </dl>
            </Section>
          ) : null}

          <Section id="employer" title="About the employer">
            <div className="flex gap-3 items-start">
              <OrgLogo name={job.organization_name} url={org?.logo_url} size={40} />
              <div className="min-w-0 text-[15px]">
                <p className="font-semibold">{job.organization_name}</p>
                {org?.sector && <p className="meta">{org.sector}</p>}
                {org?.overview ? <p className="mt-2 leading-relaxed">{org.overview}{org.overview_source_url && <span className="text-xs text-ink-faint"> — from <a className="underline" href={safeHref(org.overview_source_url) ?? "#"} target="_blank" rel="noopener noreferrer">{hostOf(org.overview_source_url)}</a></span>}</p> : <p className="meta mt-1">No official description collected yet.</p>}
                {(job.department || job.lab) && <p className="mt-2 text-sm"><span className="text-ink-muted">Department / lab: </span>{[job.department, job.lab].filter(Boolean).join(" · ")}</p>}
                {org?.website_url && safeHref(org.website_url) && <p className="mt-2 text-sm"><a className="text-accent underline" href={safeHref(org.website_url)!} target="_blank" rel="noopener noreferrer">Official website ({hostOf(org.website_url)})</a></p>}
              </div>
            </div>
            {details?.role_contribution ? (
              <div className="mt-4 rounded-md bg-canvas p-3 text-sm">
                <p className="font-semibold mb-1">How this role contributes {details.role_contribution_inferred ? <span className="tag ml-1">Interpretation — not stated by employer</span> : null}</p>
                <p>{String(details.role_contribution)}</p>
              </div>
            ) : null}
            {related.length > 0 && (
              <div className="mt-4">
                <h3 className="text-sm font-semibold mb-1">Other opportunities from this employer</h3>
                <ul className="text-sm space-y-1">{related.map((r) => <li key={r.slug}><Link className="text-accent hover:underline" href={`/jobs/${r.slug}`}>{r.title}</Link>{r.location_text ? <span className="text-ink-muted"> · {r.location_text}</span> : null}</li>)}</ul>
              </div>
            )}
          </Section>

          <Section id="evidence" title="Source evidence">
            <p className="text-sm text-ink-muted mb-3">
              Status: {job.status_reason ?? "—"} {job.checked_at ? `Last checked ${formatInstant(job.checked_at, displayTz)}.` : ""}
            </p>
            <h3 className="text-sm font-semibold mb-1">Sources</h3>
            <ul className="text-sm space-y-1 mb-4">
              {sources.filter((s) => s.source_type !== "search_snippet").map((s) => (
                <li key={s.id} className="break-all">
                  <a href={safeHref(s.url) ?? "#"} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline">{hostOf(s.url)}</a>
                  <span className="text-ink-muted"> · {s.source_type.replace(/_/g, " ")} · retrieved {formatDate(dateInTz(new Date(s.retrieved_at), displayTz), { withYear: true })}</span>
                </li>
              ))}
            </ul>
            <details>
              <summary className="cursor-pointer text-sm font-semibold text-accent min-h-[44px] flex items-center">Show field-by-field evidence ({evidence.length})</summary>
              <ul className="mt-2 space-y-2 text-sm">
                {evidence.map((e, i) => (
                  <li key={i} className="border-l-2 border-line pl-3">
                    <span className="font-medium">{e.field_path.replace(/_/g, " ")}</span>
                    <span className={`ml-2 text-xs ${e.status === "conflicting" ? "text-[#8A1C1C] font-semibold" : "text-ink-muted"}`}>{EVIDENCE_LABEL[e.status] ?? e.status}{e.derivation ? ` — ${e.derivation}` : ""}</span>
                    {e.excerpt && <blockquote className="mt-1 text-ink-muted">“{e.excerpt}”</blockquote>}
                    {e.source_id && sourceById.get(e.source_id) && <span className="block text-xs text-ink-faint">{hostOf(sourceById.get(e.source_id)!.url)}</span>}
                  </li>
                ))}
              </ul>
            </details>
          </Section>
        </div>

        <aside className="hidden lg:block" aria-label="Apply">
          <div className="sticky top-4 surface p-4 space-y-3">
            <StatusBadge status={status} />
            <p className="text-sm"><span className="text-ink-muted">Deadline: </span>{status.deadlineText}</p>
            <ActionButtons />
            <ShareButton path={`/jobs/${job.slug}`} title={job.title} />
            <p className="text-xs text-ink-faint leading-relaxed">You will leave {process.env.NEXT_PUBLIC_SITE_NAME ?? "JobFeed"} and apply directly with the employer. Verify all details there.</p>
          </div>
        </aside>
      </div>

      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-line bg-white/95 backdrop-blur px-4 py-3">
        <ActionButtons compact />
      </div>
    </div>
  );
}
