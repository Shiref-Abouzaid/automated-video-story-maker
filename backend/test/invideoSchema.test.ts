import { describe, it, expect } from "vitest";
import { validateToolArgs, parseToolResultText, type InvideoTool } from "../src/providers/invideo.js";

const exportTool: InvideoTool = {
  name: "export_video",
  inputSchema: {
    type: "object",
    required: ["url", "format"],
    properties: { url: { type: "string" }, format: { type: "string" }, options: { type: "object" }, idempotency_key: { type: "string" } },
    additionalProperties: false,
  },
};

// The real live schema, confirmed via a local rejection: "Missing required: url, library.
// Allowed: as, cursor, library, query, url."
const searchLibraryTool: InvideoTool = {
  name: "search_library",
  inputSchema: {
    type: "object",
    required: ["url", "library"],
    properties: { as: {}, cursor: {}, library: { maxLength: 128 }, query: { maxLength: 500 }, url: {} },
    additionalProperties: false,
  },
};

describe("validateToolArgs catches exactly the class of bug a live export rejection exposed", () => {
  it("rejects the old invented shape (projectId/aspectRatio) locally, before ever calling the tool", () => {
    expect(() => validateToolArgs(exportTool, { projectId: "ep_123", aspectRatio: "16:9" })).toThrow(/Unknown: projectId, aspectRatio/);
  });

  it("accepts the real confirmed shape", () => {
    expect(() => validateToolArgs(exportTool, { url: "https://invideo.io/timeline/abc", format: "video" })).not.toThrow();
  });

  it("rejects a call missing a required field", () => {
    expect(() => validateToolArgs(exportTool, { format: "video" })).toThrow(/Missing required: url/);
  });

  it("allows extra properties when the schema doesn't set additionalProperties: false", () => {
    const lenientTool: InvideoTool = { name: "search_library", inputSchema: { properties: { query: {} }, required: ["query"] } };
    expect(() => validateToolArgs(lenientTool, { query: "sea", extraHint: "whatever" })).not.toThrow();
  });
});

describe("search_library argument construction against its real confirmed schema", () => {
  it("rejects the old query-only call that reached InVideo and was refused live", () => {
    expect(() => validateToolArgs(searchLibraryTool, { query: "ocean" })).toThrow(/Missing required: url, library/);
  });

  it("rejects a local project id in place of a real Invideo URL (still just a string, but the real fix is at the call site, not the schema check)", () => {
    // validateToolArgs only checks shape, not content — this documents that the caller, not
    // the schema check, is responsible for passing a real Invideo URL rather than a local id.
    expect(() => validateToolArgs(searchLibraryTool, { url: "ep_e594k451d9vp", library: "stock_video", query: "ocean" })).not.toThrow();
  });

  it("accepts the real confirmed shape", () => {
    expect(() =>
      validateToolArgs(searchLibraryTool, { url: "https://invideo.io/@acme/launch-reel", library: "stock_video", query: "ocean" })
    ).not.toThrow();
  });
});

describe("parseToolResultText detects a tool-level refusal even on an HTTP-200 MCP result", () => {
  it("flags the real observed no_timeline refusal as a failure, not a soft/empty result", () => {
    const real = JSON.stringify({
      as: "kan-ya-makan-story-studi-shiref",
      code: "no_timeline",
      message: "There is no timeline at that URL yet. new_edit makes one.",
      status: "refused",
    });
    const result = parseToolResultText(real);
    expect(result.toolRefused).toBe(true);
    expect(result.needsConfirmation).toBe(false);
  });

  it("still detects a genuine needs_confirmation status distinctly from a refusal", () => {
    const result = parseToolResultText(JSON.stringify({ status: "needs_confirmation", confirmation_url: "https://invideo.io/confirm/abc" }));
    expect(result.needsConfirmation).toBe(true);
    expect(result.toolRefused).toBe(false);
    expect(result.confirmationUrl).toBe("https://invideo.io/confirm/abc");
  });

  it("does not flag a normal successful result as refused", () => {
    const result = parseToolResultText(JSON.stringify({ items: [{ id: "M1" }] }));
    expect(result.toolRefused).toBe(false);
    expect(result.needsConfirmation).toBe(false);
  });
});
