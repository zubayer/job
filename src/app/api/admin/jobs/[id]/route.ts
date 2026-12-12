import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOwnerApi } from "@/lib/auth";
import { LOCKABLE_FIELDS } from "@/lib/pipeline/run";
import { deadlineCutoff } from "@/lib/core/dates";
import { invalidatePublic } from "@/lib/cache";
import { serverConfig } from "@/lib/config";
import { safeHref } from "@/lib/core/url";

const req = z.enum(["required", "explicitly_not_required", "conditional", "not_specified", "conflicting"]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const Fields = z.object({
  title: z.string().min(2).max(200),
  organization_name: z.string().min(1).max(200),
  job_family: z.enum(["postdoc", "research_scientist", "research_associate", "staff_scientist", "faculty", "research_engineer", "industrial_engineer", "manufacturing_engineer", "systems_engineer", "data_ai", "internship", "other"]),
  summary: z.string().max(1200).nullable(),
  location_text: z.string().max(200).nullable(),
  work_mode: z.enum(["remote", "hybrid", "on_site"]).nullable(),
  employment_type: z.enum(["full_time", "part_time", "contract", "temporary", "internship"]).nullable(),
  posted_at: date,
  deadline_date: date,
  deadline_timezone: z.string().max(60).nullable(),
  deadline_type: z.enum(["fixed", "rolling", "open_until_filled", "not_specified"]),
  review_begins_at: date,
  status: z.enum(["open", "closed", "unverified", "inaccessible"]),
  application_url: z.string().max(2048).nullable().refine((v) => v === null || safeHref(v) !== null, "Must be an http(s) URL"),
  citizenship: req, permanent_residency: req, work_authorization: req, clearance: req, export_control: req,
  sponsorship: z.enum(["available", "not_available", "conditional", "not_specified", "conflicting"]),
  opt_cpt: z.enum(["accepted", "not_accepted", "conditional", "not_specified", "conflicting"]),
  eligibility_summary: z.string().max(400).nullable(),
  letters_required: z.boolean().nullable(),
  letter_count: z.number().int().min(0).max(20).nullable(),
  reference_contact_count: z.number().int().min(0).max(20).nullable(),
  degree_required: z.enum(["phd", "masters", "bachelors", "associate", "high_school", "none"]).nullable(),
  requisition_id: z.string().max(100).nullable(),
}).partial();

const Body = z.object({
  fields: Fields.optional(),
  lock: z.array(z.enum(LOCKABLE_FIELDS)).optional(),
  unlock: z.array(z.enum(LOCKABLE_FIELDS)).optional(),
  publication_state: z.enum(["published", "hidden", "archived", "needs_attention"]).optional(),
});

/** Owner-only correction / publication change. Edited fields are locked automatically so refreshes keep them. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
  const { supabase, userId } = auth;
  const { data: job } = await supabase.from("jobs").select("*").eq("id", id).maybeSingle();
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const fields = (parsed.data.fields ?? {}) as Record<string, unknown>;
  const changed = Object.keys(fields).filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(job[k]));
  const locked = new Set<string>(job.locked_fields ?? []);
  for (const f of [...changed, ...(parsed.data.lock ?? [])]) locked.add(f);
  for (const f of parsed.data.unlock ?? []) locked.delete(f);

  const patch: Record<string, unknown> = { locked_fields: [...locked], revision: job.revision + 1 };
  for (const k of changed) patch[k] = fields[k];
  if (changed.some((k) => k.startsWith("deadline"))) {
    const d = (patch.deadline_date ?? job.deadline_date) as string | null;
    const tz = (patch.deadline_timezone ?? job.deadline_timezone) as string | null;
    patch.deadline_precision = d ? "date" : null;
    patch.deadline_at = null;
    patch.deadline_tz_assumed = !!d && !tz;
    patch.deadline_cutoff = deadlineCutoff({ date: d, at: null, precision: d ? "date" : null, timezone: tz, displayTz: serverConfig().displayTz });
    if (d && (patch.deadline_type ?? job.deadline_type) === "not_specified") patch.deadline_type = "fixed";
  }
  if (changed.includes("status")) patch.status_reason = "Set by the curator.";
  if (parsed.data.publication_state && parsed.data.publication_state !== job.publication_state) {
    patch.publication_state = parsed.data.publication_state;
    if (parsed.data.publication_state === "published" && !job.published_at) patch.published_at = new Date().toISOString();
  }

  const { error } = await supabase.from("jobs").update(patch).eq("id", id).eq("revision", job.revision);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (changed.length) {
    await supabase.from("field_evidence").insert(changed.map((k) => ({
      job_id: id, field_path: k, status: "owner_override", structured_value: fields[k], derivation: "Corrected by the curator",
    })));
  }
  await supabase.from("job_revisions").insert({
    job_id: id, actor: "owner", actor_id: userId, event: parsed.data.publication_state ? `set_${parsed.data.publication_state}` : "owner_edit",
    changes: { fields: Object.fromEntries(changed.map((k) => [k, { from: job[k], to: fields[k] }])), lock: parsed.data.lock, unlock: parsed.data.unlock },
  });
  await invalidatePublic([job.slug]);
  return NextResponse.json({ ok: true, changed, locked_fields: [...locked] });
}

/** Owner-only delete (e.g. takedown request). */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const { data: job } = await auth.supabase.from("jobs").select("slug").eq("id", id).maybeSingle();
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { error } = await auth.supabase.from("jobs").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await invalidatePublic([job.slug]);
  return NextResponse.json({ ok: true });
}
