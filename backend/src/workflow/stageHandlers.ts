import type Database from "better-sqlite3";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { env } from "../config/env.js";
import { emitJobEvent } from "./events.js";
import { RESEARCH_EXTRACTION_SCHEMA, SCRIPT_SCHEMA } from "./schemas.js";
import { validateScript, type ScriptValidationResult } from "./scriptValidation.js";
import * as gemini from "../providers/gemini.js";
import * as youtube from "../providers/youtube.js";
import * as elevenlabs from "../providers/elevenlabs.js";
import * as pexels from "../providers/pexels.js";
import * as pixabay from "../providers/pixabay.js";
import * as coverr from "../providers/coverr.js";
import * as invideo from "../providers/invideo.js";
import { loadStoredToken } from "../providers/invideoAuth.js";
import { ProviderError } from "../providers/types.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "../providers/stockTypes.js";
import { reserveBudget, commitReservation, releaseReservation } from "../budget/ledger.js";
import {
  getEpisode,
  updateEpisode,
  insertScene,
  listScenes,
  getScene,
  updateScene,
  insertAsset,
  getAsset,
  updateAsset,
  createProviderRequest,
  updateProviderRequest,
  getLatestProviderRequest,
  saveCheckpoint,
} from "../db/repo.js";
import { SAMPLE_SCRIPT_SEGMENTS } from "../fixtures/script.sample.js";
import { applyPronunciationDictionary, type PronunciationEntry } from "../util/pronunciation.js";
import { RESOLUTIONS, pexelsOrientation, type AspectRatio } from "./videoFormat.js";
import { probeMp4 } from "../util/mp4probe.js";
import { deriveBoundedQueries } from "../util/visualQuery.js";
import { writeFixtureMp4 } from "../fixtures/mp4.fixtures.js";

export function activePronunciationEntries(db: Database.Database): PronunciationEntry[] {
  return db
    .prepare("SELECT word, alias FROM pronunciation_dictionary WHERE active = 1")
    .all() as PronunciationEntry[];
}

export function scriptHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// ---------------------------------------------------------------------------
// DISCOVERY — evergreen true-story candidate search via YouTube Data API signals
// ---------------------------------------------------------------------------
export async function runDiscovery(db: Database.Database, episodeId: string, seedQuery: string) {
  const { results: videos, fixture: f1 } = await youtube.searchCandidates(seedQuery, 15);
  const stats = await youtube.getVideoStats(videos.map((v) => v.videoId));
  emitJobEvent(db, {
    episodeId,
    stage: "DISCOVERY",
    type: "progress",
    message: f1 ? "Discovery ran on fixtures (no YOUTUBE_API_KEY)" : `Found ${videos.length} candidate videos`,
    progressPct: 100,
    data: { fixture: f1, count: videos.length },
  });
  return { videos, stats: stats.results, fixture: f1 || stats.fixture };
}

// ---------------------------------------------------------------------------
// RESEARCH — grounded search + separate validated structured extraction
// ---------------------------------------------------------------------------
export async function runResearch(db: Database.Database, episodeId: string, topic: string) {
  const grounded = await gemini.groundedResearch(`Verify documented facts about: ${topic}. Cite primary and independent sources.`);
  let extraction: { claims: unknown[]; sufficientForProduction: boolean; gapNotes?: string };
  if (grounded.fixture || !gemini.isConfigured()) {
    extraction = {
      claims: [{ claim: "[FIXTURE] placeholder claim", category: "documented", confidence: "low" }],
      sufficientForProduction: true,
      gapNotes: "FIXTURE mode — not a real research pass",
    };
  } else {
    const estimate = gemini.estimateResearchCost(grounded.text);
    const reservationId = reserveBudget(db, {
      provider: "gemini",
      estimatedUsd: estimate.estimatedUsd,
      description: `Research extraction for episode ${episodeId}`,
      pricingSource: estimate.pricingSource,
      pricingUnit: estimate.pricingUnit,
      episodeId,
    });
    try {
      const { data } = await gemini.extractStructured<typeof extraction>(
        `Extract a claim ledger as JSON from this grounded research text:\n\n${grounded.text}`,
        RESEARCH_EXTRACTION_SCHEMA
      );
      extraction = data;
      commitReservation(db, reservationId);
    } catch (err) {
      releaseReservation(db, reservationId);
      throw err;
    }
  }
  saveCheckpoint(db, episodeId, "RESEARCH", { grounded, extraction });
  emitJobEvent(db, {
    episodeId,
    stage: "RESEARCH",
    type: "progress",
    message: extraction.sufficientForProduction ? "Research sufficient for production" : "Research insufficient — needs review",
    progressPct: 100,
    data: { fixture: grounded.fixture, citationCount: grounded.citations.length },
  });
  return { grounded, extraction };
}

// ---------------------------------------------------------------------------
// SCRIPT — original Egyptian colloquial narration, second person
// ---------------------------------------------------------------------------
export async function runScript(db: Database.Database, episodeId: string, researchSummary: string, targetSeconds: number) {
  let script: { title: string; segments: { canonicalText: string; visualIntent?: string; searchTerms?: string[] }[] };
  let fixture = false;
  if (!gemini.isConfigured()) {
    fixture = true;
    script = {
      title: "فيلم تجريبي: الصياد اللي تاه في الضباب",
      segments: SAMPLE_SCRIPT_SEGMENTS.map((s) => ({ canonicalText: s.canonical })),
    };
  } else {
    const prompt =
      `اكتب نص سرد بصوت المتكلم التاني (إنت) بالعامية المصرية عن الحدث ده، معتمد على الوقائع دي فقط:\n${researchSummary}\n` +
      `الطول المستهدف تقريبًا ${targetSeconds} ثانية. من غير نكت قسرية أو تفاصيل مش موثقة.\n\n` +
      `شرطين إلزاميين:\n` +
      `1) المشهد الأول لازم يبدأ فورًا وبشكل مباشر بصيغة "إنت" من منظور البطل جوه الحدث نفسه ` +
      `(مثال أسلوب: "إنت ديزموند دوس، مسعف في الجيش الأمريكي، وداخل الحرب بقرار إنك مش هتشيل سلاح…"). ` +
      `ممنوع أي مقدمة قبل كده زي "إنت أكيد سمعت القصة" أو "الحقيقة مختلفة عن المتداول" أو أي شرح لموضوع الحلقة أو تقديم للراوي.\n` +
      `2) أي تاريخ أو رقم منطوق في الكلام (سنين، أعمار، عدد أشخاص...إلخ) لازم يتكتب بالحروف بالعامية المصرية مش بأرقام ` +
      `(مثال: 1943 تتكتب "ألف وتسعمية وتلاتة وأربعين"، 1919 تتكتب "ألف وتسعمية وتسعتاشر")، ` +
      `مع الحفاظ على القيمة الصحيحة للرقم بالكامل. ممنوع تظهر أي رقم بالأرقام في نص الكلام نفسه.`;
    const estimate = gemini.estimateResearchCost(prompt);
    const reservationId = reserveBudget(db, {
      provider: "gemini",
      estimatedUsd: estimate.estimatedUsd,
      description: `Script generation for episode ${episodeId}`,
      pricingSource: estimate.pricingSource,
      pricingUnit: estimate.pricingUnit,
      episodeId,
    });
    try {
      const { data } = await gemini.writeNarration(prompt, SCRIPT_SCHEMA);
      script = data as typeof script;
      commitReservation(db, reservationId);
    } catch (err) {
      releaseReservation(db, reservationId);
      throw err;
    }
  }

  const fullText = script.segments.map((s) => s.canonicalText).join(" ");
  const hash = scriptHash(fullText);
  updateEpisode(db, episodeId, { script_json: JSON.stringify(script), script_hash: hash, stage: "AWAITING_SCRIPT_APPROVAL" });
  const validation = validateScriptForVoice(script);
  emitJobEvent(db, {
    episodeId,
    stage: "SCRIPT",
    type: "progress",
    message: validation.ok
      ? "Script drafted — awaiting owner approval before any paid production"
      : "Script drafted but fails the number-spelling/opening-style check — fix before approving (voice generation will be blocked until it passes)",
    progressPct: 100,
    data: { fixture, scriptHash: hash, validation },
  });
  return script;
}

/** Checks the two owner-mandated rules: numbers spelled in Egyptian Arabic words, and an
 * immediate second-person opening with no narrator preamble. Run again right before VOICE
 * so a manual script edit can't bypass it. */
export function validateScriptForVoice(script: { segments: { canonicalText: string }[] }): ScriptValidationResult {
  return validateScript(script.segments.map((s, index) => ({ index, text: s.canonicalText })));
}

// ---------------------------------------------------------------------------
// VOICE — ElevenLabs narration with character-level timing
// ---------------------------------------------------------------------------
const NARRATION_FILE_BASENAME = "take-1";

