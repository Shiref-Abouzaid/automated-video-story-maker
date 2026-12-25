import { useEffect, useState } from "react";
import { api, type Episode } from "../api/client";

export default function ReviewExports() {
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [files, setFiles] = useState<{ path: string; url: string; sizeBytes: number }[]>([]);

  useEffect(() => {
    void api.readyEpisodes().then(setEpisodes);
  }, []);

  useEffect(() => {
    if (selected) void api.episodeFiles(selected).then(setFiles);
  }, [selected]);

  const videos = files.filter((f) => f.path.startsWith("exports/") && f.path.endsWith(".mp4"));
  const audio = files.find((f) => f.path.endsWith(".mp3") || f.path.endsWith(".wav"));

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">المراجعة والتصدير</h2>
      {episodes === null && <p className="text-sm text-zinc-400">جاري التحميل...</p>}
      {episodes?.length === 0 && <p className="text-sm text-zinc-400">مفيش حلقات جاهزة لسه.</p>}
      <div className="flex gap-2 flex-wrap">
        {episodes?.map((ep) => (
          <button
            key={ep.id}
            onClick={() => setSelected(ep.id)}
            className={`rounded border px-3 py-1.5 text-sm ${selected === ep.id ? "border-violet-500 bg-violet-600/20" : "border-white/15 hover:bg-white/5"}`}
          >
            {ep.seed_query ?? ep.id}
          </button>
        ))}
      </div>

      {selected && (
        <section className="rounded-lg border border-white/10 p-5">
          <h3 className="text-sm font-semibold mb-3">الملفات المتاحة محليًا</h3>
          {videos.map((v) => (
            <video key={v.url} controls src={v.url} className="max-h-96 mb-3 rounded border border-white/10" />
          ))}
          {audio && (
            <audio controls src={audio.url} className="w-full mb-3">
              متصفحك مابيدعمش تشغيل الصوت.
            </audio>
          )}
          <ul className="text-sm flex flex-col gap-1">
            {files.map((f) => (
              <li key={f.path} className="flex justify-between">
                <a href={f.url} target="_blank" rel="noreferrer" className="hover:underline">
                  {f.path}
                </a>
                <span className="text-zinc-500">{(f.sizeBytes / 1024).toFixed(0)} KB</span>
              </li>
            ))}
            {files.length === 0 && <li className="text-zinc-500">مفيش ملفات متاحة لسه.</li>}
          </ul>
        </section>
      )}
    </div>
  );
}
