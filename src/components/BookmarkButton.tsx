"use client";
import { useEffect, useState } from "react";
import { BookmarkIcon } from "./Icons";

export interface SavedJob { slug: string; title: string; organization: string; location: string | null; deadline: string | null; savedAt: string }
const KEY = "jobfeed:saved:v1";

export function readSaved(): SavedJob[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function writeSaved(list: SavedJob[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 500))); window.dispatchEvent(new Event("jobfeed:saved")); } catch { /* storage unavailable */ }
}

/** Local-only bookmark (no account, nothing sent to the server). */
export function BookmarkButton({ job, withLabel = false }: { job: Omit<SavedJob, "savedAt">; withLabel?: boolean }) {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const sync = () => setSaved(readSaved().some((s) => s.slug === job.slug));
    sync();
    window.addEventListener("jobfeed:saved", sync);
    return () => window.removeEventListener("jobfeed:saved", sync);
  }, [job.slug]);
  const toggle = () => {
    const list = readSaved();
    writeSaved(saved ? list.filter((s) => s.slug !== job.slug) : [{ ...job, savedAt: new Date().toISOString() }, ...list]);
  };
  const label = saved ? `Remove ${job.title} from saved jobs` : `Save ${job.title}`;
  return (
    <button type="button" onClick={toggle} aria-pressed={saved} aria-label={withLabel ? undefined : label}
      className={withLabel ? "btn-secondary" : "icon-btn"} title={saved ? "Saved" : "Save"}>
      <BookmarkIcon filled={saved} className={`w-5 h-5 ${saved ? "text-accent" : ""}`} />
      {withLabel && <span>{saved ? "Saved" : "Save"}</span>}
    </button>
  );
}
