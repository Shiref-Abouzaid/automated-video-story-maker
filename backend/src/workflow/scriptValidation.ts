import { findRawDigitRuns } from "../util/numbers.js";

export interface ScriptValidationIssue {
  kind: "raw_digits" | "forbidden_opening" | "missing_second_person_opening";
  sceneIndex: number;
  detail: string;
}

export interface ScriptValidationResult {
  ok: boolean;
  issues: ScriptValidationIssue[];
}

// Preamble patterns the owner explicitly banned: narrator throat-clearing before the
// second-person hook actually starts ("you've surely heard the story", "the truth is
// different from what's known", or any topic/narrator framing).
// No \b anchors: JS regex \b only recognizes ASCII word characters, so it never matches
// inside Arabic text — these rely on the phrases themselves being distinctive instead.
const FORBIDDEN_OPENING_PATTERNS: RegExp[] = [
  /[اأإ]نت?\s*أكيد\s*سمعت/,
  /الحقيقة\s*(مختلفة|غير\s*كده)/,
  /هنحكيلك|هنحكي\s*اليوم|في\s*الحلقة\s*دي|معاكم\s*اليوم/,
];

// The protagonist's second-person hook ("إنت"/"انت"/"أنت", optionally with the feminine
// "ي" or plural "وا" suffix) must appear as a standalone word near the very start of the
// first scene — bounded by whitespace/quotes/string edges, not \b (see note above), so it
// doesn't false-match the unrelated word "كانت" ("was"), which contains "انت" as a substring.
const SECOND_PERSON_OPENING = /^.{0,20}(^|[\s"«])[اأإ]نت(ي|وا)?([\s.,!؟،"»]|$)/;

export function validateScriptNumbers(sceneTexts: { index: number; text: string }[]): ScriptValidationIssue[] {
  const issues: ScriptValidationIssue[] = [];
  for (const scene of sceneTexts) {
    const runs = findRawDigitRuns(scene.text);
    for (const run of runs) {
      issues.push({
        kind: "raw_digits",
        sceneIndex: scene.index,
        detail: `رقم "${run}" غير مكتوب بالحروف في المشهد ${scene.index}`,
      });
    }
  }
  return issues;
}

export function validateOpeningStyle(firstSceneText: string): ScriptValidationIssue[] {
  const issues: ScriptValidationIssue[] = [];
  const normalized = firstSceneText.trim();
  for (const pattern of FORBIDDEN_OPENING_PATTERNS) {
    if (pattern.test(normalized)) {
      issues.push({
        kind: "forbidden_opening",
        sceneIndex: 0,
        detail: "المشهد الأول يبدأ بمقدمة ممنوعة (تمهيد/شرح موضوع) بدل الدخول المباشر بصيغة إنت",
      });
    }
  }
  if (!SECOND_PERSON_OPENING.test(normalized)) {
    issues.push({
      kind: "missing_second_person_opening",
      sceneIndex: 0,
      detail: "المشهد الأول لازم يبدأ فورًا بصيغة إنت من منظور البطل",
    });
  }
  return issues;
}

export function validateScript(sceneTexts: { index: number; text: string }[]): ScriptValidationResult {
  const issues: ScriptValidationIssue[] = [...validateScriptNumbers(sceneTexts)];
  if (sceneTexts.length > 0) {
    issues.push(...validateOpeningStyle(sceneTexts[0]!.text));
  }
  return { ok: issues.length === 0, issues };
}
