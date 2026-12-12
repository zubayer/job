"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Job = Record<string, unknown> & { id: string; slug: string; locked_fields: string[]; publication_state: string };

const REQ = ["not_specified", "required", "explicitly_not_required", "conditional", "conflicting"];
const FIELDS: { key: string; label: string; type: "text" | "textarea" | "date" | "select" | "number" | "bool"; options?: string[] }[] = [
  { key: "title", label: "Title", type: "text" },
  { key: "organization_name", label: "Employer", type: "text" },
  { key: "job_family", label: "Category", type: "select", options: ["postdoc", "research_scientist", "research_associate", "staff_scientist", "faculty", "research_engineer", "industrial_engineer", "manufacturing_engineer", "systems_engineer", "data_ai", "internship", "other"] },
  { key: "summary", label: "Summary", type: "textarea" },
  { key: "location_text", label: "Location", type: "text" },
  { key: "work_mode", label: "Work mode", type: "select", options: ["", "on_site", "hybrid", "remote"] },
  { key: "employment_type", label: "Employment type", type: "select", options: ["", "full_time", "part_time", "contract", "temporary", "internship"] },
  { key: "application_url", label: "Official application URL", type: "text" },
  { key: "requisition_id", label: "Job ID", type: "text" },
  { key: "posted_at", label: "Posted date", type: "date" },
  { key: "deadline_date", label: "Deadline (date)", type: "date" },
  { key: "deadline_timezone", label: "Deadline timezone (IANA, e.g. America/New_York)", type: "text" },
  { key: "deadline_type", label: "Deadline type", type: "select", options: ["not_specified", "fixed", "rolling", "open_until_filled"] },
  { key: "review_begins_at", label: "Review begins", type: "date" },
  { key: "status", label: "Status", type: "select", options: ["unverified", "open", "closed", "inaccessible"] },
  { key: "citizenship", label: "Citizenship", type: "select", options: REQ },
  { key: "permanent_residency", label: "Permanent residency", type: "select", options: REQ },
  { key: "work_authorization", label: "Work authorization", type: "select", options: REQ },
  { key: "sponsorship", label: "Visa sponsorship", type: "select", options: ["not_specified", "available", "not_available", "conditional", "conflicting"] },
  { key: "opt_cpt", label: "OPT / CPT", type: "select", options: ["not_specified", "accepted", "not_accepted", "conditional", "conflicting"] },
  { key: "clearance", label: "Security clearance", type: "select", options: REQ },
  { key: "export_control", label: "Export control", type: "select", options: REQ },
  { key: "eligibility_summary", label: "Eligibility summary", type: "text" },
  { key: "letters_required", label: "Letters required", type: "bool" },
  { key: "letter_count", label: "Number of letters", type: "number" },
  { key: "reference_contact_count", label: "Number of referee contacts", type: "number" },
  { key: "degree_required", label: "Degree required", type: "select", options: ["", "phd", "masters", "bachelors", "associate", "high_school", "none"] },
];