function narrationOutDir(episodeId: string): string {
  return join(env.DATA_DIR, "episodes", episodeId, "audio");
}

/** Where runVoice's output actually lands — deterministic, since generateSpeechWithTiming is
 * always called with this same fixed base name. Used by EDIT to find the real, already-paid-
 * for narration file to upload, since its path was never otherwise persisted. */
function narrationAudioPath(episodeId: string): string {
  return join(narrationOutDir(episodeId), `${NARRATION_FILE_BASENAME}.mp3`);
}

export async function runVoice(db: Database.Database, episodeId: string, canonicalText: string) {
  const speechText = applyPronunciationDictionary(canonicalText, activePronunciationEntries(db));
  const outDir = narrationOutDir(episodeId);
  const configured = elevenlabs.isConfigured();
  let reservationId: string | undefined;
  if (configured) {
    const chars = elevenlabs.estimateCharacterCount(speechText);
    reservationId = reserveBudget(db, {
      provider: "elevenlabs",
      estimatedUsd: 0, // character cost is counted against the plan's quota, not metered USD per call here
      description: `Narration take (${chars} chars) for episode ${episodeId}`,
      pricingSource: "https://elevenlabs.io/pricing",
      pricingUnit: "characters against plan quota",
      episodeId,
    });
  }
  const request = createProviderRequest(db, {
    episodeId,
    provider: "elevenlabs",
    operation: "convertWithTimestamps",
    reservationId,
  });
  try {
    const result = await elevenlabs.generateSpeechWithTiming(speechText, outDir, NARRATION_FILE_BASENAME);
    updateProviderRequest(db, request.id, { status: "succeeded" });
    if (reservationId) commitReservation(db, reservationId);
    emitJobEvent(db, {
      episodeId,
      stage: "VOICE",
      type: "progress",
      message: result.fixture ? "Voice generated on a silent fixture (no ElevenLabs credentials)" : "Narration take generated",
      progressPct: 100,
      data: { fixture: result.fixture, durationSeconds: result.durationSeconds, localPath: result.localPath },
    });
    return result;
  } catch (err) {
    updateProviderRequest(db, request.id, { status: "failed", error_json: JSON.stringify({ message: String(err) }) });
    if (reservationId) releaseReservation(db, reservationId);
    throw err;
  }
}

/**
 * Maps each scene's speech-text span onto the character-level timing ElevenLabs returned
 * for the full narration, by cumulative character offset over the *speech* text (never the
 * canonical text — different character lengths after pronunciation substitution make a
 * naive index copy against canonical text wrong).
 */
export function mapSegmentTimings(
  db: Database.Database,
  episodeId: string,
  characters: { startSeconds: number; endSeconds: number }[]
) {
  const scenes = listScenes(db, episodeId);
  let offset = 0;
  for (const scene of scenes) {
    const len = scene.speech_text.length;
    const startChar = characters[offset];
    const endChar = characters[Math.min(offset + len - 1, characters.length - 1)];
    if (startChar && endChar) {
      updateScene(db, scene.id, {
        start_ms: Math.round(startChar.startSeconds * 1000),
        end_ms: Math.round(endChar.endSeconds * 1000),
      });
    }
    offset += len + 1; // +1 for the joining space used when the full text was assembled
  }
}

// ---------------------------------------------------------------------------
// SHOT_PLAN — structured scene records from approved script segments
// ---------------------------------------------------------------------------
export function runShotPlan(db: Database.Database, episodeId: string, script: { segments: { canonicalText: string; visualIntent?: string; searchTerms?: string[] }[] }) {
  const dict = activePronunciationEntries(db);
  script.segments.forEach((seg, i) => {
    insertScene(db, {
      episodeId,
      segmentIndex: i,
      canonicalText: seg.canonicalText,
      speechText: applyPronunciationDictionary(seg.canonicalText, dict),
      visualIntent: seg.visualIntent,
      searchTerms: seg.searchTerms,
    });
  });
  emitJobEvent(db, { episodeId, stage: "SHOT_PLAN", type: "progress", message: `${script.segments.length} scenes planned`, progressPct: 100 });
}

/** Best-effort extraction only: the live response's exact field names for result items
 * aren't fully confirmed, so this tries several plausible ones instead of assuming one. */
function pickStringField(obj: Record<string, unknown> | undefined, candidates: string[]): string | undefined {
  if (!obj) return undefined;
  for (const key of candidates) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function extractFirstStockId(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const arr = (parsed.results ?? parsed.items ?? parsed.videos ?? parsed.data ?? parsed.clips) as unknown[] | undefined;
    const first = Array.isArray(arr) ? (arr[0] as Record<string, unknown> | undefined) : undefined;
    return pickStringField(first, ["id", "stock_id", "stockId", "assetId", "asset_id", "media_id", "mediaId"]);
  } catch {
    return undefined;
  }
}

/**
 * Every project-scoped Invideo tool (search_library, add_media, new_timeline, export,
 * get_timeline...) requires this episode's real, persisted Invideo project URL — confirmed
 * live: search_library rejects locally with "Missing required: url, library" without it.
 * Creates the project exactly once per episode and persists the URL the tool itself returns;
 * never fabricates one. A failure here is a real integration failure, not "no media found" —
 * callers must let it propagate rather than mask it.
 */
async function ensureInvideoProjectUrl(db: Database.Database, episodeId: string): Promise<string> {
  const episode = getEpisode(db, episodeId);
  if (episode?.timeline_url) return episode.timeline_url;
  const title = episode?.seed_query?.slice(0, 256) || episodeId;
  const res = await invideo.createProject(title);
  if (res.isError) {
    throw new ProviderError("invideo", "new_project", `new_project rejected/failed: ${res.text ?? "(no detail returned)"}`, false);
  }
  const url = extractTimelineRef(res.text);
  if (!url) {
    throw new ProviderError(
      "invideo",
      "new_project",
      `new_project succeeded but returned no recognizable project URL in any expected field. Raw: ${res.text ?? "(empty)"}`,
      false
    );
  }
  updateEpisode(db, episodeId, { timeline_url: url });
  return url;
}

// ---------------------------------------------------------------------------
// ASSETS — source licensed stock per scene. Fallback chain: InVideo stock → Pixabay → Coverr
// → Pexels (legacy/optional). Every provider attempt for a scene is recorded distinctly
// (not_configured / integration_error / rate_limited / zero_results / no_suitable_candidates /
// selected) — finding usable media from a later provider never hides an earlier provider's
// real integration failure.
// ---------------------------------------------------------------------------
interface SourcingAttempt {
  provider: string;
  outcome: string;
  query?: string;
  count?: number;
  detail?: string;
}

function describeOutcome(outcome: StockSearchOutcome, query: string | undefined): { outcome: string; query?: string; count?: number; detail?: string } {
  switch (outcome.kind) {
    case "not_configured":
      return { outcome: "not_configured" };
    case "integration_error":
      return { outcome: "integration_error", query, detail: outcome.message };
    case "rate_limited":
      return { outcome: "rate_limited", query, detail: outcome.retryAfterSeconds ? `retry after ${outcome.retryAfterSeconds}s` : undefined };
    case "zero_results":
      return { outcome: "zero_results", query, count: 0 };
    case "no_suitable_candidates":
      return { outcome: "no_suitable_candidates", query, count: outcome.consideredCount, detail: "none usable" };
    case "selected":
      return { outcome: "selected", query, count: outcome.allCandidates.length };
  }
}

function logAttempt(db: Database.Database, episodeId: string, scene: { segment_index: number }, attempt: SourcingAttempt, attempts: SourcingAttempt[]) {
  attempts.push(attempt);
  const parts = [
    attempt.query ? `query="${attempt.query}"` : undefined,
    `outcome=${attempt.outcome}`,
    attempt.count !== undefined ? `count=${attempt.count}` : undefined,
    attempt.detail ? `detail=${attempt.detail.slice(0, 200)}` : undefined,
  ].filter(Boolean);
  emitJobEvent(db, {
    episodeId,
    stage: "ASSETS",
    type: "log",
    message: `Scene ${scene.segment_index} — ${attempt.provider}: ${parts.join(" ")}`,
  });
}

/** Parses a refused tool result's own `code` field (e.g. "no_timeline", "stock_quota_exceeded")
 * — never guessed, only read from what the tool itself returned. */
