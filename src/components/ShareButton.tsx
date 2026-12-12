"use client";
import { useState } from "react";
import { ShareIcon } from "./Icons";

export function ShareButton({ path, title }: { path: string; title: string }) {
  const [msg, setMsg] = useState("");
  const share = async () => {
    const url = new URL(path, window.location.origin).toString();
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      setMsg("Link copied");
    } catch { setMsg("Copy failed — use the address bar"); }
    setTimeout(() => setMsg(""), 2500);
  };
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" onClick={share} className="btn-secondary"><ShareIcon /> <span>Share</span></button>
      <span role="status" aria-live="polite" className="text-xs text-ink-muted">{msg}</span>
    </span>
  );
}
