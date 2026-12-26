import { useEffect, useState } from "react";
import { api, type PublishKit } from "../api/client";

const BUTTON = "rounded border border-white/15 px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40";

function CopyButton({ text, label = "نسخ" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={BUTTON}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? "اتنسخ ✓" : label}
    </button>
  );
}

/** What to paste into YouTube: title, description, tags and a thumbnail to download. */
export default function PublishKitPanel({ episodeId, refreshKey }: { episodeId: string; refreshKey: number }) {
  const [kit, setKit] = useState<PublishKit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => void api.publishKit(episodeId).then((r) => setKit(r.kit), () => undefined), 400);
    return () => clearTimeout(timer);
  }, [episodeId, refreshKey]);

  async function run(call: () => Promise<{ kit: PublishKit }>) {
    setBusy(true);
    setError(null);
    try {
      setKit((await call()).kit);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border border-white/10 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">جاهز للنشر على يوتيوب</h3>
        <button disabled={busy} onClick={() => void run(() => api.makePublishKit(episodeId))} className={kit ? BUTTON : "rounded bg-violet-600 px-4 py-2 text-sm font-medium disabled:opacity-40"}>
          {busy ? "ثواني..." : kit ? "اعمل أفكار جديدة" : "اعمل العنوان والوصف والثمبنيل"}
        </button>
      </div>
      {error && <p className="mb-3 text-sm text-red-400 break-words">{error}</p>}
      {kit && (
        <div className="flex flex-col gap-6">
          <ul className="flex flex-wrap gap-5">
            {kit.thumbnails.map((t, i) => (
              <ThumbnailCard key={i} thumbnail={t} index={i} busy={busy} onChange={(change) => run(() => api.redrawThumbnail(episodeId, i, change))} />
            ))}
          </ul>
          <div>
            <h4 className="mb-2 text-xs text-zinc-400">العنوان</h4>
            <ul className="flex flex-col gap-2">
              {kit.titles.map((title) => (
                <li key={title} className="flex items-center justify-between gap-3 text-sm">
                  <span>{title}</span>
                  <CopyButton text={title} />
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs text-zinc-400">الوصف (فيه مصادر اللقطات)</h4>
              <CopyButton text={kit.description} />
            </div>
            <pre dir="auto" className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded bg-black/30 p-3 font-sans text-sm leading-7">{kit.description}</pre>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs text-zinc-400">التاجز</h4>
              <CopyButton text={kit.tags.join(",")} />
            </div>
            <p className="text-sm leading-7 text-zinc-300">{kit.tags.join("، ")}</p>
          </div>
        </div>
      )}
    </section>
  );
}

function ThumbnailCard({ thumbnail, index, busy, onChange }: {
  thumbnail: PublishKit["thumbnails"][number];
  index: number;
  busy: boolean;
  onChange: (change: { headline?: string; position?: "top" | "bottom"; nextPicture?: boolean }) => Promise<void>;
}) {
  const [headline, setHeadline] = useState(thumbnail.headline);
  useEffect(() => setHeadline(thumbnail.headline), [thumbnail.headline]);
  return (
    <li className="flex w-60 flex-col gap-2">
      <img src={thumbnail.url} alt={`ثمبنيل ${index + 1}: ${thumbnail.headline}`} className={`w-full rounded border border-white/10 ${busy ? "opacity-50" : ""}`} />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void onChange({ headline });
        }}
      >
        <input value={headline} maxLength={40} onChange={(e) => setHeadline(e.target.value)} aria-label={`كلام الثمبنيل ${index + 1}`} className="min-w-0 flex-1 rounded border border-white/15 bg-black/30 px-2 py-1.5 text-xs" />
        <button type="submit" disabled={busy || !headline.trim() || headline === thumbnail.headline} className={BUTTON}>غيّر</button>
      </form>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className={BUTTON} onClick={() => void onChange({ nextPicture: true })}>صورة تانية</button>
        <button disabled={busy} className={BUTTON} onClick={() => void onChange({ position: thumbnail.position === "top" ? "bottom" : "top" })}>الكلام {thumbnail.position === "top" ? "تحت" : "فوق"}</button>
        <a href={thumbnail.url} download={`thumbnail-${index + 1}.jpg`} className={BUTTON}>تحميل</a>
      </div>
    </li>
  );
}
