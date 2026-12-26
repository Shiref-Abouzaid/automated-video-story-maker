import { useEffect, useState } from "react";
import { api, type ConnectionsResponse, type StockTestSearchResult } from "../api/client";
import PronunciationNotes from "../components/PronunciationNotes";
import StatusBadge from "../components/StatusBadge";

const PROVIDER_LABELS: Record<string, string> = {
  gemini: "Gemini (بحث وكتابة)",
  youtube: "YouTube Data API",
  elevenlabs: "ElevenLabs (الصوت)",
  pixabay: "Pixabay (لقطات فيديو)",
  coverr: "Coverr (لقطات فيديو)",
};

const STOCK_TEST_PROVIDERS = ["pixabay", "coverr"] as const;

export default function Connections() {
  const [connections, setConnections] = useState<ConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [stockTests, setStockTests] = useState<Record<string, StockTestSearchResult | { error: string } | undefined>>({});
  const [stockTesting, setStockTesting] = useState<Record<string, boolean>>({});

  async function runStockTest(provider: "pixabay" | "coverr") {
    setStockTesting((s) => ({ ...s, [provider]: true }));
    try {
      const result = provider === "pixabay" ? await api.testPixabaySearch() : await api.testCoverrSearch();
      setStockTests((s) => ({ ...s, [provider]: result }));
    } catch (err) {
      setStockTests((s) => ({ ...s, [provider]: { error: String(err instanceof Error ? err.message : err) } }));
    } finally {
      setStockTesting((s) => ({ ...s, [provider]: false }));
    }
  }

  async function refresh() {
    setLoading(true);
    try {
      setConnections(await api.connections());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">الاتصالات والإعدادات</h2>
        <button onClick={refresh} disabled={loading} className="rounded border border-white/15 px-3 py-1.5 text-sm hover:bg-white/5">
          {loading ? "جاري الفحص..." : "إعادة فحص الاتصالات"}
        </button>
      </div>

      <div className="grid gap-3">
        {connections &&
          Object.entries(connections).map(([key, status]) => (
            <div key={key} className="rounded-lg border border-white/10 p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{PROVIDER_LABELS[key] ?? key}</span>
                <StatusBadge value={status.state} />
              </div>
              {status.lastError && <p className="mt-1 text-xs text-red-400 break-all">{status.lastError}</p>}
              {status.lastCheckedAt && <p className="mt-1 text-xs text-zinc-500">آخر فحص: {new Date(status.lastCheckedAt).toLocaleString("ar-EG")}</p>}
              {key === "elevenlabs" && Boolean(status.details.voiceName) && (
                <p className="mt-1 text-xs text-zinc-400" dir="ltr">
                  {String(status.details.voiceName)} · {String(status.details.modelId)} · {status.details.voiceSettings ? JSON.stringify(status.details.voiceSettings) : "settings unreadable with this key"}
                </p>
              )}
              {(STOCK_TEST_PROVIDERS as readonly string[]).includes(key) && (
                <div className="mt-3">
                  <button
                    onClick={() => runStockTest(key as "pixabay" | "coverr")}
                    disabled={status.state === "missing" || stockTesting[key]}
                    className="rounded border border-white/15 px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
                  >
                    {stockTesting[key] ? "جاري البحث..." : 'اختبار بحث ("ocean")'}
                  </button>
                  {stockTests[key] && (
                    <div className="mt-2 text-xs text-zinc-400">
                      {"error" in stockTests[key]! ? (
                        <p className="text-red-400">{(stockTests[key] as { error: string }).error}</p>
                      ) : (
                        (() => {
                          const r = stockTests[key] as StockTestSearchResult;
                          return (
                            <div>
                              <p>
                                النتيجة: <span className="font-medium">{r.outcome}</span> — {r.elapsedMs}ms — {r.resultCount} نتيجة
                              </p>
                              {r.detail && <p className="text-amber-400 break-all">{r.detail}</p>}
                              {r.sample && r.sample.length > 0 && (
                                <ul className="mt-1 list-disc ps-4">
                                  {r.sample.map((s) => (
                                    <li key={s.id} className="break-all">
                                      {s.id}
                                      {s.preview ? ` — ${s.preview}` : ""}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          );
                        })()
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        {!connections && <p className="text-sm text-zinc-400">جاري الفحص...</p>}
      </div>

      <PronunciationNotes />
    </div>
  );
}
