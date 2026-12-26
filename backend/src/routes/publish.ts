import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb } from "../db/client.js";
import { getEpisode } from "../db/repo.js";
import { fullDescription, makeKit, readKit, redrawThumbnail, thumbnailName, type PublishKit } from "../workflow/publish.js";

const RedrawBody = z.object({
  headline: z.string().trim().min(1, "اكتب كلام للثمبنيل").max(40, "الكلام طويل على ثمبنيل").optional(),
  highlight: z.string().max(40).optional(),
  position: z.enum(["top", "bottom"]).optional(),
  nextPicture: z.boolean().optional(),
});

/** Everything to paste into YouTube when publishing by hand. */
export default async function publishRoutes(app: FastifyInstance) {
  const db = getDb();
  const working = new Set<string>();

  const present = (id: string, kit: PublishKit) => ({
    titles: kit.titles,
    description: fullDescription(db, id, kit),
    tags: kit.tags,
    thumbnails: kit.thumbnails.map((t, i) => ({ headline: t.headline, position: t.position, url: `/exports/${thumbnailName(id, i)}?v=${t.version}` })),
  });

  app.get<{ Params: { id: string } }>("/api/episodes/:id/publish-kit", async (req) => {
    const kit = readKit(req.params.id);
    return { kit: kit ? present(req.params.id, kit) : null };
  });

  async function exclusively(id: string, work: () => Promise<PublishKit>) {
    if (working.has(id)) return { code: 409, body: { error: "busy", message: "لسه شغال على اللي قبلها. استنى ثواني" } };
    working.add(id);
    try {
      return { code: 200, body: { kit: present(id, await work()) } };
    } catch (err) {
      return { code: 502, body: { error: "failed", message: String(err instanceof Error ? err.message : err) } };
    } finally {
      working.delete(id);
    }
  }

  app.post<{ Params: { id: string } }>("/api/episodes/:id/publish-kit", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    if (ep.stage !== "READY") return reply.code(409).send({ error: "too_early", message: "استنى لما الفيديو يخلص" });
    const { code, body } = await exclusively(ep.id, () => makeKit(db, ep.id));
    return reply.code(code).send(body);
  });

  app.post<{ Params: { id: string; index: string } }>("/api/episodes/:id/publish-kit/thumbnails/:index", async (req, reply) => {
    if (!getEpisode(db, req.params.id)) return reply.code(404).send({ error: "not_found" });
    const change = RedrawBody.parse(req.body ?? {});
    const { code, body } = await exclusively(req.params.id, () => redrawThumbnail(db, req.params.id, Number(req.params.index), change));
    return reply.code(code).send(body);
  });
}
