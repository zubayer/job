"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { browserClient } from "@/lib/supabase/browser";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const { error } = await browserClient().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setMsg({ kind: "error", text: "Sign in failed. Check your email and password." });
    else { router.push("/admin"); router.refresh(); }
  };
  const magic = async () => {
    if (!email) { setMsg({ kind: "error", text: "Enter your email first." }); return; }
    setBusy(true); setMsg(null);
    // shouldCreateUser: false — no open registration.
    const { error } = await browserClient().auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/auth/callback` } });
    setBusy(false);
    setMsg(error ? { kind: "error", text: "Could not send a link for this address." } : { kind: "info", text: "If this email belongs to the owner, a sign-in link is on its way." });
  };
  const google = async () => {
    await browserClient().auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${window.location.origin}/auth/callback` } });
  };

  return (
    <form onSubmit={signIn} className="mt-5 space-y-4">
      <div><label htmlFor="email" className="label">Email</label><input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="field" /></div>
      <div><label htmlFor="password" className="label">Password</label><input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="field" /></div>
      <button disabled={busy || !password} className="btn-primary w-full">Sign in</button>
      <button type="button" disabled={busy} onClick={magic} className="btn-secondary w-full">Email me a sign-in link</button>
      {process.env.NEXT_PUBLIC_GOOGLE_AUTH === "true" && <button type="button" onClick={google} className="btn-secondary w-full">Continue with Google</button>}
      {msg && <p role={msg.kind === "error" ? "alert" : "status"} className={`text-sm ${msg.kind === "error" ? "text-[#8A1C1C]" : "text-ink-muted"}`}>{msg.text}</p>}
    </form>
  );
}
