"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Owner exception: publish a job the automatic checks held back. The curator can fill the
 * employer name by hand; the change is audited and locked like any other correction.
 */
export function PublishAnyway({ jobId, reasons, employer }: { jobId: string; reasons: string; employer: string }) {
  const router = useRouter();
  const [name, setName] = useState(employer);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const fields = name.trim() && name.trim() !== employer ? { organization_name: name.trim() } : {};
      const r = await fetch(`/api/admin/jobs/${jobId}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ fields, publication_state: "published" }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setErr(j.error ?? `Failed (${r.status})`); else router.refresh();
    } catch { setErr("Network error. Nothing was changed."); } finally { setBusy(false); }
  };

  return (
    <section className="rounded-md border border-[#F2D9A6] bg-[#FDF3E1] p-4 text-sm space-y-3">
      <p className="font-semibold text-[#6B4A00]">Held back for review</p>
      <p className="text-[#6B4A00]">{reasons}</p>
      <div>
        <label htmlFor="pub-employer" className="label">Employer name</label>
        <input id="pub-employer" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Oak Ridge National Laboratory" />
      </div>
      <button type="button" disabled={busy || !name.trim()} onClick={go} className="btn-primary w-full sm:w-auto">Publish anyway</button>
      <p className="text-xs text-ink-muted">Visitors who tap Apply go to the exact link you pasted. This action is recorded in History.</p>
      {err && <p role="alert" className="text-[#8A1C1C]">{err}</p>}
    </section>
  );
}
