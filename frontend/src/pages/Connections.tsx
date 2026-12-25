import { useEffect, useRef, useState } from "react";
import { api, type ConnectionsResponse, type StockTestSearchResult } from "../api/client";
import StatusBadge from "../components/StatusBadge";

const PROVIDER_LABELS: Record<string, string> = {
  gemini: "Gemini (بحث وكتابة ورؤية)",
  youtube: "YouTube Data API",
  elevenlabs: "ElevenLabs (الصوت)",
  pexels: "Pexels (اختياري)",
  pixabay: "Pixabay (مخزون فيديو احتياطي)",
  coverr: "Coverr (مخزون فيديو احتياطي، مجاني)",
  invideo: "InVideo (المونتاج والتصدير)",
};

const STOCK_TEST_PROVIDERS = ["pixabay", "coverr"] as const;

export default function Connections() {
  const [connections, setConnections] = useState<ConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [deviceAuth, setDeviceAuth] = useState<{ verificationUriComplete?: string; verificationUri: string; userCode: string; deviceCode: string; intervalSeconds: number } | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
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
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  async function startInvideoAuth() {
    const start = await api.invideoDeviceStart();
    setDeviceAuth(start);
    setDeviceStatus("pending");
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      const r = await api.invideoDevicePoll(start.deviceCode);
      setDeviceStatus(r.status);
      if (r.status === "authorized" || r.status === "denied" || r.status === "expired") {
        if (pollRef.current) clearInterval(pollRef.current);
        if (r.status === "authorized") void refresh();
      }
    }, start.intervalSeconds * 1000);
  }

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
              {key === "invideo" && (status.state === "unauthorized" || status.state === "missing") && (
                <div className="mt-3">
                  {!deviceAuth ? (
                    <button onClick={startInvideoAuth} className="rounded bg-violet-600 px-3 py-1.5 text-sm">
                      ابدأ تفويض الحساب (device sign-in)
                    </button>
                  ) : (
                    <div className="text-sm">
                      <p>
                        افتح{" "}
                        <a href={deviceAuth.verificationUriComplete ?? deviceAuth.verificationUri} target="_blank" rel="noreferrer" className="text-violet-400 underline">
                          {deviceAuth.verificationUriComplete ?? deviceAuth.verificationUri}
                        </a>{" "}
                        وأدخل الكود: <code className="rounded bg-black/40 px-1.5 py-0.5">{deviceAuth.userCode}</code>
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">الحالة: {deviceStatus}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        {!connections && <p className="text-sm text-zinc-400">جاري الفحص...</p>}
      </div>

      <PronunciationEditor />
    </div>
  );
}

function PronunciationEditor() {
  const [entries, setEntries] = useState<{ id: string; word: string; alias: string; notes: string | null }[]>([]);
  const [word, setWord] = useState("");
  const [alias, setAlias] = useState("");

  async function load() {
    setEntries((await api.pronunciation()) as typeof entries);
  }

  useEffect(() => {
    void load();
  }, []);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!word.trim() || !alias.trim()) return;
    await api.addPronunciation(word, alias);
    setWord("");
    setAlias("");
    void load();
  }

  return (
    <section className="rounded-lg border border-white/10 p-5">
      <h3 className="text-sm font-semibold mb-2">قاموس النطق</h3>
      <p className="text-xs text-zinc-500 mb-3">تعديل لكلمة بعينها فقط — مفيش استبدال تلقائي شامل لحرف "ق" أو أي حرف تاني.</p>
      <form onSubmit={add} className="flex gap-2 mb-3">
        <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="الكلمة الأصلية" className="flex-1 rounded border border-white/15 bg-black/30 px-2 py-1.5 text-sm" />
        <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="بديل النطق" className="flex-1 rounded border border-white/15 bg-black/30 px-2 py-1.5 text-sm" />
        <button type="submit" className="rounded bg-violet-600 px-3 py-1.5 text-sm">إضافة</button>
      </form>
      <ul className="text-sm flex flex-col gap-1">
        {entries.map((e) => (
          <li key={e.id} className="flex justify-between">
            <span>{e.word}</span>
            <span className="text-zinc-400">← {e.alias}</span>
          </li>
        ))}
        {entries.length === 0 && <li className="text-zinc-500">مفيش كلمات مضافة لسه.</li>}
      </ul>
    </section>
  );
}
