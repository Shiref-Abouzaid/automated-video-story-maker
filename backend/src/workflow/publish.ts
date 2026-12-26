import type Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../config/env.js";
import { commitReservation, releaseReservation, reserveBudget } from "../budget/ledger.js";
import { getAsset, getEpisode, listScenes } from "../db/repo.js";
import * as gemini from "../providers/gemini.js";
import { ffmpeg, probeMedia } from "../util/ffmpeg.js";
import { buildCreditsSection } from "./credits.js";
import { emitJobEvent } from "./events.js";
import { composeThumbnail, type ThumbnailText } from "./thumbnail.js";
import type { AspectRatio } from "./videoFormat.js";

interface Picture {
  file: string; // inside the episode's publish folder
  credit: string | null;
}

export interface Thumbnail extends ThumbnailText {
  picture: number;
  version: number; // changes the address, so a redrawn picture is never served from cache
}

export interface PublishKit {
  titles: string[]; // best first
  description: string;
  hashtags: string[];
  tags: string[];
  thumbnails: Thumbnail[];
  pictures: Picture[];
}

const folder = (id: string) => resolve(env.DATA_DIR, "episodes", id, "publish");
const kitFile = (id: string) => join(folder(id), "kit.json");

export function readKit(id: string): PublishKit | undefined {
  try {
    return JSON.parse(readFileSync(kitFile(id), "utf8")) as PublishKit;
  } catch {
    return undefined;
  }
}

function saveKit(id: string, kit: PublishKit) {
  writeFileSync(kitFile(id), JSON.stringify(kit), "utf8");
}

