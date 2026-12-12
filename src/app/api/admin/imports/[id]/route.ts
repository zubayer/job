import { NextResponse, type NextRequest } from "next/server";
import { requireOwnerApi } from "@/lib/auth";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOwnerApi(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const { data, error } = await auth.supabase.from("import_tasks").select("*, jobs(slug, title, publication_state)").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ task: data });
}
