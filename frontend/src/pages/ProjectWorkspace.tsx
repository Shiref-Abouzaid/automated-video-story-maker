import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, subscribeEpisodeEvents, type Episode, type Scene, type VoiceTake } from "../api/client";
import PronunciationNotes from "../components/PronunciationNotes";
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
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [files, setFiles] = useState<{ path: string; url: string; sizeBytes: number }[]>([]);
  const [credits, setCredits] = useState("");
  const [take, setTake] = useState<VoiceTake | null>(null);
  const [currentModel, setCurrentModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [scopeAspect, setScopeAspect] = useState<"16:9" | "9:16" | "">("");
  const [completingScope, setCompletingScope] = useState(false);

  async function load() {
    try {
      const [ep, sc, fl, cr, vt] = await Promise.all([api.getEpisode(id), api.scenes(id), api.episodeFiles(id), api.episodeCredits(id), api.voiceTake(id)]);
      setEpisode(ep);
      setScenes(sc);
      setFiles(fl);
      setCredits(cr.text);
      setTake(vt.take);
      setCurrentModel(vt.currentModel);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  }

  useEffect(() => {
    void load();
    // Events arrive in bursts (the full log on connect), so refresh once per burst.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeEpisodeEvents(
      id,
      (e) => {
        setEvents((prev) => [...prev, e]);
        clearTimeout(timer);
        timer = setTimeout(() => void load(), 300);
      },
      () => setEvents([])
    );
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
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

  async function act(call: () => Promise<unknown>) {
    setError(null);
    try {
      await call();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
    await load();
  }

  if (!episode) return <p className="text-sm text-zinc-400">جاري التحميل...</p>;
  const script: Script | null = episode.script_json ? JSON.parse(episode.script_json) : null;

  const problem = episode.error_json ? (JSON.parse(episode.error_json) as { message?: string }).message : undefined;
  const exports = files.filter((f) => f.path.startsWith("exports/") && f.path.endsWith(".mp4"));

  const hasVoice = scenes.length > 0 && scenes[0]!.start_ms !== null;
  const oldVoice = hasVoice && take?.modelId !== currentModel;

  function onRegenerateVoice() {
    const chars = scenes.reduce((n, s) => n + s.canonical_text.length + 1, 0);
    if (window.confirm(`هيتسجل صوت جديد لنفس النص، وهيتخصم حوالي ${chars} حرف من رصيد ElevenLabs. اللقطات والتسجيل القديم هيفضلوا محفوظين. نكمل؟`)) void act(() => api.regenerateVoice(id));
  }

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

      {(episode.status === "paused_review" || episode.status === "failed") && episode.aspect_ratio && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-sm mb-3 break-words">{problem ?? "الإنتاج وقف."}</p>
          <button onClick={() => void act(() => api.resumeEpisode(id))} className="rounded bg-violet-600 px-4 py-2 text-sm font-medium">
            استكمال
          </button>
          <p className="mt-2 text-xs text-zinc-400">الاستكمال بيستخدم الصوت واللقطات المحفوظين، ومش بيولّد صوت جديد لنفس النص.</p>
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

      {hasVoice && (
        <div className={`flex flex-wrap items-center justify-between gap-3 rounded border p-4 text-sm ${oldVoice ? "border-amber-500/40 bg-amber-500/10" : "border-white/10"}`}>
          <p>{oldVoice ? `الصوت ده متسجل بموديل قديم (${take?.modelId ?? "قبل eleven_v4"})، ومش هيبقى زي صوتك في موقع ElevenLabs.` : `الصوت: ${take?.modelId}`}</p>
          <button disabled={episode.status === "active"} onClick={onRegenerateVoice} className={`rounded px-4 py-2 disabled:opacity-40 ${oldVoice ? "bg-violet-600 font-medium" : "border border-white/15 hover:bg-white/5"}`}>
            ولّد الصوت من جديد
          </button>
        </div>
      )}

      {exports.length > 0 && (
        <section className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-5">
          <h3 className="text-sm font-semibold mb-3">الفيديو</h3>
          <div className="flex flex-wrap gap-4">
            {exports.map((f) => (
              <div key={f.url} className="flex flex-col gap-2">
                <video controls src={f.url} className="max-h-96 rounded border border-white/10" />
                <a href={f.url} download className="rounded border border-white/15 px-3 py-1.5 text-center text-sm hover:bg-white/5">
                  تحميل ({(f.sizeBytes / 1024 / 1024).toFixed(1)} MB)
                </a>
              </div>
            ))}
          </div>
          {credits && (
            <div className="mt-4">
              <p className="text-xs text-zinc-400 mb-1">حط السطور دي في وصف الفيديو:</p>
              <pre className="whitespace-pre-wrap break-all rounded bg-black/30 p-3 text-xs" dir="ltr">{credits}</pre>
            </div>
          )}
        </section>
      )}

      {hasVoice && <PronunciationNotes hint="بعد ما تضيف الكلمة، دوس «ولّد الصوت من جديد» عشان تتطبق على الحلقة دي. الحلقات الجاية هتاخدها لوحدها." />}

      {scenes.length > 0 && (
        <section className="rounded-lg border border-white/10 p-5">
          <h3 className="text-sm font-semibold mb-3">المشاهد ({scenes.length})</h3>
          <ul className="flex flex-col gap-4">
            {scenes.map((scene) => (
              <SceneRow key={scene.id} scene={scene} busy={episode.status === "active"} onReplace={(query) => act(() => api.replaceScene(id, scene.id, query))} />
            ))}
          </ul>
          {scenes[0]?.start_ms !== null && (
            <p className="mt-2 text-xs text-zinc-500 break-words" dir="ltr">
              {take ? `ElevenLabs · ${take.modelId} · ${take.voiceId} · ${JSON.stringify(take.voiceSettings)}` : "ElevenLabs settings were not recorded for this take"}
            </p>
          )}
        </section>
      )}

      <section className="rounded-lg border border-white/10 p-5">
        <h3 className="text-sm font-semibold mb-2">سجل التقدم</h3>
        <ul className="flex flex-col gap-1 text-sm max-h-80 overflow-y-auto">
          {events.map((e, i) => (
            <li key={i} className={e.type === "error" ? "text-red-400" : e.type === "needs_review" ? "text-amber-400" : "text-zinc-300"}>
              {e.message}
            </li>
          ))}
          {events.length === 0 && <li className="text-zinc-500">لسه مفيش أحداث.</li>}
        </ul>
      </section>

      <div className="flex gap-2">
        {(episode.status === "paused_budget" || episode.status === "needs_reauth") && (
          <button onClick={() => void act(() => api.resumeEpisode(id))} className="rounded border border-white/15 px-4 py-2 text-sm hover:bg-white/5">
            استئناف
          </button>
        )}
        {episode.status === "active" && (
          <button onClick={() => void act(() => api.cancelEpisode(id))} className="rounded border border-red-500/40 px-4 py-2 text-sm text-red-400 hover:bg-red-500/10">
            إلغاء
          </button>
        )}
      </div>
    </div>
  );
}

function SceneRow({ scene, busy, onReplace }: { scene: Scene; busy: boolean; onReplace: (query: string) => Promise<void> }) {
  const [query, setQuery] = useState("");
  const seconds = scene.start_ms !== null && scene.end_ms !== null ? ((scene.end_ms - scene.start_ms) / 1000).toFixed(1) : null;
  return (
    <li className="flex flex-wrap gap-4">
      {scene.clipUrl ? (
        <video key={scene.clipUrl} controls muted preload="metadata" src={scene.clipUrl} className="h-28 w-48 rounded border border-white/10 bg-black object-contain" />
      ) : (
        <div className="flex h-28 w-48 items-center justify-center rounded border border-dashed border-white/20 text-xs text-zinc-500">لسه مفيش لقطة</div>
      )}
      <div className="flex min-w-60 flex-1 flex-col gap-2 text-sm">
        <p>
          <span className="text-zinc-500">
            {scene.segment_index + 1}
            {seconds ? ` · ${seconds} ث` : ""}{" "}
          </span>
          {scene.canonical_text}
        </p>
        {scene.start_ms !== null && scene.speech_text !== scene.canonical_text && <p className="text-xs text-violet-300">اتقرا كده: {scene.speech_text}</p>}
        {scene.flag_reason && <p className="text-xs text-amber-400 break-words">{scene.flag_reason}</p>}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void onReplace(query).then(() => setQuery(""));
          }}
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="ltr"
            aria-label={`كلمة بحث لمشهد ${scene.segment_index + 1}`}
            placeholder="prison cell"
            className="w-40 rounded border border-white/15 bg-black/30 px-2 py-1 text-xs"
          />
          <button type="submit" disabled={busy} className="rounded border border-white/15 px-3 py-1 text-xs hover:bg-white/5 disabled:opacity-40">
            بدّل اللقطة
          </button>
        </form>
      </div>
    </li>
  );
}
