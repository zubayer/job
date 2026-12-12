import type { MetadataRoute } from "next";
import { publicClient, supabaseConfigured } from "@/lib/supabase/public";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const entries: MetadataRoute.Sitemap = [{ url: `${base}/`, changeFrequency: "hourly" }, { url: `${base}/about` }];
  if (process.env.PUBLIC_INDEXING === "false" || !supabaseConfigured()) return entries;
  const { data } = await publicClient().from("jobs").select("slug, updated_at").eq("publication_state", "published").neq("status", "closed").order("updated_at", { ascending: false }).limit(5000);
  for (const j of data ?? []) entries.push({ url: `${base}/jobs/${j.slug}`, lastModified: j.updated_at });
  return entries;
}
