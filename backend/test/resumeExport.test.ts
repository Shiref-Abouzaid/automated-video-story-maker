import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

vi.mock("../src/providers/invideoAuth.js", () => ({
  loadStoredToken: () => ({ accessToken: "fake", refreshToken: "fake", expiresAt: Date.now() + 1e9 }),
  getValidAccessToken: async () => "fake",
}));

const exportProject = vi.fn();
const pollOperation = vi.fn();

vi.mock("../src/providers/invideo.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/invideo.js")>("../src/providers/invideo.js");
  return {
    ...actual,
    listTools: async () => [{ name: "export_video", inputSchema: { required: ["url", "format"], properties: { url: {}, format: {} }, additionalProperties: false } }],
    exportProject,
    pollOperation,
  };
});

// Imported after the mocks above so stageHandlers picks up the mocked modules.
const { runEditAndExport } = await import("../src/workflow/stageHandlers.js");
const { openDb, closeDb } = await import("../src/db/client.js");
const { createEpisode, createProviderRequest, updateProviderRequest } = await import("../src/db/repo.js");
const { emitJobEvent } = await import("../src/workflow/events.js");

let db: Database.Database;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kym-resume-export-test-"));
  db = openDb(dir);
  exportProject.mockReset();
  pollOperation.mockReset();
});

afterEach(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

function seedEpisode() {
  return createEpisode(db, { seedQuery: "test", targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
}

describe("runEditAndExport reclassifies and never duplicates a real export job", () => {
  it("reclassifies a stale needs_confirmation (no real confirmationUrl ever recorded) as failed, then retries instead of blocking forever", async () => {
    const ep = seedEpisode();
    const stale = createProviderRequest(db, { episodeId: ep.id, provider: "invideo", operation: "export" });
    updateProviderRequest(db, stale.id, { status: "needs_confirmation" });
    // No job_event with a real confirmationUrl was ever recorded — exactly the real bug.
    emitJobEvent(db, {
      episodeId: ep.id,
      stage: "EXPORT",
      type: "needs_review",
      message: "InVideo accepted the export request but returned no downloadable result URL...",
      data: { raw: "Unknown args: projectId, aspectRatio" },
    });

    // No resultUrl/jobRef in this response either — we only care that the stale
    // "needs_confirmation" label did NOT block a fresh attempt from being made.
    exportProject.mockResolvedValue({ isError: false, needsConfirmation: false, text: JSON.stringify({ status: "accepted" }) });

    const result = await runEditAndExport(db, ep.id, "9:16", 15, "https://invideo.test/timeline/abc");
    expect(exportProject).toHaveBeenCalledTimes(1);
    expect(exportProject).toHaveBeenCalledWith("https://invideo.test/timeline/abc", { format: "video" });
    expect((result as { reason?: string }).reason).not.toBe("needs_confirmation");
  });

  it("never submits a duplicate export while a previous job is still polling — checks its real status instead", async () => {
    const ep = seedEpisode();
    const inFlight = createProviderRequest(db, { episodeId: ep.id, provider: "invideo", operation: "export" });
    updateProviderRequest(db, inFlight.id, { status: "polling", remote_id: "job_123" });

    pollOperation.mockResolvedValue({ isError: false, text: JSON.stringify({ status: "rendering" }) });

    const result = await runEditAndExport(db, ep.id, "9:16", 15, "https://invideo.test/timeline/abc");
    expect(exportProject).not.toHaveBeenCalled();
    expect(pollOperation).toHaveBeenCalledWith("export", "job_123");
    expect(result.blocked).toBe(true);
    expect((result as { reason: string }).reason).toBe("in_progress");
  });

  it("classifies a real schema rejection (isError) as a failed export, not an accepted/needs_review one", async () => {
    const ep = seedEpisode();
    exportProject.mockResolvedValue({
      isError: true,
      needsConfirmation: false,
      text: "Unknown: projectId, aspectRatio. Required: url, format.",
    });
    await expect(runEditAndExport(db, ep.id, "9:16", 15, "https://invideo.test/timeline/abc")).rejects.toThrow(/rejected the export call/);
  });
});
