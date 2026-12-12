import type { Metadata } from "next";
import { LoginForm } from "./LoginForm";
export const metadata: Metadata = { title: "Owner sign in", robots: { index: false } };
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="max-w-sm mx-auto surface p-6">
      <h1 className="text-xl font-semibold">Owner sign in</h1>
      <p className="meta mt-1">Only the site owner can publish or manage jobs. Visitors don&apos;t need an account.</p>
      {error === "not_owner" && <p role="alert" className="mt-3 text-sm text-[#8A1C1C]">This account does not have owner access.</p>}
      {error === "link" && <p role="alert" className="mt-3 text-sm text-[#8A1C1C]">That sign-in link is invalid or expired. Request a new one.</p>}
      <LoginForm />
    </div>
  );
}
