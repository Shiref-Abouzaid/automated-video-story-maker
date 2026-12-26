import { useEffect, useRef, useState } from "react";
import { api, type Episode } from "../api/client";

/** Asks before deleting. Opens as a real modal: Escape closes it and focus starts on the safe choice. */
export default function DeleteStoryDialog({ story, onClose, onDeleted }: { story: Episode; onClose: () => void; onDeleted: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteEpisode(story.id);
      await onDeleted();
      onClose();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => busy && e.preventDefault()}
      aria-labelledby="delete-title"
      className="m-auto w-[min(28rem,92vw)] rounded-lg border border-white/15 bg-zinc-900 p-6 text-zinc-100 backdrop:bg-black/70"
    >
      <h2 id="delete-title" className="mb-3 text-base font-semibold">تحذف القصة دي؟</h2>
      <p className="mb-3 rounded bg-black/30 p-3 text-sm break-words">{story.seed_query ?? story.id}</p>
      <p className="text-sm leading-7 text-zinc-300">
        هيتمسح النص والصوت واللقطات والفيديو والثمبنيل من جهازك، ومش هينفع ترجّعهم. لو محتاج الفيديو، حمّله الأول.
      </p>
      {story.status === "active" && story.stage !== "AWAITING_SCRIPT_APPROVAL" && (
        <p className="mt-2 text-sm leading-7 text-amber-300">القصة دي شغالة دلوقتي. هوقفها وامسحها، واللي اتصرف عليها من رصيد الصوت مش هيرجع.</p>
      )}
      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
      <div className="mt-5 flex gap-3">
        <button autoFocus disabled={busy} onClick={onClose} className="rounded border border-white/15 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-40">
          لأ، سيبها
        </button>
        <button disabled={busy} onClick={() => void confirm()} className="rounded bg-red-600 px-4 py-2 text-sm font-medium hover:bg-red-500 disabled:opacity-40">
          {busy ? "بيتمسح..." : "احذف نهائي"}
        </button>
      </div>
    </dialog>
  );
}
