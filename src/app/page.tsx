import Link from "next/link";
import type { Metadata } from "next";
import { JobCard } from "@/components/JobCard";
import { FilterPanel } from "@/components/FilterPanel";
import { SearchIcon } from "@/components/Icons";
import { filtersToQuery, listJobs, PAGE_SIZE, parseFilters } from "@/lib/repo/jobs";
import { supabaseConfigured } from "@/lib/supabase/public";
import { serverConfig } from "@/lib/config";

export const metadata: Metadata = { alternates: { canonical: "/" } };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function FeedPage({ searchParams }: { searchParams: SP }) {
  const f = parseFilters(await searchParams);
  const { displayTz } = serverConfig();
  const active = ["category", "location", "mode", "deadline", "status", "degree", "citizenship", "sponsorship", "optcpt", "letters", "salary"].filter((k) => f[k as keyof typeof f]).length;

  let result: Awaited<ReturnType<typeof listJobs>> | null = null;
  let error: string | null = null;
  if (!supabaseConfigured()) error = "The site is not connected to its database yet (Supabase environment variables are missing).";
  else {
    try { result = await listJobs(f); } catch (e) { error = "Jobs could not be loaded right now. Please try again in a moment."; console.error(e); }
  }
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  const sorts: [string, string][] = [["added", "Newly added"], ["posted", "Newest posted"], ["closing", "Closing soon"], ["updated", "Recently updated"]];

  return (
    <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-8">
      <aside className="hidden lg:block" aria-label="Filter jobs">
        <div className="sticky top-4"><FilterPanel variant="sidebar" filters={{ ...f }} activeCount={active} /></div>
      </aside>

      <section aria-labelledby="feed-title" className="min-w-0">
        <h1 id="feed-title" className="sr-only">Job opportunities</h1>
        <form action="/" method="get" role="search" className="flex gap-2">
          <label htmlFor="q" className="sr-only">Search jobs</label>
          <div className="relative flex-1">
            <SearchIcon className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
            <input id="q" name="q" type="search" defaultValue={f.q} placeholder="Search title, employer, skill, job ID or place" className="field pl-10" />
          </div>
          {Object.entries(f).filter(([k, v]) => v && k !== "q" && k !== "page").map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
          <button className="btn-primary">Search</button>
        </form>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="lg:hidden"><FilterPanel variant="drawer" filters={{ ...f }} activeCount={active} /></div>
          <p className="text-sm text-ink-muted" role="status">
            {result ? `${result.total} ${result.total === 1 ? "opportunity" : "opportunities"}${f.status === "archive" ? " in the archive" : ""}` : ""}
          </p>
          <nav aria-label="Sort" className="flex flex-wrap gap-1 text-sm">
            {sorts.map(([key, label]) => (
              <Link key={key} href={`/${filtersToQuery(f, { sort: key, page: 1 })}`} aria-current={f.sort === key ? "true" : undefined}
                className={`px-3 py-2 rounded-md ${f.sort === key ? "bg-accent-soft text-accent-ink font-semibold" : "text-ink-muted hover:bg-white"}`}>{label}</Link>
            ))}
          </nav>
        </div>

        {f.status === "archive" && (
          <p className="mt-3 rounded-md border border-[#F2D29B] bg-[#FFF4E0] p-3 text-sm text-[#7A4B00]">Archive: these postings are closed or past their stated deadline. They are kept for reference only.</p>
        )}

        <div className="mt-4 space-y-4">
          {error && <div role="alert" className="surface p-6 text-sm">{error}</div>}
          {result && result.rows.length === 0 && (
            <div className="surface p-8 text-center">
              <p className="font-semibold">No opportunities match these filters.</p>
              <p className="meta mt-1">Try removing a filter or searching for a broader term.</p>
              {(active > 0 || f.q) && <Link href="/" className="btn-secondary mt-4">Clear all filters</Link>}
            </div>
          )}
          {result?.rows.map((job) => <JobCard key={job.id} job={job} displayTz={displayTz} />)}
        </div>

        {result && pages > 1 && (
          <nav aria-label="Pagination" className="mt-6 flex items-center justify-between">
            {f.page > 1 ? <Link className="btn-secondary" href={`/${filtersToQuery(f, { page: f.page - 1 })}`}>← Newer</Link> : <span />}
            <span className="text-sm text-ink-muted">Page {f.page} of {pages}</span>
            {f.page < pages ? <Link className="btn-secondary" href={`/${filtersToQuery(f, { page: f.page + 1 })}`}>Older →</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
