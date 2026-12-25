import { describe, it, expect, vi, beforeEach } from "vitest";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";

vi.mock("../src/providers/invideoAuth.js", () => ({
  loadStoredToken: () => ({ accessToken: "fake", refreshToken: "fake", expiresAt: Date.now() + 1e9 }),
  getValidAccessToken: async () => "fake",
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: vi.fn(),
}));

const callToolMock = vi.fn();
const listToolsMock = vi.fn();
const connectMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  // A regular function, not an arrow function — new Client(...) requires something
  // constructible, and returning an object from it overrides the constructed `this`.
  Client: vi.fn().mockImplementation(function MockClient() {
    return { connect: connectMock, callTool: callToolMock, listTools: listToolsMock };
  }),
}));

const SEARCH_TOOL = {
  name: "search_library",
  inputSchema: { required: ["url", "library"], properties: { url: {}, library: {}, query: {} }, additionalProperties: false },
};

beforeEach(() => {
  vi.resetModules();
  callToolMock.mockReset();
  listToolsMock.mockReset().mockResolvedValue({ tools: [SEARCH_TOOL] });
  connectMock.mockReset().mockResolvedValue(undefined);
});

describe("invideo.callTool applies a bounded per-call timeout, passed to the MCP SDK's own RequestOptions", () => {
  it("passes an explicit timeout to client.callTool rather than relying on the SDK's 60s default", async () => {
    const { callTool, INVIDEO_TOOL_TIMEOUT_MS } = await import("../src/providers/invideo.js");
    callToolMock.mockResolvedValue({ isError: false, content: [{ type: "text", text: "{}" }] });

    await callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" });

    expect(callToolMock).toHaveBeenCalledTimes(1);
    const [, , options] = callToolMock.mock.calls[0]!;
    expect(options).toEqual(expect.objectContaining({ timeout: INVIDEO_TOOL_TIMEOUT_MS }));
  });

  it("never retries a non-timeout failure (e.g. a real tool refusal surfaced as an SDK error)", async () => {
    const { callTool } = await import("../src/providers/invideo.js");
    callToolMock.mockRejectedValue(new Error("some other transport failure"));

    await expect(
      callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" }, { retries: 2 })
    ).rejects.toThrow(/some other transport failure/);
    expect(callToolMock).toHaveBeenCalledTimes(1); // no retry attempted for a non-timeout error
  });

  it("retries a request-timeout up to the bounded count, then raises ToolTimeoutError with the real tool/elapsed/timeout/scene details", async () => {
    const { callTool, ToolTimeoutError } = await import("../src/providers/invideo.js");
    callToolMock.mockRejectedValue(new McpError(ErrorCode.RequestTimeout, "Request timed out"));

    await expect(
      callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" }, { retries: 2, sceneId: "scene_abc" })
    ).rejects.toThrow(ToolTimeoutError);
    // 1 initial attempt + 2 retries = 3 total attempts, all against the same tool.
    expect(callToolMock).toHaveBeenCalledTimes(3);

    callToolMock.mockClear();
    callToolMock.mockRejectedValue(new McpError(ErrorCode.RequestTimeout, "Request timed out"));
    try {
      await callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" }, { retries: 2, sceneId: "scene_abc" });
      throw new Error("expected callTool to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolTimeoutError);
      const timeoutErr = err as InstanceType<typeof ToolTimeoutError>;
      expect(timeoutErr.toolName).toBe("search_library");
      expect(timeoutErr.sceneId).toBe("scene_abc");
      expect(timeoutErr.attempt).toBe(3);
      expect(timeoutErr.maxAttempts).toBe(3);
    }
  });

  it("succeeds on a later attempt within the bounded retry count without raising anything", async () => {
    const { callTool } = await import("../src/providers/invideo.js");
    callToolMock
      .mockRejectedValueOnce(new McpError(ErrorCode.RequestTimeout, "Request timed out"))
      .mockResolvedValueOnce({ isError: false, content: [{ type: "text", text: JSON.stringify({ items: [{ id: "M1" }] }) }] });

    const result = await callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" }, { retries: 2 });
    expect(callToolMock).toHaveBeenCalledTimes(2);
    expect(result.isError).toBe(false);
    expect(result.text).toContain("M1");
  });

  it("applies zero retries by default (a mutation must never be blindly retried after a timeout)", async () => {
    const { callTool, ToolTimeoutError } = await import("../src/providers/invideo.js");
    callToolMock.mockRejectedValue(new McpError(ErrorCode.RequestTimeout, "Request timed out"));

    await expect(callTool("search_library", { url: "https://invideo.io/@acme/proj", library: "stock_video", query: "ocean" })).rejects.toThrow(ToolTimeoutError);
    expect(callToolMock).toHaveBeenCalledTimes(1); // no retries option given -> exactly one attempt
  });
});