function extractRefusalCode(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

/** Formats a caught error for a job-event log line — a ToolTimeoutError's structured fields
 * (tool, elapsed, configured timeout, scene) are spelled out explicitly rather than relying on
 * its generic .message, so the exact timeout detail requested is always present verbatim. */
function describeThrownError(err: unknown): string {
  if (err instanceof invideo.ToolTimeoutError) {
    return `tool="${err.toolName}" timed out after ${err.elapsedMs}ms (configured timeout ${err.timeoutMs}ms, ${err.attempt}/${err.maxAttempts} attempts) scene=${err.sceneId ?? "(none)"}`;
  }
  return String(err instanceof Error ? err.message : err);
}

async function tryPixabayForScene(db: Database.Database, terms: string[], aspectRatio: AspectRatio): Promise<{ outcome: StockSearchOutcome; term?: string }> {
  if (!pixabay.isConfigured()) return { outcome: { kind: "not_configured" } };
  const { widthPx, heightPx } = RESOLUTIONS[aspectRatio];
  let last: StockSearchOutcome = { kind: "zero_results" };
  let lastTerm = terms[0];
  for (const term of terms) {
    lastTerm = term;
    const outcome = await pixabay.searchVideos(db, term, widthPx, heightPx);
    if (outcome.kind === "selected") return { outcome, term };
    if (outcome.kind === "integration_error" || outcome.kind === "rate_limited") return { outcome, term };
    last = outcome;
  }
  return { outcome: last, term: lastTerm };
}

async function tryCoverrForScene(db: Database.Database, terms: string[]): Promise<{ outcome: StockSearchOutcome; term?: string }> {
  if (!coverr.isConfigured()) return { outcome: { kind: "not_configured" } };
  let last: StockSearchOutcome = { kind: "zero_results" };
  let lastTerm = terms[0];
  for (const term of terms) {
    lastTerm = term;
    const outcome = await coverr.searchVideos(db, term, 10);
    if (outcome.kind === "selected") return { outcome, term };
    if (outcome.kind === "integration_error" || outcome.kind === "rate_limited") return { outcome, term };
    last = outcome;
  }
  return { outcome: last, term: lastTerm };
}

/** Downloads the real file, validates it as usable video via the real MP4 box data (never
 * trusting the provider's claimed dimensions/duration), then persists it. Returns false (not a
 * thrown error) on download/validation failure so the caller can fall through to the next
 * provider instead of losing the whole scene. */
async function persistStockCandidate(
  db: Database.Database,
  episodeId: string,
  scene: { id: string; segment_index: number },
  candidate: UnifiedStockCandidate,
  term: string | undefined
): Promise<boolean> {
  try {
    const outDir = join(env.DATA_DIR, "episodes", episodeId, "assets");
    const fileBase = `scene-${scene.segment_index}-${candidate.provider}`;
    const localPath =
      candidate.provider === "pixabay"
        ? await pixabay.downloadCandidate(candidate, outDir, fileBase)
        : await coverr.downloadCandidate(db, candidate, term ?? candidate.title ?? "", outDir, fileBase);
    const meta = probeMp4(localPath);
    if (meta.widthPx <= 0 || meta.heightPx <= 0 || meta.durationSeconds <= 0) {
      throw new Error(`downloaded file failed real validation: ${JSON.stringify(meta)}`);
    }
    const assetId = insertAsset(db, {
      provider: candidate.provider,
      providerAssetId: candidate.providerAssetId,
      kind: "video",
      localPath,
      sourcePageUrl: candidate.sourcePageUrl,
      remoteMediaUrl: candidate.downloadRef,
      creator: candidate.attribution,
      license: { type: candidate.license, attribution: candidate.attribution },
    });
    updateScene(db, scene.id, { status: "sourced", asset_id: assetId });
    return true;
  } catch (err) {
    emitJobEvent(db, {
      episodeId,
      stage: "ASSETS",
      type: "log",
      message: `Scene ${scene.segment_index} — ${candidate.provider}: download/validation failed after a successful search: ${String(err)}`,
    });
    return false;
  }
}

export async function runAssets(db: Database.Database, episodeId: string, aspectRatio: AspectRatio) {
  const scenes = listScenes(db, episodeId);

  for (const scene of scenes) {
    // Resume safety: a scene already sourced with a real, persisted asset is left untouched —
    // never re-searched, re-downloaded, or re-spent on, whether this is a first pass or a
    // resume after a later stage failed.
    if (scene.status === "sourced" && scene.asset_id) continue;

    const hint: string[] = scene.search_terms_json ? JSON.parse(scene.search_terms_json) : [];
    // Enforced in the backend regardless of what the script-writing model proposed: every
    // query is 1-2 English content words, derived from the scene's visual description, never
    // the full narration/story headline/research text sent verbatim.
    const terms = deriveBoundedQueries({ visualIntent: scene.visual_intent ?? undefined, canonicalText: scene.canonical_text, searchTermsHint: hint });
    const attempts: SourcingAttempt[] = [];
    let sourced = false;

    // Pixabay -> Coverr is the default sourcing order. InVideo's own stock library is no
    // longer purchased automatically here (confirmed live: a workspace can exhaust its stock
    // allowance for a billing cycle — add_media then refuses with stock_quota_exceeded — and
    // retrying the same purchase never helps). InVideo itself stays available for assembling
    // and exporting the timeline; runEditTimeline sources a replacement from these same
    // external providers if a previously-selected InVideo stock pick turns out to be blocked.
    logAttempt(db, episodeId, scene, { provider: "invideo", outcome: "disabled_by_policy", detail: "automatic InVideo stock purchases are off by default — Pixabay/Coverr are the default sourcing order" }, attempts);

    // 1. Pixabay
    if (!sourced) {
      const { outcome, term } = await tryPixabayForScene(db, terms, aspectRatio);
      if (outcome.kind === "selected") {
        sourced = await persistStockCandidate(db, episodeId, scene, outcome.candidate, term);
        logAttempt(db, episodeId, scene, { provider: "pixabay", outcome: sourced ? "selected" : "integration_error", query: term, count: outcome.allCandidates.length, detail: sourced ? undefined : "download/validation failed" }, attempts);
      } else {
        logAttempt(db, episodeId, scene, { provider: "pixabay", ...describeOutcome(outcome, term) }, attempts);
      }
    }

    // 2. Coverr
    if (!sourced) {
      const { outcome, term } = await tryCoverrForScene(db, terms);
      if (outcome.kind === "selected") {
        sourced = await persistStockCandidate(db, episodeId, scene, outcome.candidate, term);
        logAttempt(db, episodeId, scene, { provider: "coverr", outcome: sourced ? "selected" : "integration_error", query: term, count: outcome.allCandidates.length, detail: sourced ? undefined : "download/validation failed" }, attempts);
      } else {
        logAttempt(db, episodeId, scene, { provider: "coverr", ...describeOutcome(outcome, term) }, attempts);
      }
    }

    // 3. Pexels — legacy/optional direct fallback, kept so existing capability isn't removed.
    if (!sourced) {
      if (!pexels.isConfigured()) {
        logAttempt(db, episodeId, scene, { provider: "pexels", outcome: "not_configured" }, attempts);
      } else {
        const query = terms[0] ?? "";
        try {
          const { results } = await pexels.searchVideos(query, 5, pexelsOrientation(aspectRatio));
          if (results.length > 0) {
            const candidate = results[0]!;
            const outDir = join(env.DATA_DIR, "episodes", episodeId, "assets");
            const localPath = await pexels.downloadAsset(candidate, outDir, `scene-${scene.segment_index}-pexels`);
            const assetId = insertAsset(db, {
              provider: "pexels",
              providerAssetId: candidate.providerAssetId,
              kind: "video",
              localPath,
              sourcePageUrl: candidate.sourcePageUrl,
              remoteMediaUrl: candidate.downloadUrl,
              creator: candidate.creator,
              license: { type: candidate.license, url: "https://www.pexels.com/license/" },
            });
            updateScene(db, scene.id, { status: "sourced", asset_id: assetId });
            sourced = true;
            logAttempt(db, episodeId, scene, { provider: "pexels", outcome: "selected", query, count: results.length }, attempts);
          } else {
            logAttempt(db, episodeId, scene, { provider: "pexels", outcome: "zero_results", query, count: 0 }, attempts);
          }
        } catch (err) {
          logAttempt(db, episodeId, scene, { provider: "pexels", outcome: "integration_error", query, detail: String(err instanceof Error ? err.message : err) }, attempts);
        }
      }
    }

    if (!sourced) {
      const summary = attempts.map((a) => `${a.provider}=${a.outcome}`).join(", ");
      updateScene(db, scene.id, { status: "flagged", flag_reason: `No usable media found for "${terms.join('" / "')}" after trying every configured provider — ${summary}` });
      emitJobEvent(db, {
        episodeId,
        stage: "ASSETS",
        type: "needs_review",
        message: `Scene ${scene.segment_index} flagged: no usable media from any provider — ${summary}`,
      });
    }
  }
  emitJobEvent(db, { episodeId, stage: "ASSETS", type: "progress", message: "Asset sourcing pass complete", progressPct: 100 });
}

/**
 * Repair step only — never re-plans or re-queries anything new. A scene already marked
 * "sourced" by ASSETS but with no asset_id (the real symptom of an earlier version of this
 * code that ran search_library and discarded its result) gets a one-time backfill using its
 * existing search terms, so EDIT has a real stock id to build a timeline from. A scene that
 * already has an asset_id, or that was genuinely flagged, is left untouched. A real
 * integration failure (project init, schema rejection) propagates rather than being swallowed
 * as "nothing to backfill" — runEditTimeline's caller reports it honestly either way.
 */
async function backfillMissingInvideoAssets(db: Database.Database, episodeId: string): Promise<void> {
  const scenes = listScenes(db, episodeId);
  const candidates = scenes.filter((s) => s.status === "sourced" && !s.asset_id);
  if (candidates.length === 0) return;
  const projectUrl = await ensureInvideoProjectUrl(db, episodeId);
  for (const scene of candidates) {
    const hint: string[] = scene.search_terms_json ? JSON.parse(scene.search_terms_json) : [];
    const terms = deriveBoundedQueries({ visualIntent: scene.visual_intent ?? undefined, canonicalText: scene.canonical_text, searchTermsHint: hint });
    const query = terms[0] ?? "";
    try {
      const search = await invideo.searchStockLibrary(projectUrl, "stock_video", query, {}, { sceneId: scene.id });
      if (search.isError) {
        const code = extractRefusalCode(search.text);
        if (code === "stock_quota_exceeded") {
          // Confirmed live: a workspace can exhaust its stock allowance mid-cycle even at the
          // search stage, not only at import/add_media time. Never retried — this scene is
          // left unresolved here; runEditTimeline's own usableScenes check reports it rather
          // than this repair path inserting a doomed asset_id that could never be purchased.
          emitJobEvent(db, {
            episodeId,
            stage: "EDIT",
            type: "needs_review",
            message: `Scene ${scene.segment_index}: InVideo's stock search itself refused with stock_quota_exceeded — this workspace's stock allowance is exhausted. Not retrying; no InVideo asset was inserted for this scene.`,
          });
          continue;
        }
        throw new ProviderError("invideo", "search_library", `search_library rejected/failed: ${search.text ?? "(no detail returned)"}`, false);
      }
      const stockId = extractFirstStockId(search.text);
      if (!stockId) continue; // zero usable results for this scene — not an integration failure
      const assetId = insertAsset(db, { provider: "invideo_stock", providerAssetId: stockId, kind: "video" });
      updateScene(db, scene.id, { asset_id: assetId });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      // Any other error for this one scene (including a ToolTimeoutError, once its bounded
      // internal retries are exhausted) is non-fatal and logged, never left to crash the whole
      // EDIT stage — runEditTimeline's own usableScenes check reports it if nothing could be
      // backfilled at all.
      emitJobEvent(db, {
        episodeId,
        stage: "EDIT",
        type: "log",
        message: `Scene ${scene.segment_index}: backfill search failed — ${describeThrownError(err)}`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// EDIT / EXPORT — assemble timeline and export via InVideo MCP (if tools available)
// ---------------------------------------------------------------------------
interface ExportVerification {
  widthPx: number;
  heightPx: number;
  durationSeconds: number;
  matchesExpectedResolution: boolean;
  matchesExpectedDuration: boolean;
}

/** Reads the real exported file and compares it against what was requested — a job is never
 * considered successful just because a provider said so. */
function verifyExportedFile(localPath: string, aspect: AspectRatio, targetSeconds: number): ExportVerification {
  const meta = probeMp4(localPath);
  const expected = RESOLUTIONS[aspect];
  const durationTolerance = Math.max(2, targetSeconds * 0.15);
  return {
    widthPx: meta.widthPx,
    heightPx: meta.heightPx,
    durationSeconds: meta.durationSeconds,
    matchesExpectedResolution: meta.widthPx === expected.widthPx && meta.heightPx === expected.heightPx,
    matchesExpectedDuration: Math.abs(meta.durationSeconds - targetSeconds) <= durationTolerance,
  };
}

/** Best-effort only: InVideo's real response schemas for a completed job/timeline aren't
 * fully confirmed, so this tries several plausible field names rather than inventing and
 * relying on one. If none match, the caller reports the result as unverified/unresolved
 * instead of assuming success. */
function extractResultUrl(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    for (const key of ["resultUrl", "result_url", "downloadUrl", "download_url", "videoUrl", "video_url", "outputUrl", "output_url", "url"]) {
      const value = parsed[key];
      if (typeof value === "string" && /^https?:\/\//.test(value)) return value;
    }
  } catch {
    const match = text.match(/https?:\/\/\S+\.mp4\S*/i);
    if (match) return match[0];
  }
  return undefined;
}

/** The reference to follow after an export is accepted but not yet rendered — a job id or a
 * "card" status-page URL, per whatever field InVideo's live response actually uses. */
function extractJobRef(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return pickStringField(parsed, ["job_id", "jobId", "operation_id", "operationId", "card_url", "cardUrl", "status_url", "statusUrl", "id"]);
  } catch {
    return undefined;
  }
}

/** The real, persisted project/timeline reference add_media hands back — never fabricated
 * from this app's own episode ID, which is exactly the bug a live export rejection exposed. */
function extractTimelineRef(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return pickStringField(parsed, ["url", "timeline_url", "timelineUrl", "project_url", "projectUrl", "project_id", "projectId", "timeline_id", "timelineId"]);
  } catch {
    const match = text.match(/https?:\/\/\S+/);
    return match ? match[0] : undefined;
  }
}

function isCompletionStatusText(text: string | undefined): "failed" | undefined {
  if (text && /\b(failed|error|rejected)\b/i.test(text)) return "failed";
  return undefined;
}

/** The only authoritative source for "does a real confirmation URL exist for this episode's
 * export": the job_event recorded at the moment it was actually issued, never the provider
 * request's status label alone (that label is exactly what was mislabeled by the bug this
 * function helps detect). */
function findRecordedConfirmationUrl(db: Database.Database, episodeId: string): string | undefined {
  const row = db
    .prepare(`SELECT data_json FROM job_events WHERE episode_id = ? AND stage IN ('EXPORT','SHORTS') AND type = 'needs_confirmation' ORDER BY created_at DESC LIMIT 1`)
    .get(episodeId) as { data_json: string | null } | undefined;
  if (!row?.data_json) return undefined;
  try {
    const parsed = JSON.parse(row.data_json) as { confirmationUrl?: unknown };
    return typeof parsed.confirmationUrl === "string" && parsed.confirmationUrl.length > 0 ? parsed.confirmationUrl : undefined;
  } catch {
    return undefined;
  }
}

async function downloadToLocal(url: string, localPath: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new ProviderError("invideo", "export-download", `HTTP ${res.status} downloading export result`, res.status >= 500);
  writeFileSync(localPath, Buffer.from(await res.arrayBuffer()));
}

/**
 * Builds (once) and persists the real InVideo timeline this episode's scenes were sourced
 * into, so EXPORT has an actual project/timeline URL to export instead of a fabricated one.
 * Reused on resume — never rebuilt, and never calls a paid provider again once persisted.
 */
/**
 * Best-effort only: get_timeline's real response shape for a timeline that DOES exist has
 * never been observed live (only the "no_timeline" refusal has) — this tries several
 * plausible array field names and never claims a confirmed count if none match.
 */
function countRealClips(text: string | undefined): number | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const arr = (parsed.clips ?? parsed.items ?? parsed.objects ?? parsed.results) as unknown[] | undefined;
    return Array.isArray(arr) ? arr.length : undefined;
  } catch {
    return undefined;
  }
}

interface TimelineInfo {
  timelineUrl: string;
  timelineId: string;
}

/** Confirmed live: every get_timeline response (overview or any collection mode) carries the
 * real timeline's own url and id at the top level, alongside whatever collection was asked
 * for — so this is cheap to pull from a response already fetched for another reason. */
function extractTimelineInfo(text: string | undefined): TimelineInfo | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const timelineUrl = pickStringField(parsed, ["url"]);
    const timelineId = pickStringField(parsed, ["main_timeline_id", "timeline_id"]);
    if (timelineUrl && timelineId) return { timelineUrl, timelineId };
  } catch {
    // fall through
  }
  return undefined;
}

