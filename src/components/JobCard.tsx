import Link from "next/link";
import type { JobRow } from "@/lib/types";
import { JOB_FAMILY_LABEL } from "@/lib/types";
import { computeDisplayStatus, dateInTz, formatDate } from "@/lib/core/dates";
import { citizenshipShort, EMPLOYMENT_LABEL, lettersShort, MODE_LABEL } from "@/lib/labels";
import { applyHref } from "@/lib/core/url";
import { OrgLogo } from "./OrgLogo";
import { StatusBadge } from "./StatusBadge";
import { BookmarkButton } from "./BookmarkButton";

export function JobCard({ job, displayTz }: { job: JobRow; displayTz: string }) {
  const status = computeDisplayStatus(job, new Date(), displayTz);
  const org = job.organizations;
  const meta = [JOB_FAMILY_LABEL[job.job_family], job.employment_type ? EMPLOYMENT_LABEL[job.employment_type] : null, job.work_mode ? MODE_LABEL[job.work_mode] : null].filter(Boolean);
  const showStatus = status.key !== "open" || !!job.deadline_date;
  const titleId = `job-${job.id}`;
  const apply = applyHref(job);
  const ext = { target: "_blank", rel: "noopener noreferrer nofollow" } as const;
  return (
    <article aria-labelledby={titleId} className="surface p-4 sm:p-5">
      <div className="flex gap-3 sm:gap-4">
        <OrgLogo name={job.organization_name} url={org?.logo_url} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2 id={titleId} className="text-base sm:text-lg font-semibold leading-snug text-ink break-words">
              {apply ? <a href={apply} {...ext} className="hover:underline underline-offset-2">{job.title}</a> : <Link href={`/jobs/${job.slug}`} className="hover:underline underline-offset-2">{job.title}</Link>}
            </h2>
            <div className="-mt-2 -mr-2">
              <BookmarkButton job={{ slug: job.slug, title: job.title, organization: job.organization_name, location: job.location_text, deadline: job.deadline_date }} />
            </div>
          </div>
          <p className="meta break-words">{[job.organization_name, job.location_text].filter(Boolean).join(" · ")}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted">
            <span>{meta.join(" · ")}</span>
            {showStatus && <StatusBadge status={status} />}
          </p>
        </div>
      </div>

      {job.summary && <p className="mt-3 text-[15px] leading-relaxed text-ink line-clamp-3">{job.summary}</p>}

      {job.skills.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Skills">
          {job.skills.slice(0, 4).map((s) => <li key={s} className="tag">{s}</li>)}
        </ul>
      )}

      <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div className="flex gap-1.5"><dt className="text-ink-muted">Posted:</dt><dd>{job.posted_at ? formatDate(job.posted_at) : "Not stated"}</dd></div>
        <div className="flex gap-1.5"><dt className="text-ink-muted">Deadline:</dt><dd className={status.daysLeft !== null && status.daysLeft <= 7 && status.daysLeft >= 0 ? "font-semibold" : ""}>{status.deadlineText}</dd></div>
        <div className="flex gap-1.5"><dt className="text-ink-muted">Citizenship:</dt><dd>{citizenshipShort(job)}</dd></div>
        <div className="flex gap-1.5"><dt className="text-ink-muted">Recommendation letters:</dt><dd>{lettersShort(job)}</dd></div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {apply
            ? <a href={apply} {...ext} className="btn-primary">Apply<span className="sr-only"> on the official website: {job.title}</span> ↗</a>
            : null}
          <Link href={`/jobs/${job.slug}`} className={apply ? "btn-secondary" : "btn-primary"}>Details<span className="sr-only">: {job.title}</span></Link>
        </div>
        <span className="text-xs text-ink-faint">{job.checked_at ? `Source checked: ${formatDate(dateInTz(new Date(job.checked_at), displayTz))}` : `Added: ${formatDate(dateInTz(new Date(job.added_at), displayTz))}`}</span>
      </div>
    </article>
  );
}
