import { NextResponse, type NextRequest } from "next/server";
import { requireOwnerApi } from "@/lib/auth";
import { DbQueue } from "@/lib/queue/db-queue";
import { kickQueue } from "@/lib/kick";

export const maxDuration = 60;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const { data: t } = await auth.supabase.from("import_tasks").select("*").eq("id", id).maybeSingle();
  if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (t.state === "queued" || t.state === "running") return NextResponse.json({ taskId: t.id, state: t.state });
  const { task } = await new DbQueue(auth.supabase).enqueue({
    kind: t.job_id ? "refresh" : "import", url: t.url, normalizedUrl: t.normalized_url,
    idempotencyKey: t.job_id ? `job:${t.job_id}` : t.idempotency_key, jobId: t.job_id, createdBy: auth.userId,
  });
  kickQueue(1);
  return NextResponse.json({ taskId: task.id, state: task.state }, { status: 202 });
}