function findTrackId(text: string | undefined, matches: (props: Record<string, unknown>) => boolean): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { objects?: { id?: unknown; properties?: Record<string, unknown> }[] };
    const found = (parsed.objects ?? []).find((o) => matches(o.properties ?? {}));
    return typeof found?.id === "string" ? found.id : undefined;
  } catch {
    return undefined;
  }
}

/** The bin asset (or new sequence) add_media's `created` array reports, and/or the new
 * sequence's own url — confirmed live shape: {"created":[{"id":"m3","kind":"MediaAsset"}],
 * "url":"<new sequence url>", ...}. A sequence url is preferred when present, since
 * edit_timeline's ops accept it directly and it is also useful to persist for reuse. */
function extractCreatedMediaRef(text: string | undefined): { sequenceUrl?: string; assetId?: string } {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as { created?: { id?: unknown }[]; url?: unknown };
    const assetId = typeof parsed.created?.[0]?.id === "string" ? (parsed.created[0].id as string) : undefined;
    const sequenceUrl = typeof parsed.url === "string" && /\/notebook\//.test(parsed.url) ? parsed.url : undefined;
    return { sequenceUrl, assetId };
  } catch {
    return {};
  }
}

interface OrphanSequence {
  name: string;
  url: string;
  threadNumber: number;
}

