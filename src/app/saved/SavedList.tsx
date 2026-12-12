"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { readSaved, writeSaved, type SavedJob } from "@/components/BookmarkButton";
import { formatDate } from "@/lib/core/dates";

export function SavedList() {
  const [items, setItems] = useState<SavedJob[] | null>(null);
  useEffect(() => {
    const sync = () => setItems(readSaved());
    sync();
    window.addEventListener("jobfeed:saved", sync);
    return () => window.removeEventListener("jobfeed:saved", sync);
  }, []);
  if (items === null) return <p className="meta">Loading…</p>;
  if (!items.length) return <div className="surface p-6"><p className="font-semibold">No saved jobs yet.</p><p className="meta mt-1">Use the bookmark icon on any job to keep it here.</p><Link href="/" className="btn-primary mt-4">Browse jobs</Link></div>;
  return (
    <ul className="space-y-3">
      {items.map((s) => (
        <li key={s.slug} className="surface p-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link href={`/jobs/${s.slug}`} className="font-semibold hover:underline break-words">{s.title}</Link>
            <p className="meta break-words">{[s.organization, s.location].filter(Boolean).join(" · ")}</p>
            <p className="text-xs text-ink-faint mt-1">Deadline at save time: {s.deadline ? formatDate(s.deadline, { withYear: true }) : "Not stated"} · saved {formatDate(s.savedAt.slice(0, 10))}</p>
          </div>
          <button className="btn-ghost" onClick={() => writeSaved(readSaved().filter((x) => x.slug !== s.slug))} aria-label={`Remove ${s.title}`}>Remove</button>
        </li>
      ))}
    </ul>
  );
}
