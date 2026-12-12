import Link from "next/link";
import type { Metadata } from "next";
import { requireOwnerPage } from "@/lib/auth";
import { serverConfig } from "@/lib/config";
import { computeDisplayStatus } from "@/lib/core/dates";
import { ImportConsole } from "./ImportConsole";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATE_STYLE: Record<string, string> = {
  published: "text-[#1D5B34]", needs_attention: "text-[#8A1C1C] font-semibold", hidden: "text-ink-muted", archived: "text-ink-muted", draft: "text-ink-muted",
};

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  const { supabase, user } = await requireOwnerPage();
  const cfg = serverConfig();
  const { state } = await searchParams;
  const degraded: string[] = [];
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) degraded.push("SUPABASE_SERVICE_ROLE_KEY is not set on the web server, so imports run only in the separate worker.");
  if (cfg.llm.provider === "none") degraded.push("No AI provider (ANTHROPIC_API_KEY) — structured data and rule-based extraction only.");
  if (cfg.search.provider === "none") degraded.push("No search provider (BRAVE_SEARCH_API_KEY) — missing facts are not researched.");

  let q = supabase.from("jobs").select("id, slug, title, organization_name, publication_state, status, deadline_date, deadline_type, deadline_at, deadline_precision, deadline_timezone, deadline_tz_assumed, added_at, locked_fields").order("added_at", { ascending: false }).limit(100);
  if (state) q = q.eq("publication_state", state);
  const [{ data: jobs }, { count: attention }] = await Promise.all([
    q,
    supabase.from("jobs").select("id", { count: "exact", head: true }).eq("publication_state", "needs_attention"),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Admin</h1>
        <form action="/auth/signout" method="post" className="flex items-center gap-2 text-sm text-ink-muted">
          <span>{user.email}</span><button className="btn-ghost">Sign out</button>
        </form>
      </div>

      <ImportConsole degraded={degraded} />

      <section aria-labelledby="jobs-title" className="surface p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="jobs-title" className="font-semibold">Jobs</h2>
          <nav aria-label="Filter by state" className="flex flex-wrap gap-1 text-sm">
            {[["", "All"], ["published", "Published"], ["needs_attention", `Needs attention${attention ? ` (${attention})` : ""}`], ["hidden", "Hidden"], ["archived", "Archived"]].map(([k, l]) => (
              <Link key={k} href={k ? `/admin?state=${k}` : "/admin"} aria-current={(state ?? "") === k ? "true" : undefined} className={`px-3 py-2 rounded-md ${(state ?? "") === k ? "bg-accent-soft text-accent-ink font-semibold" : "hover:bg-canvas"}`}>{l}</Link>
            ))}
          </nav>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-ink-muted border-b border-line"><th className="py-2 pr-3 font-medium">Job</th><th className="py-2 pr-3 font-medium">State</th><th className="py-2 pr-3 font-medium">Status</th><th className="py-2 font-medium">Deadline</th></tr></thead>
            <tbody>
              {(jobs ?? []).map((j) => {
                const ds = computeDisplayStatus(j, new Date(), cfg.displayTz);
                return (
                  <tr key={j.id} className="border-b border-line last:border-0 align-top">
                    <td className="py-2 pr-3"><Link href={`/admin/jobs/${j.id}`} className="font-medium text-accent hover:underline">{j.title}</Link><div className="text-xs text-ink-muted">{j.organization_name}{j.locked_fields?.length ? ` · ${j.locked_fields.length} locked` : ""}</div></td>
                    <td className={`py-2 pr-3 ${STATE_STYLE[j.publication_state] ?? ""}`}>{j.publication_state.replace("_", " ")}</td>
                    <td className="py-2 pr-3">{ds.label}</td>
                    <td className="py-2 whitespace-nowrap">{ds.deadlineText}</td>
                  </tr>
                );
              })}
              {(!jobs || jobs.length === 0) && <tr><td colSpan={4} className="py-4 text-ink-muted">No jobs{state ? " in this state" : " yet — paste a URL above"}.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