/** Finds already-completed video sequences sitting on the project's notebook pages outside
 * the main timeline — the exact, confirmed symptom of add_media having been called against
 * the bare project url instead of the timeline's own url (which makes a new page thread
 * instead of adding to the timeline's bin). Read directly from the real project via `read`;
 * nothing here is guessed. */
function extractOrphanVideoSequences(text: string | undefined): OrphanSequence[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as {
      pages?: { threads?: { number: number; sequences?: { kind: string; status: string; url: string; name: string }[] }[] }[];
    };
    const out: OrphanSequence[] = [];
    for (const page of parsed.pages ?? []) {
      for (const thread of page.threads ?? []) {
        for (const seq of thread.sequences ?? []) {
          if (seq.kind === "video" && seq.status === "completed") {
            out.push({ name: seq.name, url: seq.url, threadNumber: thread.number });
          }
        }
      }
    }
    out.sort((a, b) => a.threadNumber - b.threadNumber);
    return out;
  } catch {
    return [];
  }
}

/**
 * One-time repair for the exact bug this fix addresses: an earlier add_media call against the
 * bare project url created an orphaned, already-paid-for sequence on the project's notebook
 * page instead of attaching to the real timeline. Pairs each invideo_stock scene asset that
 * has no stored sequence url with an orphaned, completed video sequence, by creation order —
 * both were created in the same scene-processing order, but this is a positional match, not a
 * guaranteed content match, so every pairing is logged for the owner to audit, and a count
 * mismatch is flagged rather than silently guessed past.
 */
async function reconcileOrphanedInvideoSequences(db: Database.Database, episodeId: string, projectUrl: string): Promise<void> {
  const scenes = listScenes(db, episodeId);
  const unresolved = scenes
    .map((s) => ({ scene: s, asset: s.asset_id ? getAsset(db, s.asset_id) : undefined }))
    .filter(
      (x): x is { scene: (typeof scenes)[number]; asset: NonNullable<ReturnType<typeof getAsset>> } =>
        Boolean(x.asset) && x.asset!.provider === "invideo_stock" && !x.asset!.invideo_sequence_url
    )
    .sort((a, b) => a.scene.segment_index - b.scene.segment_index);
  if (unresolved.length === 0) return;

  const readRes = await invideo.readProject(projectUrl);
  if (readRes.isError) {
    throw new ProviderError("invideo", "read", `read(project) failed while reconciling orphaned sequences: ${readRes.text ?? "(no detail returned)"}`, false);
  }
  const orphans = extractOrphanVideoSequences(readRes.text);

  const pairCount = Math.min(unresolved.length, orphans.length);
  for (let i = 0; i < pairCount; i++) {
    const { scene, asset } = unresolved[i]!;
    const seq = orphans[i]!;
    updateAsset(db, asset.id, { invideo_sequence_url: seq.url });
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "log",
      message: `Reconciled scene ${scene.segment_index}'s InVideo stock pick with the already-completed sequence "${seq.name}" (${seq.url}) — matched by creation order, not content; verify it visually before relying on it.`,
    });
  }
  if (unresolved.length > pairCount) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: `${unresolved.length - pairCount} scene(s) with an InVideo stock pick have no matching completed sequence found in the project — they may need to be re-sourced.`,
    });
  }
}

function sceneDurationSeconds(scene: { start_ms: number | null; end_ms: number | null }): number {
  if (typeof scene.start_ms === "number" && typeof scene.end_ms === "number" && scene.end_ms > scene.start_ms) {
    return (scene.end_ms - scene.start_ms) / 1000;
  }
  return 5;
}

/**
 * Uploads a real local file's bytes via the supported upload flow (start_upload -> PUT ->
 * add_media with upload_id) and returns the resulting bin asset id. Never passes a provider's
 * CDN URL through InVideo's own fetcher and never re-sends an InVideo preview URL — the file
 * uploaded here is always one this app already downloaded and validated itself (narration from
 * ElevenLabs, or licensed footage from Pixabay/Coverr), so this is the one path that can never
 * accidentally upload a watermarked preview as if it were final footage.
 */
async function uploadFileToTimeline(timelineUrl: string, localPath: string, fileName: string, mimeType: string): Promise<string> {
  const bytes = readFileSync(localPath);
  const started = await invideo.startUpload(fileName, bytes.length);
  if (started.isError) {
    throw new ProviderError("invideo", "start_upload", `start_upload rejected/failed for ${fileName}: ${started.text ?? "(no detail returned)"}`, false);
  }
  const startedParsed = JSON.parse(started.text ?? "{}") as { upload_id?: unknown; upload_url?: unknown };
  if (typeof startedParsed.upload_id !== "string" || typeof startedParsed.upload_url !== "string") {
    throw new ProviderError("invideo", "start_upload", `start_upload succeeded but returned no usable upload_id/upload_url: ${started.text ?? ""}`, false);
  }

  const putRes = await fetch(startedParsed.upload_url, { method: "PUT", headers: { "content-type": mimeType }, body: bytes });
  if (!putRes.ok) {
    throw new ProviderError("invideo", "start_upload", `PUT of ${fileName}'s bytes to the upload URL failed: HTTP ${putRes.status}`, putRes.status >= 500);
  }

  // The TIMELINE's own url, never the bare project url — add_media treats those as two
  // different destinations (a new page thread vs. the timeline's bin), confirmed live.
  const added = await invideo.addMedia(timelineUrl, { upload_id: startedParsed.upload_id, file_name: fileName, mime_type: mimeType });
  if (added.isError) {
    throw new ProviderError("invideo", "add_media", `add_media rejected/failed for the ${fileName} upload: ${added.text ?? "(no detail returned)"}`, false);
  }
  const { assetId } = extractCreatedMediaRef(added.text);
  if (!assetId) {
    throw new ProviderError("invideo", "add_media", `add_media for the ${fileName} upload succeeded but returned no recognizable created asset id: ${added.text ?? ""}`, false);
  }
  return assetId;
}

/** Uploads the episode's real, already-generated narration file and places it on the
 * timeline's voice-over track. This was never attempted at all before this fix — EDIT had no
 * code path that read runVoice's output and gave InVideo the file, so no exported video could
 * ever have carried real narration. Returns false (never throws) when the file itself is
 * missing, so the caller can report that specific, narrow gap instead of a generic failure. */
async function placeNarration(
  db: Database.Database,
  episodeId: string,
  timelineUrl: string,
  timelineId: string,
  voiceTrackId: string
): Promise<boolean> {
  const narrationPath = narrationAudioPath(episodeId);
  if (!existsSync(narrationPath)) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: `Narration file not found on disk at ${narrationPath} — cannot place it on the voice track. Run VOICE again if it is genuinely missing; do not regenerate it just to work around this.`,
    });
    return false;
  }

  const assetId = await uploadFileToTimeline(timelineUrl, narrationPath, `${NARRATION_FILE_BASENAME}.mp3`, "audio/mpeg");
  const placed = await invideo.editTimeline(timelineUrl, timelineId, [{ op: "insert_media", asset: assetId, track: voiceTrackId, at_f: 0, ripple: true }]);
  if (placed.isError) {
    throw new ProviderError("invideo", "edit_timeline", `edit_timeline rejected/failed placing the narration on the voice track: ${placed.text ?? "(no detail returned)"}`, false);
  }
  emitJobEvent(db, {
    episodeId,
    stage: "EDIT",
    type: "log",
    message: `Narration (${NARRATION_FILE_BASENAME}.mp3) uploaded and placed on the voice-over track.`,
  });
  return true;
}

/**
 * A scene's InVideo stock pick hit a real licensing block (confirmed live: add_media returned
 * status:"refused", code:"stock_quota_exceeded" — the workspace's stock allowance for this
 * billing cycle is exhausted). That purchase is never retried. Instead this sources a
 * replacement from the configured external providers — Pixabay, then Coverr, the same default
 * order ASSETS now uses — downloads and validates it exactly as ASSETS would, and replaces
 * only the blocked scene's asset; every other scene's already-sourced media is untouched.
 * Returns undefined when no external provider is configured or none has a usable candidate —
 * this always states the exact missing configuration and never claims no media exists or
 * that upgrading the InVideo plan is the only fix.
 */