/** YouTube's limits: 100 characters for a title, 500 for all tags together, and no < or >. */
export function withinLimits(raw: { titles?: string[]; description?: string; hashtags?: string[]; tags?: string[] }) {
  const clean = (s: string) => s.replace(/[<>]/g, "").trim();
  const unique = (list: string[] | undefined) => [...new Set((list ?? []).map(clean).filter(Boolean))];
  const tags: string[] = [];
  let used = 0;
  for (const tag of unique(raw.tags).map((t) => t.replace(/[#,،]/g, " ").replace(/\s+/g, " ").trim())) {
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + 1; // tags with spaces are counted with quotes
    if (!tag || used + cost > 480) continue;
    tags.push(tag);
    used += cost;
  }
  return {
    titles: unique(raw.titles).map((t) => (t.length <= 100 ? t : t.slice(0, 100).replace(/\s+\S*$/, ""))),
    description: clean(raw.description ?? "").slice(0, 3500),
    hashtags: unique(raw.hashtags).map((h) => `#${h.replace(/^#/, "").replace(/[^\p{L}\p{M}\p{N}_]+/gu, "_")}`).slice(0, 5),
    tags,
  };
}

/** The description as it should be pasted: text, footage credits, then hashtags. */
export function fullDescription(db: Database.Database, id: string, kit: PublishKit): string {
  const credits = buildCreditsSection(db, id);
  const extra = [...new Set(kit.thumbnails.map((t) => kit.pictures[t.picture]?.credit))].filter((c): c is string => Boolean(c) && !credits.includes(c!));
  return [kit.description, [credits, ...extra].filter(Boolean).join("\n"), kit.hashtags.join(" ")].filter(Boolean).join("\n\n");
}

/** Stills from the clips already in the video, at full quality, plus any archive photos in it. */
async function collectPictures(db: Database.Database, id: string): Promise<Picture[]> {
  const pictures: Picture[] = [];
  mkdirSync(folder(id), { recursive: true });
  const perClip = listScenes(db, id).length > 7 ? [0.4] : [0.25, 0.7];
  for (const scene of listScenes(db, id)) {
    const asset = scene.asset_id ? getAsset(db, scene.asset_id) : undefined;
    if (!asset?.local_path || !existsSync(asset.local_path) || pictures.length >= 14) continue;
    const credit = (db.prepare("SELECT creator FROM assets WHERE id = ?").get(asset.id) as { creator: string | null }).creator;
    const seconds = asset.kind === "image" ? 0 : (await probeMedia(asset.local_path)).durationSeconds;
    for (const at of asset.kind === "image" ? [0] : perClip) {
      const file = `p${pictures.length}.jpg`;
      await ffmpeg([...(at > 0 ? ["-ss", (seconds * at).toFixed(2)] : []), "-i", resolve(asset.local_path), "-frames:v", "1", "-update", "1", "-q:v", "2", join(folder(id), file)]);
      if (existsSync(join(folder(id), file))) pictures.push({ file, credit });
    }
  }
  return pictures;
}

const TEXT_LIST = { type: "array", items: { type: "string" } };
const KIT_SCHEMA = {
  type: "object",
  properties: {
    titles: TEXT_LIST,
    description: { type: "string" },
    hashtags: TEXT_LIST,
    tags: TEXT_LIST,
    thumbnails: {
      type: "array",
      items: {
        type: "object",
        properties: { picture: { type: "integer" }, headline: { type: "string" }, highlight: { type: "string" }, position: { type: "string", enum: ["top", "bottom"] } },
        required: ["picture", "headline", "highlight", "position"],
      },
    },
  },
  required: ["titles", "description", "hashtags", "tags", "thumbnails"],
};

/** Title, description, tags and three thumbnails. Pictures come from the video, so only the text costs anything. */
export async function makeKit(db: Database.Database, id: string): Promise<PublishKit> {
  const episode = getEpisode(db, id);
  const aspect = episode?.aspect_ratio;
  if (!episode || !aspect) throw new Error("الحلقة مش موجودة أو ناقصها المقاس");
  if (!gemini.isConfigured()) throw new Error("محتاج مفتاح Gemini عشان يكتب العنوان والوصف");
  const pictures = await collectPictures(db, id);
  if (pictures.length === 0) throw new Error("مفيش لقطات محفوظة نعمل منها ثمبنيل");

  const small = await Promise.all(
    pictures.map(async (p, i) => {
      const preview = join(folder(id), `s${i}.jpg`);
      await ffmpeg(["-i", join(folder(id), p.file), "-vf", "scale=480:480:force_original_aspect_ratio=decrease", "-frames:v", "1", "-update", "1", "-q:v", "5", preview]);
      return { label: `صورة ${i + 1}`, mimeType: "image/jpeg", data: readFileSync(preview).toString("base64") };
    })
  );
  const vertical = aspect === "9:16";
  const prompt =
    `إنت مسؤول النشر في قناة يوتيوب مصرية اسمها "كان يا مكان"، بتحكي قصص حقيقية بالعامية. دي قصة ${vertical ? "Short رأسي" : "فيديو أفقي"}:\n"""\n` +
    listScenes(db, id).map((s) => s.canonical_text).join("\n") +
    `\n"""\nالموضوع: ${episode.seed_query ?? ""}\nوالصور المرقمة لقطات من الفيديو نفسه.\n\nاكتب بالعامية المصرية وبإملاء عادي (ممنوع تبدّل القاف بهمزة):\n` +
    `- titles: 3 عناوين مختلفة، كل واحد من 35 لـ 70 حرف، وأهم كلام في الأول. يخلّي اللي شافه عاوز يعرف حصل إيه، من غير ما يحرق النهاية.\n` +
    `- description: أول سطر يشد لوحده لأنه اللي بيظهر، وبعده سطرين أو تلاتة عن القصة فيهم أسماء وأماكن الناس بتبحث عنها، وبعدهم سطر يدعو لمتابعة القناة وسؤال للتعليقات. من غير هاشتاجات أو لينكات.\n` +
    `- hashtags: من 3 لـ 5، منهم #كان_يا_مكان${vertical ? " و #shorts" : ""}.\n` +
    `- tags: من 12 لـ 20 كلمة بحث، عربي وإنجليزي، من الاسم المحدد للموضوع العام.\n` +
    `- thumbnails: 3 أفكار مختلفة، وكل واحدة بصورة مختلفة لو ينفع:\n` +
    `  picture: رقم أقوى صورة، حاجة واحدة واضحة تتفهم وهي صغيرة، وليها علاقة بالقصة. ${vertical ? "الصورة هتتقص رأسي من النص، فخلي المهم في النص. " : ""}ابعد عن الصور اللي عليها كتابة.\n` +
    `  headline: كلمتين لـ 4 كلمات، 22 حرف بالكتير، صدمة أو سؤال. مش تكرار للعنوان. الأرقام هنا تتكتب أرقام عشان تبان.\n` +
    `  highlight: أقوى كلمة في الـ headline، زي ما هي مكتوبة.\n` +
    `  position: top أو bottom، المكان اللي مش هيغطي أهم حاجة في الصورة.\n` +
    `كل حاجة لازم تكون حصلت فعلًا في القصة. ممنوع مبالغة أو وعد بحاجة مش موجودة في الفيديو.`;
  const estimate = gemini.estimateResearchCost(prompt + " ".repeat(small.length * 1120));
  const reservation = reserveBudget(db, { ...estimate, provider: "gemini", description: "Title, description, tags and thumbnail text", episodeId: id });
  let raw: Parameters<typeof withinLimits>[0] & { thumbnails?: { picture?: number; headline?: string; highlight?: string; position?: string }[] };
  try {
    raw = (await gemini.reviewImages<typeof raw>(prompt, small, KIT_SCHEMA)).data;
    commitReservation(db, reservation);
  } catch (err) {
    releaseReservation(db, reservation);
    throw err;
  }

  const ideas = (raw.thumbnails ?? []).filter((t) => t.headline?.trim()).slice(0, 3);
  const version = Date.now();
  const kit: PublishKit = {
    ...withinLimits(raw),
    pictures,
    thumbnails: ideas.map((t, i) => ({
      picture: pictures[(t.picture ?? 0) - 1] ? t.picture! - 1 : i % pictures.length,
      headline: t.headline!.trim().slice(0, 40),
      highlight: t.highlight ?? "",
      position: t.position === "top" ? "top" : "bottom",
      version,
    })),
  };
  if (kit.titles.length === 0 || kit.thumbnails.length === 0) throw new Error("Gemini رجّع رد ناقص. جرّب تاني");
  for (const [i, t] of kit.thumbnails.entries()) await draw(id, aspect, kit, i, t);
  saveKit(id, kit);
  emitJobEvent(db, { episodeId: id, stage: "READY", type: "log", message: "العنوان والوصف والتاجز والثمبنيل جاهزين" });
  return kit;
}

export const thumbnailName = (id: string, index: number) => `${id}-thumbnail-${index + 1}.jpg`;

async function draw(id: string, aspect: AspectRatio, kit: PublishKit, index: number, t: ThumbnailText & { picture: number }) {
  const out = resolve(env.DATA_DIR, "exports");
  mkdirSync(out, { recursive: true });
  await composeThumbnail(join(folder(id), kit.pictures[t.picture]!.file), t, aspect, folder(id), join(out, thumbnailName(id, index)));
}

/** Redraws one thumbnail with the owner's words, place or picture. Free: nothing is asked of Gemini. */
export async function redrawThumbnail(db: Database.Database, id: string, index: number, change: Partial<ThumbnailText> & { nextPicture?: boolean }): Promise<PublishKit> {
  const kit = readKit(id);
  const old = kit?.thumbnails[index];
  const aspect = getEpisode(db, id)?.aspect_ratio;
  if (!kit || !old || !aspect) throw new Error("مفيش ثمبنيل هنا نعدّله");
  const updated: Thumbnail = {
    ...old,
    headline: change.headline ?? old.headline,
    highlight: change.highlight ?? old.highlight,
    position: change.position ?? old.position,
    picture: change.nextPicture ? (old.picture + 1) % kit.pictures.length : old.picture,
    version: Date.now(),
  };
  await draw(id, aspect, kit, index, updated);
  kit.thumbnails[index] = updated;
  saveKit(id, kit);
  return kit;
}
