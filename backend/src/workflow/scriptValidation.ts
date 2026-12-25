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

// The first scene must speak to the listener: "إنت", or a second-person verb ("بتفتح", "هتهرب"),
// or a word ending in "ك" ("عينيك"). The owner's own episodes often open without the word "إنت".
const SECOND_PERSON = /(^|[^\p{L}\p{M}])([اأإ]نت(ي|وا|و)?|[بهح]ت\p{L}[\p{L}\p{M}]+|\p{L}[\p{L}\p{M}]+ك)(?![\p{L}\p{M}])/u;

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
  if (!SECOND_PERSON.test(normalized)) {
    issues.push({
      kind: "missing_second_person_opening",
      sceneIndex: 0,
      detail: "المشهد الأول لازم يكلم المستمع كأنه هو البطل (إنت، بتفتح، عينيك)",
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
