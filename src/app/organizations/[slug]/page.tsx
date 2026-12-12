import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getOrganization } from "@/lib/repo/jobs";
import { JobCard } from "@/components/JobCard";
import { OrgLogo } from "@/components/OrgLogo";
import { safeHref, hostOf } from "@/lib/core/url";
import { serverConfig } from "@/lib/config";

export const revalidate = 600;
type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const d = await getOrganization((await params).slug).catch(() => null);
  return d ? { title: `${d.org.name} opportunities`, alternates: { canonical: `/organizations/${d.org.slug}` } } : { title: "Organization not found" };
}

export default async function OrgPage({ params }: { params: Params }) {
  const d = await getOrganization((await params).slug);
  if (!d) notFound();
  const { org, jobs } = d;
  const site = safeHref(org.website_url);
  return (
    <div className="space-y-4">
      <header className="surface p-5 flex gap-4">
        <OrgLogo name={org.name} url={org.logo_url} size={48} />
        <div>
          <h1 className="text-xl font-semibold">{org.name}</h1>
          {org.overview && <p className="mt-1 text-[15px] leading-relaxed">{org.overview}</p>}
          {site && <a href={site} className="mt-2 inline-block text-sm text-accent underline" target="_blank" rel="noopener noreferrer">{hostOf(site)}</a>}
        </div>
      </header>
      <h2 className="text-base font-semibold">Opportunities ({jobs.length})</h2>
      {jobs.map((j) => <JobCard key={j.id} job={j} displayTz={serverConfig().displayTz} />)}
    </div>
  );
}
