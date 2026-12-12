"use client";
import { useState } from "react";

/** Official logo when one was found; otherwise (or on load error) a monogram. Never a fabricated logo. */
export function OrgLogo({ name, url, size = 44 }: { name: string; url?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  const initials = name.replace(/^(the|university of)\s+/i, "").split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const style = { width: size, height: size };
  if (url && !failed && url.startsWith("https://")) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt="" width={size} height={size} style={style} loading="lazy" referrerPolicy="no-referrer"
        className="rounded-md border border-line bg-white object-contain p-1 shrink-0" onError={() => setFailed(true)} />
    );
  }
  return (
    <span aria-hidden="true" style={style} className="rounded-md bg-accent-soft text-accent-ink font-semibold text-sm flex items-center justify-center shrink-0 border border-line">
      {initials}
    </span>
  );
}
