import { NextResponse, type NextRequest } from "next/server";
import { redirect } from "next/navigation";
import { userClient } from "./supabase/server";

/** Server components: require the owner (admin_users), else redirect/deny. */
export async function requireOwnerPage() {
  const supabase = await userClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: owner } = await supabase.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!owner) redirect("/login?error=not_owner");
  return { supabase, user };
}

/** Same-origin check for state-changing requests (CSRF defense on top of SameSite cookies). */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  try { return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host")); } catch { return false; }
}

type OwnerOk = { ok: true; supabase: Awaited<ReturnType<typeof userClient>>; userId: string };
type OwnerFail = { ok: false; response: NextResponse };

/** Route handlers: owner-only access with JSON errors. */
export async function requireOwnerApi(req: NextRequest): Promise<OwnerOk | OwnerFail> {
  if (req.method !== "GET" && !sameOrigin(req)) return { ok: false, response: NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 }) };
  const supabase = await userClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, response: NextResponse.json({ error: "Sign in required." }, { status: 401 }) };
  const { data: owner } = await supabase.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!owner) return { ok: false, response: NextResponse.json({ error: "Owner access required." }, { status: 403 }) };
  return { ok: true, supabase, userId: user.id };
}

/** Internal endpoints (scheduler/worker): constant-time bearer secret check. */
export function internalAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < header.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
