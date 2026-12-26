import { useEffect, useState } from "react";
import { api, type PronunciationNote } from "../api/client";

const INPUT = "rounded border border-white/15 bg-black/30 px-3 py-2 text-sm";
const BUTTON = "rounded border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-40";

/** Words the voice gets wrong, each described by meaning, plus a one-sentence trial. */
export default function PronunciationNotes({ hint }: { hint?: string }) {
  const [notes, setNotes] = useState<PronunciationNote[]>([]);
  const [word, setWord] = useState("");
  const [description, setDescription] = useState("");
  const [alias, setAlias] = useState("");
  const [sentence, setSentence] = useState("");
  const [result, setResult] = useState<{ spoken: string; unresolved: boolean; audio: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }
  const load = async () => setNotes(await api.pronunciation());

  useEffect(() => void run(load), []);

  return (
    <section className="rounded-lg border border-white/10 p-5">
      <h3 className="text-sm font-semibold mb-1">كلمات بتتنطق غلط</h3>
      <p className="text-xs text-zinc-400 mb-3">اكتب الكلمة واشرح المشكلة. البرنامج هيفهم معناها من الجملة ويظبط نطقها، والكابشن هيفضل زي ما هو.{hint ? ` ${hint}` : ""}</p>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api.addPronunciation(word, description, alias);
            setWord("");
            setDescription("");
            setAlias("");
            setResult(null);
            await load();
          });
        }}
      >
        <label className="flex w-28 flex-col gap-1 text-xs text-zinc-400">
          الكلمة
          <input required value={word} onChange={(e) => setWord(e.target.value)} placeholder="مية" className={INPUT} />
        </label>
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-zinc-400">
          إيه الغلط، وإمتى؟
          <input required={!alias} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="لو معناها الرقم 100 بتتنطق زي المايّه. لو معناها مايّه نطقها سليم" className={INPUT} />
        </label>
        <label className="flex w-40 flex-col gap-1 text-xs text-zinc-400">
          تتكتب إزاي؟ (اختياري)
          <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="سيبها فاضية" className={INPUT} />
        </label>
        <button type="submit" disabled={busy} className="rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-40">
          إضافة
        </button>
      </form>

      {notes.length > 0 && (
        <ul className="mt-4 flex flex-col divide-y divide-white/10 text-sm">
          {notes.map((n) => (
            <li key={n.id} className="flex items-baseline justify-between gap-3 py-2">
              <span>
                <strong>{n.word}</strong>
                {n.alias && <span className="text-violet-300"> ← {n.alias}</span>}
                {n.notes && <span className="text-zinc-400"> · {n.notes}</span>}
              </span>
              <button disabled={busy} aria-label={`شيل ${n.word}`} onClick={() => void run(async () => { await api.removePronunciation(n.id); await load(); })} className="shrink-0 text-xs text-zinc-400 hover:text-red-400">
                شيل
              </button>
            </li>
          ))}
        </ul>
      )}

      {notes.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input value={sentence} maxLength={200} onChange={(e) => setSentence(e.target.value)} aria-label="جملة للتجربة" placeholder="جرّب جملة: شرب مية بعد مية يوم" className={`${INPUT} min-w-64 flex-1`} />
          <button disabled={busy || !sentence.trim()} onClick={() => void run(async () => setResult(await api.tryPronunciation(sentence, false)))} className={BUTTON}>
            وريني هتتقري إزاي
          </button>
          <button disabled={busy || !sentence.trim()} onClick={() => void run(async () => setResult(await api.tryPronunciation(sentence, true)))} className={BUTTON}>
            سمّعني (≈{sentence.trim().length} حرف من رصيدك)
          </button>
        </div>
      )}
      {result && (
        <div className="mt-3 text-sm">
          <p>{result.spoken}</p>
          {result.unresolved && <p className="text-xs text-amber-400">الملاحظة ماتطبقتش هنا. جرّب تاني أو وضّح الوصف.</p>}
          {result.audio && <audio controls autoPlay src={result.audio} className="mt-2 w-full" />}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-400 break-words">{error}</p>}
    </section>
  );
}
