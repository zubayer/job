"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

interface Task {
  id: string; kind: string; url: string; state: string; stage: string; attempts: number; max_attempts: number;
  failure_code: string | null; failure_message: string | null; notes: string[] | null; job_id: string | null;
  created_at: string; updated_at: string; run_after: string;
  jobs: { slug: string; title: string; publication_state: string } | null;
}

const STAGES = ["queued", "fetching", "extracting", "verifying", "enriching", "published"] as const;
const STAGE_LABEL: Record<string, string> = { queued: "Queued", fetching: "Fetching", extracting: "Extracting", verifying: "Verifying", enriching: "Enriching", published: "Published", needs_attention: "Needs attention", failed: "Failed", done: "Done" };

function Stages({ t }: { t: Task }) {
  const terminal = t.state === "needs_attention" || t.state === "dead" || t.state === "failed";
  const idx = STAGES.indexOf(t.stage as (typeof STAGES)[number]);
  return (
    <ol className="flex flex-wrap items-center gap-1 text-xs" aria-label="Import progress">
      {STAGES.map((s, i) => {
        const done = t.state === "succeeded" || (idx > i && !terminal) || (terminal && i < Math.max(idx, 1));
        const current = !terminal && t.state !== "succeeded" && s === t.stage;
        return (
          <li key={s} className={`px-2 py-1 rounded border ${done ? "bg-accent-soft border-accent/30 text-accent-ink" : current ? "border-accent text-accent font-semibold" : "border-line text-ink-faint"}`} aria-current={current ? "step" : undefined}>
            {done ? "✓ " : ""}{STAGE_LABEL[s]}
          </li>
        );
      })}
      {terminal && <li className="px-2 py-1 rounded border border-[#F2BFBF] bg-[#FDECEC] text-[#8A1C1C] font-semibold">{t.state === "dead" ? "Failed after retries" : "Needs attention"}</li>}
    </ol>
  );
}

export function ImportConsole({ degraded }: { degraded: string[] }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string; href?: string } | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastNudge = useRef(0);

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/imports", { cache: "no-store" });
    if (r.ok) setTasks((await r.json()).tasks);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Poll persisted status while anything is active; nudge processing if nothing picks a task up.
  useEffect(() => {
    const active = tasks.some((t) => t.state === "queued" || t.state === "running");
    if (!active) return;
    const timer = setInterval(async () => {
      await load();
      const stuck = tasks.find((t) => t.state === "queued" && Date.now() - new Date(t.run_after).getTime() > 12_000);
      if (stuck && Date.now() - lastNudge.current > 20_000) {
        lastNudge.current = Date.now();
        fetch("/api/admin/process", { method: "POST" }).then(load).catch(() => undefined);
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [tasks, load]);

  // "/" focuses the URL box (when not typing elsewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") { e.preventDefault(); inputRef.current?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/admin/imports", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
      const j = await r.json();
      if (r.status === 202) { setUrl(""); setMsg({ kind: "info", text: j.existing ? "This URL is already being imported." : "Saved. Import running — you can close this tab." }); await load(); }
      else if (r.ok && j.duplicate) setMsg({ kind: "info", text: j.message, href: `/admin/jobs/${j.jobId}` });
      else setMsg({ kind: "error", text: j.error ?? "Could not save this URL." });
    } catch { setMsg({ kind: "error", text: "Network error — the URL was not saved." }); }
    setBusy(false);
  };

  const retry = async (id: string) => { await fetch(`/api/admin/imports/${id}/retry`, { method: "POST" }); load(); };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="surface p-4 sm:p-5">
        <label htmlFor="job-url" className="block font-semibold mb-2">Paste a job URL</label>
        <div className="flex flex-col sm:flex-row gap-2">
          <input ref={inputRef} id="job-url" type="url" inputMode="url" autoComplete="off" spellCheck={false} autoFocus
            placeholder="https://careers.example.edu/jobs/12345" value={url} onChange={(e) => setUrl(e.target.value)} className="field flex-1 text-base" aria-describedby="job-url-help" />
          <button className="btn-primary sm:w-48" disabled={busy || !url.trim()}>{busy ? "Saving…" : "Save & Publish"}</button>
        </div>
        <p id="job-url-help" className="mt-2 text-xs text-ink-muted">Press Enter to submit · press <kbd className="px-1 border border-line rounded">/</kbd> to focus this box. The job is researched, verified and published automatically; problems go to the inbox below.</p>
        {msg && <p role={msg.kind === "error" ? "alert" : "status"} className={`mt-2 text-sm ${msg.kind === "error" ? "text-[#8A1C1C]" : "text-ink"}`}>{msg.text} {msg.href && <Link className="text-accent underline" href={msg.href}>Open job</Link>}</p>}
        {degraded.length > 0 && <p className="mt-2 text-xs text-[#7A4B00] bg-[#FFF4E0] border border-[#F2D29B] rounded p-2">Degraded mode: {degraded.join(" ")}</p>}
      </form>

      <section aria-labelledby="queue-title" className="surface p-4 sm:p-5">
        <div className="flex items-center justify-between"><h2 id="queue-title" className="font-semibold">Recent imports</h2><button className="btn-ghost" onClick={load}>Refresh</button></div>
        {tasks.length === 0 && <p className="meta mt-2">No imports yet.</p>}
        <ul className="mt-3 divide-y divide-line">
          {tasks.map((t) => (
            <li key={t.id} className="py-3 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm break-all">
                  {t.jobs ? <Link href={`/admin/jobs/${t.job_id}`} className="font-semibold text-accent hover:underline">{t.jobs.title}</Link> : <span className="font-medium">{t.url}</span>}
                  <span className="text-ink-faint"> · {t.kind}{t.attempts > 1 ? ` · attempt ${t.attempts}/${t.max_attempts}` : ""}</span>
                </span>
                <time className="text-xs text-ink-faint" dateTime={t.created_at}>{new Date(t.created_at).toLocaleString()}</time>
              </div>
              {t.kind !== "recheck" && <Stages t={t} />}
              {t.failure_message && t.state !== "succeeded" && <p className="text-sm text-[#8A1C1C]">{t.failure_message}</p>}
              {t.notes && t.notes.length > 0 && (
                <details className="text-xs text-ink-muted"><summary className="cursor-pointer">Notes ({t.notes.length})</summary><ul className="mt-1 list-disc pl-5 space-y-0.5">{t.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>
              )}
              {(t.state === "needs_attention" || t.state === "dead" || t.state === "failed") && (
                <div className="flex gap-2">
                  <button className="btn-secondary" onClick={() => retry(t.id)}>Retry</button>
                  {t.job_id && <Link href={`/admin/jobs/${t.job_id}`} className="btn-secondary">Review / correct</Link>}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
