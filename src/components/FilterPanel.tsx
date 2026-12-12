"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { JOB_FAMILIES, JOB_FAMILY_LABEL } from "@/lib/types";
import { FilterIcon } from "./Icons";

type F = Record<string, string | number>;

function Select({ name, label, value, options, prefix }: { name: string; label: string; value: string; options: [string, string][]; prefix: string }) {
  return (
    <div>
      <label htmlFor={`${prefix}-${name}`} className="label">{label}</label>
      <select id={`${prefix}-${name}`} name={name} defaultValue={value} className="field">
        <option value="">Any</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

/**
 * Filters are a plain GET form (works without JavaScript); with JS, changes apply
 * immediately and the panel becomes a drawer on small screens. State lives in the URL.
 */
export function FilterPanel({ filters, activeCount, variant }: { filters: F; activeCount: number; variant: "sidebar" | "drawer" }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const drawerRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    drawerRef.current?.querySelector<HTMLElement>("select, input, button")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const apply = (form: HTMLFormElement) => {
    const fd = new FormData(form);
    const p = new URLSearchParams();
    for (const [k, v] of fd.entries()) if (v && !(k === "sort" && v === "added")) p.set(k, String(v));
    router.push(p.toString() ? `/?${p}` : "/", { scroll: false });
  };

  const v = (k: string) => String(filters[k] ?? "");
  const fields = (prefix: string) => (
    <>
      <input type="hidden" name="q" value={v("q")} />
      <input type="hidden" name="sort" value={v("sort")} />
      <Select prefix={prefix} name="category" label="Category" value={v("category")} options={JOB_FAMILIES.map((f) => [f, JOB_FAMILY_LABEL[f]])} />
      <div>
        <label htmlFor={`${prefix}-location`} className="label">Location</label>
        <input id={`${prefix}-location`} name="location" defaultValue={v("location")} placeholder="City, state or country" className="field" />
      </div>
      <Select prefix={prefix} name="mode" label="Work mode" value={v("mode")} options={[["on_site", "On-site"], ["hybrid", "Hybrid"], ["remote", "Remote"]]} />
      <Select prefix={prefix} name="status" label="Status" value={v("status")} options={[["open", "Verified open only"], ["archive", "Archive (closed / past deadline)"]]} />
      <Select prefix={prefix} name="deadline" label="Deadline" value={v("deadline")} options={[["7", "Within 7 days"], ["30", "Within 30 days"], ["has", "Has a stated deadline"], ["none", "No stated deadline"]]} />
      <Select prefix={prefix} name="degree" label="Degree required" value={v("degree")} options={[["phd", "PhD"], ["masters", "Master's"], ["bachelors", "Bachelor's"]]} />
      <Select prefix={prefix} name="citizenship" label="Citizenship / residency" value={v("citizenship")} options={[["restricted", "Required or conditional"], ["explicitly_not_required", "Explicitly not required"], ["not_specified", "Not specified"]]} />
      <Select prefix={prefix} name="sponsorship" label="Visa sponsorship" value={v("sponsorship")} options={[["available", "Stated available"], ["not_available", "Stated not available"], ["conditional", "Conditional"], ["not_specified", "Not specified"]]} />
      <Select prefix={prefix} name="optcpt" label="OPT / CPT wording" value={v("optcpt")} options={[["accepted", "Explicitly accepted"], ["not_accepted", "Explicitly not accepted"]]} />
      <Select prefix={prefix} name="letters" label="Recommendation letters" value={v("letters")} options={[["required", "Letters required"], ["not_stated", "Not specified"]]} />
      <Select prefix={prefix} name="salary" label="Salary" value={v("salary")} options={[["known", "Salary published"]]} />
      <p className="text-xs text-ink-muted leading-relaxed">Eligibility filters reflect what postings state. They do not determine anyone&apos;s legal eligibility — confirm with the employer.</p>
    </>
  );

  return (
    <>
      {variant === "drawer" && <button type="button" className="btn-secondary lg:hidden" onClick={() => setOpen(true)} aria-expanded={open} aria-controls="filter-drawer">
        <FilterIcon /> Filters{activeCount ? ` (${activeCount})` : ""}
      </button>}
      {variant === "sidebar" && <form action="/" method="get" className="space-y-4" aria-label="Filters"
        onChange={(e) => { if ((e.target as HTMLElement).tagName === "SELECT") apply(e.currentTarget); }}
        onSubmit={(e) => { e.preventDefault(); apply(e.currentTarget); }}>
        {fields("fd")}
        <button type="submit" className="btn-secondary w-full">Apply filters</button>
      </form>}
      {variant === "drawer" && open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-labelledby="filter-title">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <form id="filter-drawer" ref={drawerRef} action="/" method="get" className="absolute inset-y-0 right-0 w-[88%] max-w-sm bg-white shadow-xl flex flex-col"
            onSubmit={(e) => { e.preventDefault(); apply(e.currentTarget); setOpen(false); }}>
            <div className="flex items-center justify-between px-4 h-14 border-b border-line">
              <h2 id="filter-title" className="font-semibold">Filters</h2>
              <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close filters">✕</button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">{fields("fm")}</div>
            <div className="p-4 border-t border-line flex gap-2">
              <a href="/" className="btn-secondary flex-1">Clear</a>
              <button type="submit" className="btn-primary flex-1">Show results</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
