const COLORS: Record<string, string> = {
  active: "bg-blue-600",
  paused_budget: "bg-amber-600",
  paused_review: "bg-amber-600",
  needs_reauth: "bg-red-600",
  failed: "bg-red-700",
  cancelled: "bg-zinc-600",
  ready: "bg-emerald-600",
  connected: "bg-emerald-600",
  missing: "bg-zinc-600",
  configured_untested: "bg-amber-600",
  unauthorized: "bg-red-600",
  quota_limited: "bg-orange-600",
  unsupported: "bg-red-700",
  error: "bg-red-700",
};

export default function StatusBadge({ value }: { value: string }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs text-white ${COLORS[value] ?? "bg-zinc-600"}`}>{value}</span>;
}
