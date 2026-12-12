import { NextResponse, type NextRequest } from "next/server";
import { getJobBySlug } from "@/lib/repo/jobs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const d = await getJobBySlug((await params).slug).catch(() => null);
  if (!d) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { locked_fields: _l, revision: _r, consecutive_failures: _c, consecutive_gone: _g, ...job } = d.job as unknown as Record<string, unknown>;
  return NextResponse.json({ ...d, job }, { headers: { "cache-control": "public, s-maxage=300, stale-while-revalidate=900" } });
}
