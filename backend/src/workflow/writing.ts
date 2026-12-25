import type Database from "better-sqlite3";
import { emitJobEvent } from "./events.js";
import { RESEARCH_EXTRACTION_SCHEMA, SCRIPT_SCHEMA } from "./schemas.js";
import { validateScript, type ScriptValidationResult } from "./scriptValidation.js";
import * as gemini from "../providers/gemini.js";
import { reserveBudget, commitReservation, releaseReservation } from "../budget/ledger.js";
import { updateEpisode, saveCheckpoint } from "../db/repo.js";
import { SAMPLE_SCRIPT_SEGMENTS } from "../fixtures/script.sample.js";
import { OWNER_STYLE_SAMPLES } from "./styleSamples.js";
import { scriptHash } from "./voice.js";

/** Measured on the owner's voice with eleven_v4: 13.0 to 13.5 characters per second. */
const SPOKEN_CHARS_PER_SECOND = 13;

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
      `الطول: النص كله حوالي ${targetSeconds * SPOKEN_CHARS_PER_SECOND} حرف بالمسافات (يعني ${targetSeconds} ثانية كلام)، ومايزيدش عن كده. من غير نكت قسرية أو تفاصيل مش موثقة.\n` +
      `التقسيم: كل segment لقطة واحدة على الشاشة، جملة قصيرة من ${3 * SPOKEN_CHARS_PER_SECOND} لـ ${6 * SPOKEN_CHARS_PER_SECOND} حرف، ومشهدها مختلف بصريًا عن اللي قبله. ` +
      `visualIntent و searchTerms بالإنجليزي، ولحاجة عامة موجودة في مكتبات الفيديو المجانية (مكان أو شيء أو حركة)، مش اسم شخص أو حدث.\n\n` +
      `الإملاء: اكتب الكلمات بإملائها العادي المعروف. ممنوع تمامًا تبدّل حرف بحرف عشان تقلّد النطق، وبالذات القاف: ` +
      `اكتب "قال" و"قلب" و"دقيقة"، مش "ئال" ولا "ألب" ولا "دئيئة". ` +
      `حط تشكيل على الكلمة اللي ممكن تتقري غلط بس، وماتشكّلش النص كله. استخدم الفاصلة و"…" للوقفات الطبيعية.\n\n` +
      `الأسلوب أهم حاجة. ده كلام شريف نفسه، قلّد طريقته في الحكي (مش قصته ولا جمله):\n` +
      OWNER_STYLE_SAMPLES.map((t) => `"""\n${t}\n"""\n`).join("") +
      `يعني:\n` +
      `- ابدأ بلحظة بتتعاش: حاجة البطل شايفها أو بيعملها دلوقتي. الاسم والتاريخ والمكان ييجوا بعدين وواحد واحد، مش كلهم في أول جملة. ` +
      `غلط: "إنت فلان، مسعف في الجيش سنة كذا في معركة كذا". ممنوع أي مقدمة أو تقديم للحلقة.\n` +
      `- جمل قصيرة بكلام الشارع المصري، كأنك بتحكي لصاحبك: "بس"، "لسه"، "لحد ما"، "أوي". ممنوع كلام الجرايد والموسوعات، زي "في معركة" و"استحقيت وسام" و"بسبب إيمانك".\n` +
      `- كل جملة تخلي اللي بيسمع عاوز يعرف اللي بعدها: مشكلة، وبعدها محاولة، وبعدها مفاجأة. اختار تفصيلة أو اتنين قويين وسيب الباقي، ماتحشرش كل الوقائع.\n` +
      `- الأرقام والتواريخ بالحروف وبالعامية، زي "ألف وتسعمية وتلاتة وأربعين". ممنوع أي رقم مكتوب بالأرقام.`;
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