async function replaceBlockedStockAsset(
  db: Database.Database,
  episodeId: string,
  scene: { id: string; segment_index: number; visual_intent: string | null; canonical_text: string; search_terms_json: string | null },
  aspectRatio: AspectRatio
): Promise<boolean> {
  emitJobEvent(db, {
    episodeId,
    stage: "EDIT",
    type: "needs_review",
    message: `Scene ${scene.segment_index}: InVideo refused the stock purchase with code "stock_quota_exceeded" — this workspace's stock allowance for this billing cycle is exhausted. Not retrying that purchase; sourcing a licensed, watermark-free replacement from Pixabay/Coverr instead.`,
  });

  const missingConfig = [!pixabay.isConfigured() ? "PIXABAY_API_KEY" : null, !coverr.isConfigured() ? "COVERR_API_KEY" : null].filter((v): v is string => v !== null);
  if (missingConfig.length === 2) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: `Scene ${scene.segment_index}: no external stock provider is configured to replace the blocked InVideo stock pick — missing configuration: ${missingConfig.join(", ")}. Add one of these keys in Connections & Settings. This is not solved by upgrading the InVideo plan, and real alternative media does exist once a key is configured.`,
    });
    return false;
  }

  const hint: string[] = scene.search_terms_json ? JSON.parse(scene.search_terms_json) : [];
  const terms = deriveBoundedQueries({ visualIntent: scene.visual_intent ?? undefined, canonicalText: scene.canonical_text, searchTermsHint: hint });

  const { outcome: pixabayOutcome, term: pixabayTerm } = await tryPixabayForScene(db, terms, aspectRatio);
  if (pixabayOutcome.kind === "selected") {
    if (await persistStockCandidate(db, episodeId, scene, pixabayOutcome.candidate, pixabayTerm)) {
      emitJobEvent(db, { episodeId, stage: "EDIT", type: "log", message: `Scene ${scene.segment_index}: replaced the blocked InVideo stock pick with a Pixabay candidate.` });
      return true;
    }
  } else if (pixabayOutcome.kind !== "not_configured") {
    emitJobEvent(db, { episodeId, stage: "EDIT", type: "log", message: `Scene ${scene.segment_index} — pixabay replacement attempt: ${describeOutcome(pixabayOutcome, pixabayTerm).outcome}` });
  }

  const { outcome: coverrOutcome, term: coverrTerm } = await tryCoverrForScene(db, terms);
  if (coverrOutcome.kind === "selected") {
    if (await persistStockCandidate(db, episodeId, scene, coverrOutcome.candidate, coverrTerm)) {
      emitJobEvent(db, { episodeId, stage: "EDIT", type: "log", message: `Scene ${scene.segment_index}: replaced the blocked InVideo stock pick with a Coverr candidate.` });
      return true;
    }
  } else if (coverrOutcome.kind !== "not_configured") {
    emitJobEvent(db, { episodeId, stage: "EDIT", type: "log", message: `Scene ${scene.segment_index} — coverr replacement attempt: ${describeOutcome(coverrOutcome, coverrTerm).outcome}` });
  }

  emitJobEvent(db, {
    episodeId,
    stage: "EDIT",
    type: "needs_review",
    message: `Scene ${scene.segment_index}: the InVideo stock pick is blocked by stock_quota_exceeded, and no configured external provider returned a usable replacement. Real media may still exist on Pixabay/Coverr — this is not solved by upgrading the InVideo plan. Try again later or broaden the scene's search terms.`,
  });
  return false;
}

