import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireOwnerPage } from "@/lib/auth";
import { safeHref, hostOf } from "@/lib/core/url";
import { JobEditor } from "./JobEditor";
import { PublishAnyway } from "./PublishAnyway";

export const metadata: Metadata = { title: "Edit job", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminJobPage({ params }: { params: Promise<{ id: string }> }) {
  const { supabase } = await requireOwnerPage();
  const { id } = await params;
  const { data: job } = await supabase.from("jobs").select("*").eq("id", id).maybeSingle();
  if (!job) notFound();
  const [{ data: evidence }, { data: sources }, { data: checks }, { data: revisions }, { data: tasks }] = await Promise.all([
    supabase.from("field_evidence").select("*").eq("job_id", id).order("field_path"),
    supabase.from("sources").select("id, url, source_type, trust_rank, title, retrieved_at, http_status").eq("job_id", id).order("retrieved_at", { ascending: false }),
    supabase.from("source_checks").select("*").eq("job_id", id).order("checked_at", { ascending: false }).limit(20),
    supabase.from("job_revisions").select("*").eq("job_id", id).order("created_at", { ascending: false }).limit(30),
    supabase.from("import_tasks").select("id, kind, state, stage, failure_message, notes, metrics, created_at").eq("job_id", id).order("created_at", { ascending: false }).limit(10),
  ]);
  const srcById = new Map((sources ?? []).map((s) => [s.id, s]));

  return (
    <div className="space-y-4">
      <nav className="text-sm"><Link href="/admin" className="text-accent hover:underline">← Admin</Link></nav>
      <header className="surface p-4 sm:p-5">
        <h1 className="text-xl font-semibold">{job.title}</h1>
        <p className="meta">{job.organization_name} · <strong>{job.publication_state.replace("_", " ")}</strong> · status {job.status} · revision {job.revision}</p>
        <p className="text-sm mt-1 break-all">Original: <a className="text-accent underline" href={safeHref(job.original_url) ?? "#"} target="_blank" rel="noopener noreferrer">{job.original_url}</a></p>
        {job.publication_state === "published" && <p className="text-sm mt-1"><Link className="text-accent underline" href={`/jobs/${job.slug}`}>View public page</Link></p>}
        {job.status_reason && <p className="text-sm text-ink-muted mt-1">{job.status_reason}</p>}
      </header>

      {job.publication_state === "needs_attention" && (
        <PublishAnyway jobId={job.id} reasons={tasks?.[0]?.failure_message ?? "Automatic checks held this job back."} employer={job.organization_name ?? ""} />
      )}

      <JobEditor job={job} />

      <section className="surface p-4 sm:p-5">
        <h2 className="font-semibold mb-2">Evidence ({evidence?.length ?? 0})</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-ink-muted border-b border-line"><th className="py-2 pr-3">Field</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">Excerpt / value</th><th className="py-2">Source</th></tr></thead>
            <tbody>
              {(evidence ?? []).map((e) => (
                <tr key={e.id} className="border-b border-line align-top">
                  <td className="py-2 pr-3 font-medium whitespace-nowrap">{e.field_path}</td>
                  <td className={`py-2 pr-3 whitespace-nowrap ${e.status === "conflicting" ? "text-[#8A1C1C] font-semibold" : ""}`}>{e.status}</td>
                  <td className="py-2 pr-3">{e.excerpt ? `“${e.excerpt}”` : e.structured_value !== null ? <code className="text-xs break-all">{JSON.stringify(e.structured_value).slice(0, 300)}</code> : "—"}{e.derivation && <div className="text-xs text-ink-faint">{e.derivation}</div>}</td>
                  <td className="py-2 text-xs break-all">{e.source_id && srcById.get(e.source_id) ? hostOf(srcById.get(e.source_id)!.url) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid md:grid-cols-2 gap-4">
        <section className="surface p-4 sm:p-5">
          <h2 className="font-semibold mb-2">Sources</h2>
          <ul className="text-sm space-y-1">{(sources ?? []).map((s) => <li key={s.id} className="break-all"><a className="text-accent underline" href={safeHref(s.url) ?? "#"} target="_blank" rel="noopener noreferrer">{hostOf(s.url)}</a> <span className="text-ink-muted">· {s.source_type} · trust {s.trust_rank} · {new Date(s.retrieved_at).toLocaleString()}{s.http_status ? ` · HTTP ${s.http_status}` : ""}</span></li>)}</ul>
          <h2 className="font-semibold mt-4 mb-2">Availability checks</h2>
          <ul className="text-sm space-y-1">{(checks ?? []).map((c) => <li key={c.id}>{new Date(c.checked_at).toLocaleString()} — <strong>{c.outcome}</strong>{c.http_status ? ` (HTTP ${c.http_status})` : ""}{c.evidence ? `: ${c.evidence}` : ""}</li>)}{!checks?.length && <li className="text-ink-muted">No rechecks yet. Next check: {job.next_check_at ? new Date(job.next_check_at).toLocaleString() : "—"}</li>}</ul>
        </section>
        <section className="surface p-4 sm:p-5">
          <h2 className="font-semibold mb-2">History</h2>
          <ul className="text-sm space-y-1">{(revisions ?? []).map((r) => <li key={r.id}>{new Date(r.created_at).toLocaleString()} — {r.actor}: {r.event}</li>)}</ul>
          <h2 className="font-semibold mt-4 mb-2">Extraction runs</h2>
          <ul className="text-sm space-y-2">{(tasks ?? []).map((t) => (
            <li key={t.id}>{new Date(t.created_at).toLocaleString()} — {t.kind} · {t.state}{t.metrics?.duration_ms ? ` · ${(t.metrics.duration_ms / 1000).toFixed(1)}s` : ""}{t.metrics?.cost_usd ? ` · $${Number(t.metrics.cost_usd).toFixed(4)}` : ""}
              {t.notes?.length ? <details className="text-xs text-ink-muted"><summary className="cursor-pointer">notes</summary><ul className="list-disc pl-5">{t.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul></details> : null}
            </li>
          ))}</ul>
        </section>
      </div>
    </div>
  );
}
