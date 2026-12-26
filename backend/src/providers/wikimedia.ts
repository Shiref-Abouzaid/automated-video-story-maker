import type Database from "better-sqlite3";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpeg } from "../util/ffmpeg.js";
import { getCachedSearch, setCachedSearch } from "./searchCache.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "./stockTypes.js";
import { ProviderError } from "./types.js";

// https://www.mediawiki.org/wiki/API:Search — no key; Wikimedia throttles tools whose name carries no email or full link.
const API = "https://commons.wikimedia.org/w/api.php";
const HEADERS = { "User-Agent": "KanYaMakanStoryStudio/0.1 (https://www.youtube.com/@kanyamakan.channel)" };

/** Public domain, CC0 and plain CC BY only. BY-SA is left out because it can bind the finished
 * video to the same license; NC and ND do not allow this use. */
const FREE_LICENSE = /^(public domain|pd\b.*|cc0.*|cc[ -]by[ -]\d(\.\d)?.*|no restrictions)$/i;

interface Page {
  index: number;
  pageid: number;
  title: string;
  imageinfo?: {
    thumburl?: string;
    url: string;
    width: number;
    height: number;
    mime: string;
    descriptionurl: string;
    extmetadata?: Record<string, { value: unknown } | undefined>;
  }[];
}

const text = (v: { value: unknown } | undefined) =>
  String(v?.value ?? "")
    .replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&quot;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

function toCandidate(page: Page): UnifiedStockCandidate | undefined {
  const info = page.imageinfo?.[0];
  if (!info || !/^image\/(jpeg|png)$/.test(info.mime) || Math.min(info.width, info.height) < 400) return undefined;
  const license = text(info.extmetadata?.LicenseShortName);
  if (!FREE_LICENSE.test(license)) return undefined;
  const title = page.title.replace(/^File:/, "").replace(/\.\w+$/, "").replace(/_/g, " ");
  const artist = text(info.extmetadata?.Artist).slice(0, 80);
  const url = info.thumburl ?? info.url;
  return {
    provider: "wikimedia",
    kind: "image",
    providerAssetId: String(page.pageid),
    sourcePageUrl: info.descriptionurl,
    title: `${title}. ${text(info.extmetadata?.ImageDescription)}`.slice(0, 200),
    previewUrl: url.replace(/\/1920px-/, "/500px-"),
    downloadRef: url,
    widthPx: info.width,
    heightPx: info.height,
    durationSeconds: 86_400, // a still lasts as long as the scene needs
    license,
    attribution: `"${title}"${artist ? ` by ${artist}` : ""}, ${license}, via Wikimedia Commons`,
  };
}

// One request at a time, as Wikimedia asks; parallel ones get refused.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = line.then(work, work);
  line = mine.catch(() => undefined);
  return mine;
}

type Answer = { pages: Page[] } | { failed: StockSearchOutcome };

/** A busy Commons answers HTTP 200 with an `error` and no results. That must never pass for "nothing found". */
async function ask(url: URL): Promise<Answer> {
  // Commons keeps few search slots for programs. A refusal clears within seconds, so several
  // short tries get through where one long wait does not.
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: HEADERS });
    const body = res.ok ? ((await res.json()) as { query?: { pages?: Record<string, Page> }; error?: { code?: string; info?: string } }) : undefined;
    if (body && !body.error) return { pages: Object.values(body.query?.pages ?? {}).sort((a, b) => a.index - b.index) };
    const why = body?.error?.code ?? `HTTP ${res.status} ${res.statusText}`;
    if (res.status === 429 || /ratelimit/i.test(why)) return { failed: { kind: "rate_limited", detail: why } };
    const busy = res.status >= 500 || /too-busy|maxlag|readonly/i.test(why);
    if (!busy || attempt === 6) return { failed: { kind: "integration_error", message: why, retryable: busy } };
    await new Promise((r) => setTimeout(r, 1_000 + Math.random() * 1_500));
  }
}

export async function searchImages(db: Database.Database, query: string): Promise<StockSearchOutcome> {
  let pages = getCachedSearch<Page[]>(db, "wikimedia", query);
  if (!pages?.length) {
    const url = new URL(API);
    for (const [k, v] of Object.entries({
      action: "query",
      format: "json",
      generator: "search",
      gsrnamespace: "6",
      gsrlimit: "30",
      gsrsearch: `${query} filetype:bitmap`,
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      iiurlwidth: "1920",
      iiextmetadatafilter: "LicenseShortName|Artist|ImageDescription",
    }))
      url.searchParams.set(k, v);
    const answer = await inTurn(() => ask(url));
    if ("failed" in answer) return answer.failed;
    pages = answer.pages;
    if (pages.length > 0) setCachedSearch(db, "wikimedia", query, pages);
  }
  if (pages.length === 0) return { kind: "zero_results" };
  const all = pages.map(toCandidate).filter((c): c is UnifiedStockCandidate => Boolean(c));
  if (all.length === 0) return { kind: "no_suitable_candidates", consideredCount: pages.length };
  return { kind: "selected", candidate: all[0]!, allCandidates: all };
}

/** Saves the picture as a plain JPEG, which also proves that it decodes. */
export async function downloadCandidate(candidate: UnifiedStockCandidate, outDir: string, name: string): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const res = await fetch(candidate.downloadRef, { headers: HEADERS });
  if (!res.ok) throw new ProviderError("wikimedia", "download", `HTTP ${res.status} downloading ${candidate.providerAssetId}`, res.status >= 500);
  const raw = join(outDir, `${name}.download`);
  const out = join(outDir, `${name}.jpg`);
  writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
  try {
    await ffmpeg(["-i", raw, "-frames:v", "1", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-q:v", "2", out]);
  } finally {
    rmSync(raw, { force: true });
  }
  return out;
}

/** A small copy for judging, fetched in the same line as the searches. */
export function fetchPreview(url: string): Promise<Response> {
  return inTurn(() => fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) }));
}
