import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { UserIcon } from "@/components/Icons";

const siteName = process.env.NEXT_PUBLIC_SITE_NAME ?? "JobFeed";
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: `${siteName} — curated job opportunities`, template: `%s · ${siteName}` },
  description: "An independently curated feed of research, engineering and professional job opportunities, with links to the official postings.",
  openGraph: { siteName, type: "website" },
  robots: process.env.PUBLIC_INDEXING === "false" ? { index: false, follow: false } : undefined,
};
export const viewport: Viewport = { themeColor: "#12545A", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col font-sans">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 btn-primary">Skip to content</a>
        <header className="bg-white border-b border-line">
          <div className="mx-auto max-w-feed px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
            <Link href="/" className="text-lg font-bold tracking-tight text-accent">{siteName}</Link>
            <nav aria-label="Main" className="flex items-center gap-0 sm:gap-1 text-sm font-medium">
              <Link href="/" className="px-2 sm:px-3 py-3 rounded-md hover:bg-canvas">Jobs</Link>
              <Link href="/saved" className="px-2 sm:px-3 py-3 rounded-md hover:bg-canvas">Saved</Link>
              <Link href="/about" className="px-2 sm:px-3 py-3 rounded-md hover:bg-canvas">About</Link>
              <Link href="/admin" className="icon-btn" aria-label="Owner sign in" title="Owner sign in"><UserIcon /></Link>
            </nav>
          </div>
        </header>
        <main id="main" className="flex-1 w-full mx-auto max-w-feed px-3 sm:px-4 py-6">{children}</main>
        <footer className="border-t border-line bg-white">
          <div className="mx-auto max-w-feed px-4 py-5 text-xs text-ink-muted leading-relaxed">
            Independently curated job links. Details can change — always verify requirements and deadlines on the employer&apos;s website.
            Summaries are AI-assisted and checked against the official source where possible. Not affiliated with listed employers.{" "}
            <Link href="/about" className="underline">Methodology &amp; corrections</Link>
          </div>
        </footer>
      </body>
    </html>
  );
}
