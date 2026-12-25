import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";

export default function StoryCandidates() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Awaited<ReturnType<typeof api.discoverySearch>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      setResults(await api.discoverySearch(query));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">اقتراحات الحواديت</h2>
      <p className="text-sm text-zinc-400">
        بحث استكشافي بالاعتماد على YouTube Data API — إشارات مساعدة للاختيار، مش دليل على نجاح الفيديو. المشاهدات اللي ظهرت
        "—" يعني يوتيوب مابعتهاش، مش صفر حقيقي.
      </p>
      <form onSubmit={search} className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="مثال: نجاة بحارة من الضياع في البحر"
          className="flex-1 rounded border border-white/15 bg-black/30 px-3 py-2 text-sm"
        />
        <button type="submit" disabled={loading} className="rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-50">
          {loading ? "جاري البحث..." : "بحث"}
        </button>
      </form>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {results?.fixture && (
        <p className="text-sm text-amber-400">⚠ نتايج تجريبية (FIXTURE) — YOUTUBE_API_KEY مش متظبط.</p>
      )}
      <ul className="flex flex-col gap-2">
        {results?.results.map((r) => (
          <li key={r.videoId} className="rounded border border-white/10 p-3">
            <div className="flex justify-between gap-2">
              <a href={r.url} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline">
                {r.title}
              </a>
              <span className="text-sm text-zinc-400 shrink-0">{r.viewCount === null ? "—" : r.viewCount.toLocaleString()} مشاهدة</span>
            </div>
            <div className="text-xs text-zinc-500 mt-1">
              {r.channelTitle} · {new Date(r.publishedAt).toLocaleDateString("ar-EG")}
            </div>
          </li>
        ))}
      </ul>
      {results && (
        <button
          onClick={() => void navigate("/", { state: { seedQuery: query } })}
          className="self-start rounded border border-white/15 px-4 py-2 text-sm hover:bg-white/5"
        >
          استخدم البحث ده لإنشاء حلقة
        </button>
      )}
    </div>
  );
}
