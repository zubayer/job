import { NextResponse, type NextRequest } from "next/server";
import { userClient } from "@/lib/supabase/server";
import { sameOrigin } from "@/lib/auth";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  await (await userClient()).auth.signOut();
  return NextResponse.redirect(new URL("/", req.url), { status: 303 });
}
