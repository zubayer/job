import Link from "next/link";
export default function NotFound() {
  return (
    <div className="surface p-8 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="meta mt-2">This job may have been removed, hidden or archived by the curator.</p>
      <Link href="/" className="btn-primary mt-4">Browse current opportunities</Link>
    </div>
  );
}
