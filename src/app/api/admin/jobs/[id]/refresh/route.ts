import { NextResponse, type NextRequest } from "next/server";
import { requireOwnerApi } from "@/lib/auth";
import { DbQueue } from "@/lib/queue/db-queue";
import { normalizeUrl } from "@/lib/core/url";
import { kickQueue } from "@/lib/kick";

export const maxDuration = 60;

/** Owner-only: re-fetch and re-extract; owner-locked fields are preserved. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const { data: job } = await auth.supabase.from("jobs").select("id, original_url").eq("id", id).maybeSingle();
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { task, existing } = await new DbQueue(auth.supabase).enqueue({ kind: "refresh", url: job.original_url, normalizedUrl: normalizeUrl(job.original_url), idempotencyKey: `job:${job.id}`, jobId: job.id, createdBy: auth.userId });
  kickQueue(1);
  return NextResponse.json({ taskId: task.id, existing }, { status: 202 });
}
