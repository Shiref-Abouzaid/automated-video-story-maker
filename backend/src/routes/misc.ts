import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { getDb } from "../db/client.js";
import { newId, nowIso } from "../util/ids.js";
import * as youtube from "../providers/youtube.js";
import * as elevenlabs from "../providers/elevenlabs.js";
import { listNotes, toSpeech } from "../workflow/speechText.js";
import { env } from "../config/env.js";
import { listEpisodes } from "../db/repo.js";
import { buildCreditsSection } from "../workflow/credits.js";

const PronunciationBody = z.object({
  word: z.string().trim().min(1).max(40).regex(/^\S+$/, "كلمة واحدة بس"),
  alias: z.string().trim().max(40).regex(/^\S*$/, "كلمة واحدة بس").default(""),
  notes: z.string().trim().max(300).default(""),
}).refine((b) => b.alias || b.notes, "اكتب وصف للمشكلة أو طريقة الكتابة");

const TryBody = z.object({ text: z.string().trim().min(1).max(200), speak: z.boolean().default(false) });

export default async function miscRoutes(app: FastifyInstance) {
  const db = getDb();

  app.get("/api/pronunciation", async () => listNotes(db));

  // Switched off rather than erased, so old takes can still be explained.
  app.delete<{ Params: { id: string } }>("/api/pronunciation/:id", async (req, reply) => {
    db.prepare("UPDATE pronunciation_dictionary SET active = 0 WHERE id = ?").run(req.params.id);
    return reply.code(204).send();
  });

  /** Shows how a sentence would be read; with `speak`, also records it, which spends voice credits. */
  app.post("/api/pronunciation/try", async (req, reply) => {
    const { text, speak } = TryBody.parse(req.body);
    const { spoken, unresolved } = await toSpeech(db, [text]);
    if (!speak) return { spoken: spoken[0], unresolved, audio: null };
    if (!elevenlabs.isConfigured()) return reply.code(409).send({ error: "not_configured", message: "مفاتيح ElevenLabs مش موجودة" });
    const take = await elevenlabs.generateSpeechWithTiming(spoken[0]!, join(env.DATA_DIR, "voice-check"), "try");
    return { spoken: spoken[0], unresolved, audio: `data:audio/mpeg;base64,${readFileSync(take.localPath).toString("base64")}` };
  });

  app.post("/api/pronunciation", async (req, reply) => {
    const body = PronunciationBody.parse(req.body);
    const id = newId("pron");
    db.prepare(
      `INSERT INTO pronunciation_dictionary (id, word, alias, notes, version, active, created_at) VALUES (?, ?, ?, ?, 1, 1, ?)`
    ).run(id, body.word, body.alias, body.notes || null, nowIso());
    return reply.code(201).send({ id });
  });

  app.get<{ Params: { id: string } }>("/api/episodes/:id/scenes", async (req) =>
    (
      db
        .prepare(
          `SELECT s.id, s.segment_index, s.canonical_text, s.speech_text, s.visual_intent, s.search_terms_json, s.start_ms, s.end_ms, s.status, s.flag_reason,
                  a.provider, a.kind, a.creator, a.local_path, a.source_page_url
           FROM scenes s LEFT JOIN assets a ON a.id = s.asset_id WHERE s.episode_id = ? ORDER BY s.segment_index ASC`
        )
        .all(req.params.id) as { local_path: string | null }[]
    ).map(({ local_path, ...scene }) => ({
      ...scene,
      clipUrl: local_path && existsSync(local_path) ? `/files/${req.params.id}/assets/${encodeURIComponent(basename(local_path))}` : null,
    }))
  );

  app.get<{ Params: { id: string } }>("/api/episodes/:id/claims", async (req) =>
    db.prepare("SELECT * FROM research_claims WHERE episode_id = ? ORDER BY created_at ASC").all(req.params.id)
  );

  app.get<{ Params: { id: string } }>("/api/episodes/:id/provider-requests", async (req) =>
    db.prepare("SELECT * FROM provider_requests WHERE episode_id = ? ORDER BY created_at DESC").all(req.params.id)
  );

  app.get<{ Params: { id: string } }>("/api/episodes/:id/credits", async (req) => ({
    text: buildCreditsSection(db, req.params.id),
  }));

  app.get("/api/discovery/search", async (req) => {
    const q = (req.query as { q?: string }).q ?? "";
    if (!q.trim()) return { results: [], fixture: false };
    const { results: videos, fixture: f1 } = await youtube.searchCandidates(q, 12);
    const { results: stats, fixture: f2 } = await youtube.getVideoStats(videos.map((v) => v.videoId));
    const byId = new Map(stats.map((s) => [s.videoId, s]));
    const results = videos.map((v) => {
      const s = byId.get(v.videoId);
      return {
        videoId: v.videoId,
        title: v.title,
        channelTitle: v.channelTitle,
        publishedAt: v.publishedAt,
        viewCount: s?.viewCount ?? null, // never fabricated — null means YouTube did not report it
        url: `https://www.youtube.com/watch?v=${v.videoId}`,
      };
    });
    return { results, fixture: f1 || f2 };
  });

  app.get<{ Params: { id: string } }>("/api/episodes/:id/files", async (req) => {
    const base = join(env.DATA_DIR, "episodes", req.params.id);
    function walk(dir: string, prefix: string): { path: string; url: string; sizeBytes: number }[] {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return [];
      }
      return entries.filter((name) => !(prefix === "" && (name === "render" || name === "publish"))).flatMap((name) => {
        const full = join(dir, name);
        const rel = `${prefix}/${name}`;
        const st = statSync(full);
        if (st.isDirectory()) return walk(full, rel);
        return [{ path: rel, url: `/files/${req.params.id}${rel}`, sizeBytes: st.size }];
      });
    }
    const episodeFiles = walk(base, "");

    // The final exported MP4(s) live under DATA_DIR/exports, not under this episode's own
    // folder — surface them too so a verified export is actually reachable from the UI.
    const exportsDir = join(env.DATA_DIR, "exports");
    let exportFiles: { path: string; url: string; sizeBytes: number }[] = [];
    try {
      exportFiles = readdirSync(exportsDir)
        .filter((name) => name.startsWith(`${req.params.id}-`))
        .map((name) => ({ path: `exports/${name}`, url: `/exports/${name}?v=${Math.round(statSync(join(exportsDir, name)).mtimeMs)}`, sizeBytes: statSync(join(exportsDir, name)).size }));
    } catch {
      // no exports directory yet
    }
    return [...episodeFiles, ...exportFiles];
  });

  app.get("/api/episodes-ready", async () => listEpisodes(db).filter((e) => e.status === "ready"));

  app.get("/health", async () => ({ ok: true }));
}
