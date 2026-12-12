import type { DisplayStatus } from "@/lib/core/dates";

const TONE: Record<DisplayStatus["tone"], string> = {
  positive: "bg-[#E7F4EC] text-[#1D5B34] border-[#B9DEC6]",
  warning: "bg-[#FFF4E0] text-[#7A4B00] border-[#F2D29B]",
  critical: "bg-[#FDECEC] text-[#8A1C1C] border-[#F2BFBF]",
  neutral: "bg-canvas text-ink-muted border-line",
};
const DOT: Record<DisplayStatus["tone"], string> = { positive: "bg-[#2E7D4F]", warning: "bg-[#B26B00]", critical: "bg-[#B42318]", neutral: "bg-ink-faint" };

/** Status is always conveyed with text, never color alone. */
export function StatusBadge({ status }: { status: DisplayStatus }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-semibold ${TONE[status.tone]}`}>
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${DOT[status.tone]}`} />
      {status.label}
    </span>
  );
}
