import type { Metadata } from "next";
export const metadata: Metadata = { title: "About & methodology" };

export default function About() {
  const contact = process.env.NEXT_PUBLIC_CONTACT_EMAIL;
  const name = process.env.NEXT_PUBLIC_SITE_NAME ?? "JobFeed";
  return (
    <article className="max-w-3xl surface p-6 space-y-4 text-[15px] leading-relaxed">
      <h1 className="text-2xl font-semibold">About {name}</h1>
      <p>{name} is an independently curated feed of job opportunities — with particular attention to postdoctoral, research and engineering roles. Each listing links to the employer&apos;s official posting, where you apply directly. {name} does not collect applications or applicant data and is not affiliated with the employers listed.</p>
      <h2 className="text-lg font-semibold pt-2">How listings are built</h2>
      <ul className="prose-list">
        <li>The curator saves a link to an official posting. The site retrieves that page (or the employer&apos;s public job-board API), reads structured job data where available, and extracts facts such as title, employer, dates, requirements and eligibility wording.</li>
        <li>Summaries may be written with AI assistance. Factual fields are only kept when the supporting text is found in the official source; each field shows its evidence on the job page.</li>
        <li>Missing facts stay “Not specified” or “Not stated”. Nothing is filled in by guesswork. The date a job was added here is never shown as its posting date.</li>
        <li>Eligibility fields (citizenship, permanent residency, work authorization, visa sponsorship, OPT/CPT, security clearance, export control) are recorded separately and only as stated. They are not legal advice and never determine whether a particular person is eligible.</li>
        <li>Listings are rechecked automatically (daily, more often near deadlines). A temporary error never marks a job closed; “Past stated deadline” means the date passed but closure was not confirmed.</li>
      </ul>
      <h2 className="text-lg font-semibold pt-2">Limitations</h2>
      <p>Details can change at any time and automated extraction can be wrong. Always verify requirements, eligibility and deadlines on the employer&apos;s website before applying. Days remaining are counted in the employer&apos;s stated timezone, or in the site&apos;s display timezone when none is stated.</p>
      <h2 className="text-lg font-semibold pt-2">Corrections and takedown requests</h2>
      <p>If a listing is inaccurate, or you represent an employer and want a listing corrected or removed, {contact ? <>email <a className="text-accent underline" href={`mailto:${contact}`}>{contact}</a></> : "contact the site owner"}. Requests are handled promptly.</p>
      <p className="text-sm text-ink-muted">Organization names and logos belong to their owners and are shown only to identify the employer.</p>
    </article>
  );
}
