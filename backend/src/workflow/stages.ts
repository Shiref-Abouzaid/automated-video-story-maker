/** Nothing after AWAITING_SCRIPT_APPROVAL runs until the owner approves the script. */
export type Stage = "RESEARCH" | "SCRIPT" | "AWAITING_SCRIPT_APPROVAL" | "VOICE" | "ASSETS" | "EDIT" | "SHORTS" | "READY";

export type EpisodeStatus = "active" | "paused_budget" | "paused_review" | "needs_reauth" | "failed" | "cancelled" | "ready";