export function JobEditor({ job }: { job: Job }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, job[f.key] ?? null])));
  const [locks, setLocks] = useState<Set<string>>(new Set(job.locked_fields ?? []));
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const call = async (url: string, init: RequestInit, ok: string) => {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(url, { ...init, headers: { "content-type": "application/json" } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setMsg({ kind: "error", text: j.error ?? `Failed (${r.status})` });
      else { setMsg({ kind: "info", text: ok }); router.refresh(); }
      return r.ok ? j : null;
    } finally { setBusy(false); }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const fields: Record<string, unknown> = {};
    for (const f of FIELDS) {
      let v = values[f.key];
      if (v === "" && f.type !== "text") v = null;
      if (f.type === "text" && f.key !== "title" && f.key !== "organization_name" && v === "") v = null;
      if (JSON.stringify(v) !== JSON.stringify(job[f.key] ?? null)) fields[f.key] = v;
    }
    const lock = [...locks].filter((k) => !(job.locked_fields ?? []).includes(k));
    const unlock = (job.locked_fields ?? []).filter((k) => !locks.has(k));
    if (!Object.keys(fields).length && !lock.length && !unlock.length) { setMsg({ kind: "info", text: "No changes." }); return; }
    await call(`/api/admin/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields, lock, unlock }) }, "Saved. Edited fields are locked against automatic refresh.");
  };

  const setState = (s: string) => call(`/api/admin/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ publication_state: s }) }, `Job is now ${s.replace("_", " ")}.`);
  const refresh = () => call(`/api/admin/jobs/${job.id}/refresh`, { method: "POST" }, "Refresh queued. Locked fields will be kept.");
  const remove = async () => {
    if (!window.confirm("Delete this job permanently? This cannot be undone.")) return;
    const ok = await call(`/api/admin/jobs/${job.id}`, { method: "DELETE" }, "Deleted.");
    if (ok) router.push("/admin");
  };

  return (
    <div className="space-y-4">
      <div className="surface p-4 flex flex-wrap gap-2">
        {job.publication_state !== "published" && <button disabled={busy} className="btn-primary" onClick={() => setState("published")}>Publish</button>}
        {job.publication_state === "published" && <button disabled={busy} className="btn-secondary" onClick={() => setState("hidden")}>Hide</button>}
        {job.publication_state !== "archived" && <button disabled={busy} className="btn-secondary" onClick={() => setState("archived")}>Archive</button>}
        <button disabled={busy} className="btn-secondary" onClick={refresh}>Refresh from source</button>
        <button disabled={busy} className="btn-secondary text-[#8A1C1C]" onClick={remove}>Delete</button>
        {msg && <p role={msg.kind === "error" ? "alert" : "status"} className={`basis-full text-sm ${msg.kind === "error" ? "text-[#8A1C1C]" : "text-ink-muted"}`}>{msg.text}</p>}
      </div>

      <form onSubmit={save} className="surface p-4 sm:p-5">
        <h2 className="font-semibold">Corrections <span className="text-sm font-normal text-ink-muted">(optional — edits are audited and locked)</span></h2>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
          {FIELDS.map((f) => {
            const id = `fld-${f.key}`;
            const v = values[f.key];
            const set = (nv: unknown) => setValues((p) => ({ ...p, [f.key]: nv }));
            return (
              <div key={f.key} className={f.type === "textarea" ? "md:col-span-2" : ""}>
                <div className="flex items-center justify-between">
                  <label htmlFor={id} className="label">{f.label}</label>
                  <label className="text-xs text-ink-muted inline-flex items-center gap-1 min-h-[32px]">
                    <input type="checkbox" checked={locks.has(f.key)} onChange={(e) => setLocks((p) => { const n = new Set(p); e.target.checked ? n.add(f.key) : n.delete(f.key); return n; })} />
                    Lock
                  </label>
                </div>
                {f.type === "textarea" ? <textarea id={id} rows={3} className="field py-2" value={String(v ?? "")} onChange={(e) => set(e.target.value)} />
                  : f.type === "select" ? <select id={id} className="field" value={String(v ?? "")} onChange={(e) => set(e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{o || "—"}</option>)}</select>
                  : f.type === "bool" ? <select id={id} className="field" value={v === null || v === undefined ? "" : String(v)} onChange={(e) => set(e.target.value === "" ? null : e.target.value === "true")}><option value="">Not specified</option><option value="true">Yes</option><option value="false">No (stated)</option></select>
                  : f.type === "number" ? <input id={id} type="number" min={0} max={20} className="field" value={v === null || v === undefined ? "" : String(v)} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))} />
                  : <input id={id} type={f.type} className="field" value={String(v ?? "")} onChange={(e) => set(e.target.value)} />}
              </div>
            );
          })}
        </div>
        <button disabled={busy} className="btn-primary mt-4">Save corrections</button>
      </form>
    </div>
  );
}
