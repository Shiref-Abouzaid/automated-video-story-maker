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

const LABELS: Record<string, string> = {
  active: "شغال",
  paused_budget: "واقف: الميزانية",
  paused_review: "مستني منك حاجة",
  needs_reauth: "محتاج مفتاح",
  failed: "فشل",
  cancelled: "ملغي",
  ready: "جاهز",
  connected: "متصل",
  missing: "من غير مفتاح",
  configured_untested: "لسه ماتجربش",
  unauthorized: "المفتاح مرفوض",
  quota_limited: "الحصة خلصت",
  error: "خطأ",
  RESEARCH: "بحث",
  SCRIPT: "كتابة",
  AWAITING_SCRIPT_APPROVAL: "مستني موافقتك",
  VOICE: "صوت",
  ASSETS: "لقطات",
  EDIT: "تركيب",
  SHORTS: "شورتس",
  READY: "خلص",
};

export default function StatusBadge({ value }: { value: string }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs text-white ${COLORS[value] ?? "bg-zinc-600"}`}>{LABELS[value] ?? value}</span>;
}
