import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, type BudgetSummary, type Episode } from "../api/client";
import DeleteStoryDialog from "../components/DeleteStoryDialog";
import StatusBadge from "../components/StatusBadge";

type DurationUnit = "seconds" | "minutes";

export default function Dashboard() {
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [budget, setBudget] = useState<BudgetSummary | null>(null);
  const [seedQuery, setSeedQuery] = useState("");
  // No pre-selected value for either field — the owner must choose both explicitly.
  const [aspectRatio, setAspectRatio] = useState<"16:9" | "9:16" | "">("");
  const [durationValue, setDurationValue] = useState("");
  const [durationUnit, setDurationUnit] = useState<DurationUnit>("seconds");
  const [shortsCount, setShortsCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Episode | null>(null);
  const navigate = useNavigate();

  const durationNumber = Number(durationValue);
  const targetDurationSeconds =
    durationValue.trim() !== "" && Number.isFinite(durationNumber) && durationNumber > 0
      ? Math.round(durationUnit === "minutes" ? durationNumber * 60 : durationNumber)
      : null;
  const canCreate = Boolean(seedQuery.trim()) && aspectRatio !== "" && targetDurationSeconds !== null;

  async function load() {
    try {
      const [eps, b] = await Promise.all([api.listEpisodes(), api.budget()]);
      setEpisodes(eps);
      setBudget(b);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!canCreate || targetDurationSeconds === null) return; // canCreate already implies aspectRatio !== ""
    setCreating(true);
    setError(null);
    try {
      const ep = await api.createEpisode({ seedQuery, targetDurationSeconds, aspectRatio, shortsCount });
      navigate(`/episodes/${ep.id}`);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-lg border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-3">حلقة جديدة</h2>
        <form onSubmit={onCreate} className="flex flex-col gap-3">
          <input
            value={seedQuery}
            onChange={(e) => setSeedQuery(e.target.value)}
            placeholder="موضوع أو كلمة بحث للحدث..."
            className="rounded border border-white/15 bg-black/30 px-3 py-2 text-sm"
          />

          <div className="flex flex-wrap gap-4">
            <fieldset className="flex flex-col gap-1">
              <legend className="text-xs text-zinc-400 mb-1">المقاس *</legend>
              <div className="flex gap-2">
                <label className={`cursor-pointer rounded border px-3 py-1.5 text-sm ${aspectRatio === "16:9" ? "border-violet-500 bg-violet-600/20" : "border-white/15"}`}>
                  <input type="radio" name="aspect" className="sr-only" checked={aspectRatio === "16:9"} onChange={() => setAspectRatio("16:9")} />
                  16:9 أفقي (يوتيوب)
                </label>
                <label className={`cursor-pointer rounded border px-3 py-1.5 text-sm ${aspectRatio === "9:16" ? "border-violet-500 bg-violet-600/20" : "border-white/15"}`}>
                  <input type="radio" name="aspect" className="sr-only" checked={aspectRatio === "9:16"} onChange={() => { setAspectRatio("9:16"); setShortsCount(0); }} />
                  9:16 رأسي (ريلز/شورتس)
                </label>
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-1">
              <legend className="text-xs text-zinc-400 mb-1">المدة *</legend>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  value={durationValue}
                  onChange={(e) => setDurationValue(e.target.value)}
                  placeholder="مثلاً 15"
                  className="w-24 rounded border border-white/15 bg-black/30 px-3 py-1.5 text-sm"
                />
                <select
                  value={durationUnit}
                  onChange={(e) => setDurationUnit(e.target.value as DurationUnit)}
                  className="rounded border border-white/15 bg-black/30 px-2 py-1.5 text-sm"
                >
                  <option value="seconds">ثانية</option>
                  <option value="minutes">دقيقة</option>
                </select>
              </div>
            </fieldset>

            {aspectRatio === "16:9" && (
              <fieldset className="flex flex-col gap-1">
                <legend className="text-xs text-zinc-400 mb-1">Shorts إضافية (اختياري)</legend>
                <select
                  value={shortsCount}
                  onChange={(e) => setShortsCount(Number(e.target.value))}
                  className="rounded border border-white/15 bg-black/30 px-2 py-1.5 text-sm"
                >
                  <option value={0}>بدون</option>
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                  <option value={3}>3</option>
                </select>
              </fieldset>
            )}
          </div>

          {canCreate && targetDurationSeconds !== null && (
            <p className="text-xs text-zinc-400">
              الملخص: مقاس {aspectRatio} ({aspectRatio === "16:9" ? "1920×1080" : "1080×1920"}) — مدة {targetDurationSeconds} ثانية
              {shortsCount > 0 ? ` — ${shortsCount} Shorts إضافية` : ""}
            </p>
          )}

          <button
            type="submit"
            disabled={creating || !canCreate}
            className="self-start rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            {creating ? "جاري الإنشاء..." : "ابدأ"}
          </button>
        </form>
        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
      </section>

      <section className="rounded-lg border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-3">الميزانية الشهرية</h2>
        {!budget ? (
          <p className="text-sm text-zinc-400">جاري التحميل...</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
            <Stat label="الميزانية" value={`$${budget.budgetUsd.toFixed(2)}`} />
            <Stat label="المتبقي" value={`$${budget.remainingUsd.toFixed(2)}`} warn={budget.remainingUsd < 5} />
            <Stat label="حجوزات معلقة" value={`$${budget.pendingReservationsUsd.toFixed(2)}`} />
            <Stat label="احتياطي أمان" value={`$${budget.safetyReserveUsd.toFixed(2)}`} />
            {budget.blocked && <p className="col-span-full text-amber-400">⚠ {budget.blockedReason}</p>}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-3">آخر الأعمال</h2>
        {episodes === null && <p className="text-sm text-zinc-400">جاري التحميل...</p>}
        {episodes?.length === 0 && <p className="text-sm text-zinc-400">لا يوجد أعمال حتى الآن.</p>}
        <ul className="flex flex-col gap-2">
          {episodes?.map((ep) => (
            <li key={ep.id} className="flex items-stretch gap-2">
              <Link to={`/episodes/${ep.id}`} className="flex min-w-0 flex-1 items-center justify-between rounded border border-white/10 px-3 py-2 hover:bg-white/5">
                <span className="text-sm">{ep.seed_query ?? ep.id}</span>
                <span className="flex gap-2">
                  <StatusBadge value={ep.stage} />
                  <StatusBadge value={ep.status} />
                </span>
              </Link>
              <button onClick={() => setDeleting(ep)} aria-label={`حذف ${ep.seed_query ?? ep.id}`} className="shrink-0 rounded border border-white/10 px-3 text-xs text-zinc-400 hover:border-red-500/50 hover:text-red-400">
                حذف
              </button>
            </li>
          ))}
        </ul>
      </section>
      {deleting && <DeleteStoryDialog story={deleting} onClose={() => setDeleting(null)} onDeleted={load} />}
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <div className="text-zinc-400">{label}</div>
      <div className={`text-lg font-semibold ${warn ? "text-amber-400" : ""}`}>{value}</div>
    </div>
  );
}
