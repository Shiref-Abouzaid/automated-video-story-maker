export const STAGES = [
  "DISCOVERY",
  "RESEARCH",
  "SCRIPT",
  "AWAITING_SCRIPT_APPROVAL",
  "PRONUNCIATION",
  "VOICE",
  "SHOT_PLAN",
  "ASSETS",
  "EDIT",
  "QC",
  "EXPORT",
  "SHORTS",
  "READY",
] as const;

export type Stage = (typeof STAGES)[number];

export const PAID_STAGES: Stage[] = ["VOICE", "SHOT_PLAN", "ASSETS", "EDIT", "QC", "EXPORT", "SHORTS"];

/** The approval gate: nothing at or after this stage runs until the owner approves the script. */
export const APPROVAL_GATE_STAGE: Stage = "AWAITING_SCRIPT_APPROVAL";

export function nextStage(current: Stage): Stage | undefined {
  const idx = STAGES.indexOf(current);
  if (idx === -1 || idx === STAGES.length - 1) return undefined;
  return STAGES[idx + 1];
}

export type EpisodeStatus = "active" | "paused_budget" | "paused_review" | "needs_reauth" | "failed" | "cancelled" | "ready";
