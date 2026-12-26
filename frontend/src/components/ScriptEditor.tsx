import { useState } from "react";
import { api } from "../api/client";

const CHARS_PER_SECOND = 13; // the owner's measured speaking pace

/** The approval step: every line can be reworded, removed, moved or added before anything is made. */
export default function ScriptEditor({ episodeId, targetSeconds, initial, onDone }: { episodeId: string; targetSeconds: number; initial: string[]; onDone: () => Promise<void> }) {
  const [lines, setLines] = useState(() => initial.map((text, key) => ({ key, text })));
  const [nextKey, setNextKey] = useState(initial.length);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const texts = lines.map((l) => l.text.trim()).filter(Boolean);
  const dirty = JSON.stringify(texts) !== JSON.stringify(saved);
  const chars = texts.join(" ").length;
  const seconds = Math.round(chars / CHARS_PER_SECOND);

  async function save(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        await api.saveScript(episodeId, texts);
        setSaved(texts);
      }
      if (approve) await api.approveEpisode(episodeId);
      await onDone();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }

  function insertAfter(index: number) {
    setLines((l) => [...l.slice(0, index + 1), { key: nextKey, text: "" }, ...l.slice(index + 1)]);
    setNextKey((k) => k + 1);
  }
  function move(index: number, by: number) {
    setLines((l) => {
      const copy = [...l];
      const [line] = copy.splice(index, 1);
      copy.splice(index + by, 0, line!);
      return copy;
    });
  }

  const small = "rounded border border-white/15 px-2 py-1 text-xs hover:bg-white/5 disabled:opacity-30";
  return (
    <section className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-5">
      <h3 className="text-sm font-semibold mb-1">راجع القصة وعدّلها</h3>
      <p className="text-xs text-zinc-400 mb-4">كل سطر مشهد بلقطة. عدّل زي ما تحب، ومفيش صوت أو لقطات هتتعمل غير لما توافق.</p>
      <ol className="flex flex-col gap-3">
        {lines.map((line, i) => (
          <li key={line.key} className="flex gap-3">
            <span className="w-5 pt-2 text-xs text-zinc-500">{i + 1}</span>
            <div className="flex-1">
              <textarea
                value={line.text}
                onChange={(e) => setLines((l) => l.map((x) => (x.key === line.key ? { ...x, text: e.target.value } : x)))}
                aria-label={`مشهد ${i + 1}`}
                rows={2}
                className="w-full resize-y rounded border border-white/15 bg-black/30 px-3 py-2 text-sm leading-7"
              />
              <div className="mt-1 flex gap-2">
                <button type="button" className={small} disabled={i === 0} onClick={() => move(i, -1)}>لفوق</button>
                <button type="button" className={small} disabled={i === lines.length - 1} onClick={() => move(i, 1)}>لتحت</button>
                <button type="button" className={small} onClick={() => insertAfter(i)}>ضيف سطر بعده</button>
                <button type="button" className={small} disabled={lines.length === 1} onClick={() => setLines((l) => l.filter((x) => x.key !== line.key))}>امسح</button>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button onClick={() => void save(true)} disabled={busy || texts.length === 0} className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium disabled:opacity-50">
          {busy ? "ثواني..." : "موافق، نفّذ الفيديو"}
        </button>
        <button onClick={() => void save(false)} disabled={busy || !dirty || texts.length === 0} className="rounded border border-white/15 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-40">
          احفظ التعديل بس
        </button>
        <span className={`text-xs ${seconds > targetSeconds * 1.25 ? "text-amber-400" : "text-zinc-400"}`}>
          حوالي {seconds} ثانية (طلبت {targetSeconds}) · {chars} حرف من رصيد الصوت
        </span>
      </div>
      {error && <p className="mt-3 text-sm text-red-400 break-words">{error}</p>}
    </section>
  );
}
