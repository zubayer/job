import type { Metadata } from "next";
import { SavedList } from "./SavedList";
export const metadata: Metadata = { title: "Saved jobs", robots: { index: false } };
export default function SavedPage() {
  return (
    <div className="max-w-3xl">
      <h1 className="text-xl font-semibold">Saved jobs</h1>
      <p className="meta mt-1">Saved only in this browser. Nothing is sent to the server and no account is needed.</p>
      <div className="mt-4"><SavedList /></div>
    </div>
  );
}
