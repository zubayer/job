export default function Loading() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-4">
      <span className="sr-only">Loading jobs…</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="surface p-5">
          <div className="flex gap-4"><div className="w-11 h-11 rounded-md bg-line" /><div className="flex-1 space-y-2"><div className="h-4 w-2/3 bg-line rounded" /><div className="h-3 w-1/3 bg-line rounded" /></div></div>
          <div className="mt-4 h-3 w-full bg-line rounded" /><div className="mt-2 h-3 w-5/6 bg-line rounded" />
        </div>
      ))}
    </div>
  );
}
