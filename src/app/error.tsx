"use client";
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert" className="surface p-8 text-center">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="meta mt-2">The page could not be loaded. Please try again.</p>
      <button onClick={reset} className="btn-primary mt-4">Try again</button>
    </div>
  );
}
