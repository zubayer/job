import { NextResponse, type NextRequest } from "next/server";
import { listJobs, parseFilters } from "@/lib/repo/jobs";

/** Public feed API: published jobs only, summary fields, paginated (same filters as the feed page). */
export async function GET(req: NextRequest) {
  const f = parseFilters(Object.fromEntries(req.nextUrl.searchParams));
  try {
    const { rows, total } = await listJobs(f);
    const jobs = rows.map(({ organizations, ...j }) => ({ ...j, organization: organizations ? { slug: organizations.slug, name: organizations.name, logo_url: organizations.logo_url } : null }));
    return NextResponse.json({ page: f.page, total, jobs }, { headers: { "cache-control": "public, s-maxage=120, stale-while-revalidate=600" } });
  } catch {
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}
