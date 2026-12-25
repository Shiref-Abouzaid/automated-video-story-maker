import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, subscribeEpisodeEvents, type Episode } from "../api/client";
import StatusBadge from "../components/StatusBadge";

interface Script {
  title: string;
  segments: { canonicalText: string; visualIntent?: string }[];
}

export default function ProjectWorkspace() {
  const { id } = useParams();
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);

  useEffect(() => {
    if (!id) void api.listEpisodes().then(setEpisodes);
  }, [id]);

  if (!id) {
    return (
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold mb-2">كل الحلقات</h2>
        {episodes?.map((ep) => (
          <Link key={ep.id} to={`/episodes/${ep.id}`} className="rounded border border-white/10 px-3 py-2 hover:bg-white/5 flex justify-between">
            <span>{ep.seed_query ?? ep.id}</span>
            <StatusBadge value={ep.stage} />
          </Link>
        ))}
        {episodes?.length === 0 && <p className="text-sm text-zinc-400">لا يوجد حلقات. ابدأ واحدة من لوحة التحكم.</p>}
      </div>
    );
  }
  return <EpisodeDetail id={id} />;
}

function EpisodeDetail({ id }: { id: string }) {
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [events, setEvents] = useState<{ stage: string; type: string; message: string; progressPct?: number; data?: Record<string, unknown> }[]>([]);
  const [scenes, setScenes] = useState<unknown[]>([]);
  const [files, setFiles] = useState<{ path: string; url: string; sizeBytes: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [scopeAspect, setScopeAspect] = useState<"16:9" | "9:16" | "">("");
  const [completingScope, setCompletingScope] = useState(false);
  const [resumingExport, setResumingExport] = useState(false);
  const [resumeExportNotice, setResumeExportNotice] = useState<{ kind: "confirmation" | "error"; message: string; confirmationUrl?: string } | null>(null);

  async function load() {
    try {
      const [ep, sc, fl] = await Promise.all([api.getEpisode(id), api.scenes(id), api.episodeFiles(id)]);
      setEpisode(ep);
      setScenes(sc);
      setFiles(fl);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  }

  useEffect(() => {
    void load();
    const unsubscribe = subscribeEpisodeEvents(id, (e) => {
      setEvents((prev) => [...prev, e]);
      void load();
    });
    return unsubscribe;
  }, [id]);

  async function onApprove() {
    setApproving(true);
    try {
      await api.approveEpisode(id);
      await load();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setApproving(false);
    }
  }

  async function onCompleteScope() {
    if (!scopeAspect) return;
    setCompletingScope(true);
    try {
      await api.completeScope(id, { aspectRatio: scopeAspect });
      await load();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setCompletingScope(false);
    }
  }

  async function onResumeExport() {
    if (resumingExport) return; // guards against a double click starting a second concurrent request
    setResumingExport(true);
    setResumeExportNotice(null);
    try {
      // This only re-enters the EDIT/EXPORT stages — it reuses the saved narration, assets,
      // and timeline, and never restarts research or paid TTS. Whether a real InVideo
      // confirmation is still pending, or the export actually resumes, is reported
      // asynchronously via the progress log below (an in-flight job keeps its own real
      // status, so this never starts a duplicate submission).
      await api.resumeExport(id);
      await load();
    } catch (err) {
      const raw = String(err instanceof Error ? err.message : err);
      try {
        const parsed = JSON.parse(raw.slice(raw.indexOf("{"))) as { message?: string };
        setResumeExportNotice({ kind: "error", message: parsed.message ?? raw });
      } catch {
        setResumeExportNotice({ kind: "error", message: raw });
      }
    } finally {
      setResumingExport(false);
    }
  }

  if (!episode) return <p className="text-sm text-zinc-400">جاري التحميل...</p>;
  const script: Script | null = episode.script_json ? JSON.parse(episode.script_json) : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{episode.seed_query ?? episode.id}</h2>
        <div className="flex gap-2">
          <StatusBadge value={episode.stage} />
          <StatusBadge value={episode.status} />
        </div>
      </div>

      <p className="text-xs text-zinc-400">
        {episode.aspect_ratio
          ? `مقاس ${episode.aspect_ratio} (${episode.aspect_ratio === "16:9" ? "1920×1080" : "1080×1920"}) — مدة مستهدفة ${episode.target_seconds} ثانية${episode.shorts_count > 0 ? ` — ${episode.shorts_count} Shorts إضافية` : ""}`
          : "⚠ مشروع قديم ناقصه اختيار المقاس"}
      </p>

      {!episode.aspect_ratio && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-sm mb-3">المشروع ده اتعمل قبل ما يبقى اختيار المقاس إلزامي. لازم تحدده قبل ما الإنتاج يكمل.</p>
          <div className="flex gap-2 items-center">
            <select value={scopeAspect} onChange={(e) => setScopeAspect(e.target.value as "16:9" | "9:16" | "")} className="rounded border border-white/15 bg-black/30 px-2 py-1.5 text-sm">
              <option value="">اختر المقاس...</option>
              <option value="16:9">16:9 أفقي (يوتيوب)</option>
              <option value="9:16">9:16 رأسي (ريلز/شورتس)</option>
            </select>
            <button onClick={onCompleteScope} disabled={!scopeAspect || completingScope} className="rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-50">
              {completingScope ? "جاري الحفظ..." : "تأكيد واستكمال الإنتاج"}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-sm text-red-400">{error}</p>}

      {episode.stage === "AWAITING_SCRIPT_APPROVAL" && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-sm mb-3">النص جاهز للمراجعة. مفيش صوت أو مواد مدفوعة هتتعمل غير بعد الموافقة.</p>
          <button onClick={onApprove} disabled={approving} className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium disabled:opacity-50">
            {approving ? "جاري التنفيذ..." : "موافق، نفّذ الفيديو"}
          </button>
        </div>
      )}

      {(["EDIT", "QC", "EXPORT", "SHORTS"].includes(episode.stage) && ["paused_review", "failed"].includes(episode.status)) && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-sm mb-3">
            مرحلة التصدير وقفت ({episode.stage}). الاستكمال بيستخدم نفس الصوت والمواد والتايملاين المحفوظين — مفيش إعادة توليد
            للقصة أو الصوت المدفوع، ولو في عملية تصدير شغالة فعلاً عند InVideo هيتفحص وضعها الحقيقي الأول بدل ما يبعت طلب تاني.
          </p>
          <button onClick={() => void onResumeExport()} disabled={resumingExport} className="rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-50">
            {resumingExport ? "جاري الاستكمال..." : "استكمال التصدير"}
          </button>
          {resumeExportNotice && (
            <p className={`mt-3 text-sm ${resumeExportNotice.kind === "error" ? "text-red-400" : "text-amber-300"}`}>
              {resumeExportNotice.message}
              {resumeExportNotice.confirmationUrl && (
                <>
                  {" "}
                  <a href={resumeExportNotice.confirmationUrl} target="_blank" rel="noreferrer" className="underline">
                    فتح رابط التأكيد
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      )}

      {episode.status === "paused_budget" && (
        <div className="rounded border border-red-500/40 bg-red-500/10 p-4 text-sm">
          ⏸ الإنتاج متوقف مؤقتًا: تجاوز الميزانية المتاحة. راجع صفحة الاتصالات والإعدادات.
        </div>
      )}
      {episode.status === "needs_reauth" && (
        <div className="rounded border border-red-500/40 bg-red-500/10 p-4 text-sm">
          🔑 محتاج إعادة تفويض لخدمة خارجية. راجع صفحة الاتصالات والإعدادات.
        </div>
      )}

      {script && (
        <section className="rounded-lg border border-white/10 p-5">
          <h3 className="text-sm font-semibold mb-2">{script.title}</h3>
          <ol className="flex flex-col gap-2">
            {script.segments.map((seg, i) => (
              <li key={i} className="text-sm border-r-2 border-violet-600 pr-3">
                {seg.canonicalText}
                {seg.visualIntent && <div className="text-xs text-zinc-500 mt-0.5">مشهد: {seg.visualIntent}</div>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {scenes.length > 0 && (
        <section className="rounded-lg border border-white/10 p-5">
          <h3 className="text-sm font-semibold mb-2">المشاهد ({scenes.length})</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {scenes.map((s) => {
              const scene = s as { id: string; segment_index: number; status: string; flag_reason: string | null };
              return (
                <li key={scene.id} className="flex justify-between">
                  <span>مشهد {scene.segment_index + 1}</span>
                  <span className={scene.status === "flagged" ? "text-amber-400" : "text-zinc-400"}>
                    {scene.flag_reason ?? scene.status}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="rounded-lg border border-white/10 p-5">
        <h3 className="text-sm font-semibold mb-2">سجل التقدم</h3>
        <ul className="flex flex-col gap-1 text-sm max-h-80 overflow-y-auto">
          {events.map((e, i) => {
            const confirmationUrl = typeof e.data?.confirmationUrl === "string" ? e.data.confirmationUrl : undefined;
            return (
              <li key={i} className={e.type === "error" ? "text-red-400" : e.type === "needs_confirmation" || e.type === "needs_review" ? "text-amber-400" : "text-zinc-300"}>
                [{e.stage}] {e.message}
                {confirmationUrl && (
                  <>
                    {" "}
                    <a href={confirmationUrl} target="_blank" rel="noreferrer" className="underline">
                      فتح رابط التأكيد
                    </a>
                  </>
                )}
              </li>
            );
          })}
          {events.length === 0 && <li className="text-zinc-500">لسه مفيش أحداث.</li>}
        </ul>
      </section>

      {files.some((f) => f.path.endsWith(".mp4")) && (
        <section className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-5">
          <h3 className="text-sm font-semibold mb-2">الفيديو النهائي المُتحقق منه</h3>
          <ul className="flex flex-col gap-2 text-sm">
            {files
              .filter((f) => f.path.endsWith(".mp4"))
              .map((f) => (
                <li key={f.path} className="flex items-center justify-between gap-3">
                  <video controls src={f.url} className="max-h-48 rounded border border-white/10" />
                  <a href={f.url} target="_blank" rel="noreferrer" className="rounded border border-white/15 px-3 py-1.5 hover:bg-white/5 whitespace-nowrap">
                    تحميل ({(f.sizeBytes / 1024).toFixed(0)} KB)
                  </a>
                </li>
              ))}
          </ul>
        </section>
      )}

      <div className="flex gap-2">
        {(episode.status === "failed" || episode.status === "paused_budget" || episode.status === "needs_reauth") && (
          <button onClick={() => void api.resumeEpisode(id).then(load)} className="rounded border border-white/15 px-4 py-2 text-sm hover:bg-white/5">
            استئناف
          </button>
        )}
        {episode.status === "active" && (
          <button onClick={() => void api.cancelEpisode(id).then(load)} className="rounded border border-red-500/40 px-4 py-2 text-sm text-red-400 hover:bg-red-500/10">
            إلغاء
          </button>
        )}
      </div>
    </div>
  );
}