export async function runEditTimeline(db: Database.Database, episodeId: string, aspectRatio: AspectRatio, episodeTimelineUrl: string | null) {
  // No stored token at all means InVideo was never reachable during ASSETS either (same gate
  // as runAssets) — nothing to build a real timeline from, so EXPORT's own fixture fallback
  // handles this episode instead of blocking it here.
  if (!loadStoredToken()) {
    emitJobEvent(db, { episodeId, stage: "EDIT", type: "progress", message: "No InVideo device-auth token — skipping real timeline assembly; EXPORT will use its fixture fallback.", progressPct: 100 });
    return { blocked: false as const, timelineUrl: null };
  }

  // episodeTimelineUrl is the project's URL, not a "timeline already built" flag — ASSETS
  // persists it as soon as the project exists, before any media is ever attached. Never treat
  // its mere presence as "done"; always reconcile against the real timeline before acting.
  const projectUrl = episodeTimelineUrl ?? (await ensureInvideoProjectUrl(db, episodeId));

  // Reconcile against the REAL current state before doing anything. Both real video clips AND
  // a real narration audio clip are required — check_timeline's structural ok:true proved
  // nothing by itself (confirmed live: it returned ok:true for a completely empty timeline),
  // so EDIT completion is judged only from these real clip/audio_clip collection counts.
  const [clipsRes, audioClipsRes] = await Promise.all([invideo.getTimelineClips(projectUrl), invideo.getTimelineAudioClips(projectUrl)]);
  const timelineExists = !clipsRes.isError;
  const realClipCount = timelineExists ? countRealClips(clipsRes.text) : undefined;
  const realAudioClipCount = !audioClipsRes.isError ? countRealClips(audioClipsRes.text) : undefined;
  let timelineInfo = timelineExists ? extractTimelineInfo(clipsRes.text) : undefined;

  if (timelineExists && (realClipCount ?? 0) > 0 && (realAudioClipCount ?? 0) > 0) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "progress",
      message: `Reconciled with the real project: ${realClipCount} real video clip(s) and ${realAudioClipCount} real audio clip(s) already exist on the timeline — not duplicating completed work.`,
      progressPct: 100,
    });
    return { blocked: false as const, timelineUrl: projectUrl };
  }

  // Repair pass: backfill any "sourced" scene missing a persisted asset id (the exact gap an
  // earlier version of runAssets left behind) before giving up — this reuses each scene's
  // existing search terms, it never re-plans scenes or asks Gemini for anything new.
  await backfillMissingInvideoAssets(db, episodeId);
  // One-time repair for the bug this fix addresses: an earlier add_media call against the bare
  // project url created orphaned sequences instead of attaching to the timeline — find and
  // reuse them (no new spend) before treating any scene as needing a fresh stock attach.
  await reconcileOrphanedInvideoSequences(db, episodeId, projectUrl);

  const scenes = listScenes(db, episodeId);
  // Any scene with a real, persisted asset counts as usable media, regardless of which
  // provider sourced it — requiring specifically "invideo_stock" was an artificial guard this
  // app added, not a real InVideo requirement. A scene with no asset at all is still blocked.
  const usableScenes = scenes
    .map((s) => ({ scene: s, asset: s.asset_id ? getAsset(db, s.asset_id) : undefined }))
    .filter((x): x is { scene: (typeof scenes)[number]; asset: NonNullable<ReturnType<typeof getAsset>> } => Boolean(x.asset))
    .sort((a, b) => a.scene.segment_index - b.scene.segment_index);

  if (usableScenes.length === 0) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: "No scene has any real, persisted licensed media (InVideo stock or otherwise), even after attempting to repair missing ones — export is blocked until at least one scene has usable media.",
    });
    return { blocked: true as const, reason: "no_usable_media" };
  }

  if (!timelineExists) {
    const { widthPx, heightPx } = RESOLUTIONS[aspectRatio];
    const created = await invideo.createTimeline(projectUrl, widthPx, heightPx, `Timeline ${aspectRatio}`);
    if (created.isError) {
      throw new ProviderError("invideo", "new_edit", `new_edit (timeline creation) rejected/failed: ${created.text ?? "(no detail returned)"}`, false);
    }
  }

  // timelineInfo wasn't available from the initial read (no timeline existed yet, or its
  // response carried no recognizable url/id) — fetch it fresh now that a timeline certainly
  // exists. Never fabricated: the real id from get_timeline is required before any
  // edit_timeline call, since edit_timeline's own schema requires it.
  if (!timelineInfo) {
    const overview = await invideo.getTimelineOverview(projectUrl);
    if (overview.isError) {
      throw new ProviderError("invideo", "get_timeline", `get_timeline overview rejected/failed right after ensuring a timeline exists: ${overview.text ?? "(no detail returned)"}`, false);
    }
    timelineInfo = extractTimelineInfo(overview.text);
    if (!timelineInfo) {
      throw new ProviderError("invideo", "get_timeline", `get_timeline overview succeeded but returned no recognizable timeline url/id: ${overview.text ?? ""}`, false);
    }
  }
  const { timelineUrl, timelineId } = timelineInfo;

  const [tracksRes, audioTracksRes] = await Promise.all([invideo.getTimelineTracks(projectUrl), invideo.getTimelineAudioTracks(projectUrl)]);
  const videoTrackId = findTrackId(tracksRes.text, (p) => typeof p.name === "string" && /b-roll/i.test(p.name as string));
  const voiceTrackId = findTrackId(audioTracksRes.text, (p) => p.role === "voice_over");
  if (!videoTrackId) {
    throw new ProviderError("invideo", "get_timeline", `No B-roll video track found on the real timeline: ${tracksRes.text ?? ""}`, false);
  }

  // Place each usable scene's media on the B-roll track, in scene order, trimmed to its real
  // planned duration, with linked_audio:false — "No music. Stock audio must not enter the
  // rendered timeline" applies here exactly as it does for the export's own audio mix.
  let placedCount = 0;
  for (const { scene, asset } of usableScenes) {
    let assetRef: string | undefined;
    if (asset.provider === "invideo_stock") {
      if (asset.invideo_sequence_url) {
        assetRef = asset.invideo_sequence_url;
      } else if (asset.provider_asset_id) {
        const added = await invideo.addMedia(timelineUrl, { stock: asset.provider_asset_id });
        if (added.isError) {
          const code = extractRefusalCode(added.text);
          if (code === "stock_quota_exceeded") {
            const replaced = await replaceBlockedStockAsset(db, episodeId, scene, aspectRatio);
            if (!replaced) continue; // already flagged with the exact reason inside the helper
            const refreshedScene = getScene(db, scene.id);
            const replacementAsset = refreshedScene?.asset_id ? getAsset(db, refreshedScene.asset_id) : undefined;
            if (!replacementAsset?.local_path) {
              emitJobEvent(db, { episodeId, stage: "EDIT", type: "needs_review", message: `Scene ${scene.segment_index}: a replacement asset was persisted but has no local file to upload — skipped.` });
              continue;
            }
            // Imported as an uploaded file, never as a new InVideo stock purchase and never
            // via InVideo's own preview URL — this is the real, already-downloaded and
            // validated licensed file from the replacement provider.
            assetRef = await uploadFileToTimeline(
              timelineUrl,
              replacementAsset.local_path,
              `scene-${scene.segment_index}-${replacementAsset.provider}.mp4`,
              "video/mp4"
            );
          } else {
            throw new ProviderError("invideo", "add_media", `add_media rejected/failed for scene ${scene.segment_index}: ${added.text ?? "(no detail returned)"}`, false);
          }
        } else {
          const { sequenceUrl, assetId } = extractCreatedMediaRef(added.text);
          if (sequenceUrl) updateAsset(db, asset.id, { invideo_sequence_url: sequenceUrl });
          assetRef = sequenceUrl ?? assetId;
        }
      }
    } else if (asset.remote_media_url && /^https?:\/\//.test(asset.remote_media_url)) {
      // The provider's own direct, publicly fetchable file URL (CDN) — never the human-viewable
      // attribution page (source_page_url), which a remote service cannot fetch as video.
      const added = await invideo.addMedia(timelineUrl, { media_url: asset.remote_media_url });
      if (added.isError) {
        throw new ProviderError("invideo", "add_media", `add_media rejected/failed for scene ${scene.segment_index}: ${added.text ?? "(no detail returned)"}`, false);
      }
      const { sequenceUrl, assetId } = extractCreatedMediaRef(added.text);
      assetRef = sequenceUrl ?? assetId;
    }

    if (!assetRef) {
      emitJobEvent(db, {
        episodeId,
        stage: "EDIT",
        type: "needs_review",
        message: `Scene ${scene.segment_index}: asset ${asset.id} has no attachable reference yet (no InVideo stock id, no public direct media URL) — skipped.`,
      });
      continue;
    }

    const placed = await invideo.editTimeline(timelineUrl, timelineId, [
      {
        op: "place_media",
        asset: assetRef,
        track: videoTrackId,
        at_f: 0,
        source_start_seconds: 0,
        source_end_seconds: sceneDurationSeconds(scene),
        mode: "append",
        linked_audio: false,
      },
    ]);
    if (placed.isError) {
      throw new ProviderError("invideo", "edit_timeline", `edit_timeline rejected/failed placing scene ${scene.segment_index}'s clip: ${placed.text ?? "(no detail returned)"}`, false);
    }
    placedCount += 1;
  }

  if (placedCount === 0) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: "A timeline exists, but no scene's media could actually be placed on it (see per-scene messages above) — export is blocked until at least one is.",
    });
    return { blocked: true as const, reason: "no_media_attached" };
  }

  if ((realAudioClipCount ?? 0) === 0) {
    if (!voiceTrackId) {
      emitJobEvent(db, { episodeId, stage: "EDIT", type: "needs_review", message: "No voice-over audio track found on the real timeline — cannot place narration." });
      return { blocked: true as const, reason: "no_voice_track" };
    }
    const narrationPlaced = await placeNarration(db, episodeId, timelineUrl, timelineId, voiceTrackId);
    if (!narrationPlaced) {
      emitJobEvent(db, { episodeId, stage: "EDIT", type: "needs_review", message: "Video clips are placed, but narration could not be placed — export is blocked until it is." });
      return { blocked: true as const, reason: "no_narration_placed" };
    }
  }

  // Read the timeline back for real and verify both video and audio coverage before reporting
  // EDIT complete — never trust add_media/edit_timeline's own "applied" status alone, and
  // never trust check_timeline's structural ok:true alone (confirmed live it means nothing
  // about whether real media is actually on the timeline).
  const [finalClips, finalAudioClips] = await Promise.all([invideo.getTimelineClips(projectUrl), invideo.getTimelineAudioClips(projectUrl)]);
  const finalClipCount = !finalClips.isError ? countRealClips(finalClips.text) : undefined;
  const finalAudioClipCount = !finalAudioClips.isError ? countRealClips(finalAudioClips.text) : undefined;
  if (!finalClipCount || finalClipCount === 0 || !finalAudioClipCount || finalAudioClipCount === 0) {
    emitJobEvent(db, {
      episodeId,
      stage: "EDIT",
      type: "needs_review",
      message: `Read-back after placement shows ${finalClipCount ?? 0} video clip(s) and ${finalAudioClipCount ?? 0} audio clip(s) — not both present, so EDIT is not actually complete despite the placement calls reporting success.`,
    });
    return { blocked: true as const, reason: "readback_incomplete" };
  }

  updateEpisode(db, episodeId, { timeline_url: projectUrl });
  emitJobEvent(db, {
    episodeId,
    stage: "EDIT",
    type: "progress",
    message: `Timeline built and verified by reading it back: ${finalClipCount} real video clip(s) and ${finalAudioClipCount} real audio clip(s) on the timeline (${placedCount} of ${usableScenes.length} usable scene(s) placed this run).`,
    progressPct: 100,
    data: { projectUrl, timelineUrl },
  });
  return { blocked: false as const, timelineUrl: projectUrl };
}

const EXPORT_POLL_MAX_ATTEMPTS = 20;
const EXPORT_POLL_INTERVAL_MS = 3000;

export async function runEditAndExport(db: Database.Database, episodeId: string, aspect: AspectRatio, targetSeconds: number, timelineUrl: string | null) {
  const outDir = join(env.DATA_DIR, "exports");
  mkdirSync(outDir, { recursive: true });
  const localPath = join(outDir, `${episodeId}-${aspect.replace(":", "x")}.mp4`);

  const tools = loadStoredToken() ? await invideo.listTools(true).catch(() => []) : [];
  const exportTool = invideo.findToolByHints(tools, ["export"]);
  if (!exportTool) {
    // No live InVideo export available (no device-auth token, or no export tool discovered
    // yet). Rather than leaving the pipeline permanently blocked whenever credentials are
    // absent, write a clearly-labeled local fixture file and run the exact same real
    // dimension/duration verification against it — honest about being a fixture, never
    // claimed as a real InVideo export.
    const { widthPx, heightPx } = RESOLUTIONS[aspect];
    writeFixtureMp4(localPath, widthPx, heightPx, targetSeconds);
    const verified = verifyExportedFile(localPath, aspect, targetSeconds);
    emitJobEvent(db, {
      episodeId,
      stage: "EXPORT",
      type: "progress",
      message: `Fixture export (${aspect}, no InVideo credentials/export tool) written and verified: ${verified.widthPx}x${verified.heightPx}, ${verified.durationSeconds.toFixed(1)}s`,
      progressPct: 100,
      data: { fixture: true, localPath, verified },
    });
    return { blocked: false as const, fixture: true as const, localPath, verified };
  }

  if (!timelineUrl) {
    emitJobEvent(db, { episodeId, stage: "EXPORT", type: "error", message: "No persisted timeline URL on this episode — EDIT must build and persist one before EXPORT can run." });
    return { blocked: true as const, reason: "no_timeline" };
  }

  // Finalizes a resultUrl that's already known to be real, whether it came from a brand-new
  // export call or from re-checking a job that was already in flight. Never called twice for
  // the same provider_request without this verifying the real file first.
  async function finalizeResult(requestId: string, resultUrl: string) {
    await downloadToLocal(resultUrl, localPath);
    const verified = verifyExportedFile(localPath, aspect, targetSeconds);
    if (!verified.matchesExpectedResolution || !verified.matchesExpectedDuration) {
      updateProviderRequest(db, requestId, { status: "failed", error_json: JSON.stringify({ message: "verification_mismatch", verified }) });
      emitJobEvent(db, {
        episodeId,
        stage: "EXPORT",
        type: "needs_review",
        message: `Downloaded export file does not match the requested ${aspect} / ~${targetSeconds}s — got ${verified.widthPx}x${verified.heightPx}, ${verified.durationSeconds.toFixed(1)}s. Not counted as a success.`,
        data: { verified },
      });
      return { blocked: true as const, reason: "verification_mismatch" as const, verified, localPath };
    }
    updateProviderRequest(db, requestId, { status: "succeeded" });
    emitJobEvent(db, {
      episodeId,
      stage: "EXPORT",
      type: "progress",
      message: `Export (${aspect}) verified: ${verified.widthPx}x${verified.heightPx}, ${verified.durationSeconds.toFixed(1)}s`,
      progressPct: 100,
      data: { localPath, verified },
    });
    return { blocked: false as const, localPath, verified };
  }

  // Follows an accepted job/card reference until the tool itself reports completion — shared
  // by a brand-new export call and by re-checking one that was already dispatched earlier.
  async function pollUntilDone(requestId: string, initialJobRef: string, initialRaw: string | undefined) {
    let resultUrl: string | undefined;
    let jobRef: string | undefined = initialJobRef;
    let lastRaw = initialRaw;
    let attempts = 0;
    updateProviderRequest(db, requestId, { status: "polling", remote_id: jobRef });
    while (!resultUrl && jobRef && attempts < EXPORT_POLL_MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, EXPORT_POLL_INTERVAL_MS));
      const poll = await invideo.pollOperation("export", jobRef);
      lastRaw = poll.text;
      if (poll.isError || isCompletionStatusText(poll.text) === "failed") {
        updateProviderRequest(db, requestId, { status: "failed", error_json: JSON.stringify({ message: poll.text ?? "export job reported failure" }) });
        throw new ProviderError("invideo", "export-poll", `InVideo reported the export job failed: ${poll.text ?? "(no detail returned)"}`, false);
      }
      resultUrl = extractResultUrl(poll.text);
      jobRef = extractJobRef(poll.text) ?? jobRef;
      attempts += 1;
    }
    if (!resultUrl) {
      updateProviderRequest(db, requestId, { status: jobRef ? "polling" : "needs_confirmation", remote_id: jobRef ?? null });
      emitJobEvent(db, {
        episodeId,
        stage: "EXPORT",
        type: "needs_review",
        message: jobRef
          ? `Export job accepted (ref: ${jobRef}) but did not finish within ${EXPORT_POLL_MAX_ATTEMPTS} polling attempts — not counted as a success yet. Last response: ${lastRaw ?? "(empty)"}`
          : `InVideo accepted the export request but returned no job/card reference or download URL in a recognized field — cannot verify the real output yet. Raw response: ${lastRaw ?? "(empty)"}`,
        data: { raw: lastRaw, jobRef },
      });
      return { blocked: true as const, reason: "unverified_result" as const, raw: lastRaw, jobRef };
    }
    return finalizeResult(requestId, resultUrl);
  }

  // Never submit a duplicate export while a previous one may still be running at InVideo, and
  // never trust a stale "needs_confirmation" label without a real confirmation URL behind it
  // — that mislabeling is exactly the bug a live export rejection first exposed.
  const existing = getLatestProviderRequest(db, episodeId, "invideo", "export");
  if (existing) {
    if (existing.status === "needs_confirmation") {
      const realConfirmationUrl = findRecordedConfirmationUrl(db, episodeId);
      if (realConfirmationUrl) {
        emitJobEvent(db, {
          episodeId,
          stage: "EXPORT",
          type: "needs_confirmation",
          message: `InVideo still requires manual confirmation to proceed: ${realConfirmationUrl}`,
          data: { confirmationUrl: realConfirmationUrl },
        });
        return { blocked: true as const, reason: "needs_confirmation" as const, confirmationUrl: realConfirmationUrl };
      }
      // No confirmation URL was ever actually recorded for this request — it was a schema
      // rejection or other outright failure mislabeled as "needs confirmation" by an earlier
      // version of this code. Reclassify it honestly and fall through to a fresh attempt.
      updateProviderRequest(db, existing.id, {
        status: "failed",
        error_json: JSON.stringify({ message: "reclassified: previously labeled needs_confirmation with no real confirmation URL ever recorded — this was an export rejection, not a pending confirmation", previous: existing.error_json }),
      });
      emitJobEvent(db, {
        episodeId,
        stage: "EXPORT",
        type: "log",
        message: "Reclassified a stale 'needs confirmation' export request as a failed export (no confirmation URL was ever actually issued by InVideo) — retrying with the corrected call shape.",
      });
    } else if ((existing.status === "dispatched" || existing.status === "polling") && existing.remote_id) {
      emitJobEvent(db, { episodeId, stage: "EXPORT", type: "log", message: `An export job may already be running (ref: ${existing.remote_id}) — checking its real status before starting another.` });
      try {
        const poll = await invideo.pollOperation("export", existing.remote_id);
        if (poll.isError || isCompletionStatusText(poll.text) === "failed") {
          updateProviderRequest(db, existing.id, { status: "failed", error_json: JSON.stringify({ message: poll.text ?? "export job reported failure" }) });
          // fall through to a fresh attempt
        } else {
          const resultUrl = extractResultUrl(poll.text);
          if (resultUrl) return await finalizeResult(existing.id, resultUrl);
          emitJobEvent(db, { episodeId, stage: "EXPORT", type: "progress", message: `Export job ${existing.remote_id} is still in progress at InVideo — not starting a duplicate.` });
          return { blocked: true as const, reason: "in_progress" as const, jobRef: existing.remote_id };
        }
      } catch (err) {
        emitJobEvent(db, {
          episodeId,
          stage: "EXPORT",
          type: "error",
          message: `Could not check existing export job ${existing.remote_id}'s status (${String(err instanceof Error ? err.message : err)}) — not starting a duplicate; try again shortly.`,
        });
        return { blocked: true as const, reason: "poll_check_failed" as const, jobRef: existing.remote_id };
      }
    } else if ((existing.status === "dispatched" || existing.status === "polling") && !existing.remote_id) {
      // Started but never got a job reference recorded (e.g. crashed before one arrived) —
      // nothing real to check, safe to retry.
    }
    // existing.status === "failed" (including just reclassified above) falls through too.
  }

  const request = createProviderRequest(db, { episodeId, provider: "invideo", operation: "export" });
  try {
    const res = await invideo.exportProject(timelineUrl, { format: "video" });
    // A schema/argument rejection is a real failure, not "accepted but incomplete" — check
    // isError before anything else, and never report it as a yellow warning.
    if (res.isError) {
      updateProviderRequest(db, request.id, { status: "failed", error_json: JSON.stringify({ message: res.text ?? "export tool returned isError" }) });
      throw new ProviderError("invideo", "export", `InVideo rejected the export call: ${res.text ?? "(no detail returned)"}`, false);
    }
    if (res.needsConfirmation && res.confirmationUrl) {
      updateProviderRequest(db, request.id, { status: "needs_confirmation" });
      emitJobEvent(db, {
        episodeId,
        stage: "EXPORT",
        type: "needs_confirmation",
        message: `InVideo requires manual confirmation to proceed: ${res.confirmationUrl}`,
        data: { confirmationUrl: res.confirmationUrl },
      });
      return { blocked: true as const, reason: "needs_confirmation" as const, confirmationUrl: res.confirmationUrl };
    }

    // The export was accepted, but that doesn't mean the file is ready yet — follow the
    // returned job/card reference until the tool itself reports completion.
    const resultUrl = extractResultUrl(res.text);
    if (resultUrl) return await finalizeResult(request.id, resultUrl);
    const jobRef = extractJobRef(res.text);
    if (jobRef) return await pollUntilDone(request.id, jobRef, res.text);

    updateProviderRequest(db, request.id, { status: "failed", error_json: JSON.stringify({ message: "accepted but no job reference or result URL in any recognized field", raw: res.text }) });
    emitJobEvent(db, {
      episodeId,
      stage: "EXPORT",
      type: "needs_review",
      message: `InVideo accepted the export request but returned no job/card reference or download URL in a recognized field — cannot verify the real output. Raw response: ${res.text ?? "(empty)"}`,
      data: { raw: res.text },
    });
    return { blocked: true as const, reason: "unverified_result" as const, raw: res.text };
  } catch (err) {
    updateProviderRequest(db, request.id, { status: "failed", error_json: JSON.stringify({ message: String(err) }) });
    throw err;
  }
}
