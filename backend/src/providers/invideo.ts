import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import { getValidAccessToken, startDeviceAuthorization, type DeviceAuthStart } from "./invideoAuth.js";

/**
 * Bounded per-call timeout, passed explicitly to the MCP SDK's own RequestOptions.timeout on
 * every call rather than relying on its DEFAULT_REQUEST_TIMEOUT_MSEC (60s, confirmed from the
 * installed SDK's protocol.d.ts) — a slow InVideo response should fail fast enough for ASSETS
 * to fall through to the next provider within a reasonable job duration, not hang for a full
 * minute per attempt.
 */
export const INVIDEO_TOOL_TIMEOUT_MS = 25_000;
/** Bounded additional attempts for calls the caller explicitly marks idempotent/read-only
 * (a search, a get_timeline read) — never applied by default, since a mutation (add_media,
 * edit_timeline, start_upload, export) must never be blindly retried: the caller reconciles
 * real remote state first. */
const DEFAULT_READ_RETRIES = 2;

export class ToolTimeoutError extends Error {
  constructor(
    public readonly toolName: string,
    public readonly elapsedMs: number,
    public readonly timeoutMs: number,
    public readonly attempt: number,
    public readonly maxAttempts: number,
    public readonly sceneId?: string
  ) {
    super(
      `InVideo MCP tool "${toolName}" timed out after ${elapsedMs}ms (configured timeout ${timeoutMs}ms, attempt ${attempt}/${maxAttempts})` +
        (sceneId ? ` while processing scene ${sceneId}` : "")
    );
    this.name = "ToolTimeoutError";
  }
}

const SENSITIVE_ARG_KEY = /token|secret|password|authorization|api[_-]?key/i;
const SIGNED_URL_HINT = /x-amz-signature|signature=|[?&]token=/i;

/** Redacts anything that could leak a credential or a signed-URL token before it reaches a
 * log line — an upload_url in particular carries a real, time-limited AWS signature in its
 * query string. Never used to decide behavior, only to make a safe log string. */
function redactArgsForLog(args: Record<string, unknown>): string {
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (SENSITIVE_ARG_KEY.test(key)) {
      redacted[key] = "[REDACTED]";
      continue;
    }
    if (typeof value === "string") {
      if (SIGNED_URL_HINT.test(value)) {
        try {
          const u = new URL(value);
          redacted[key] = `${u.origin}${u.pathname} [REDACTED query]`;
        } catch {
          redacted[key] = "[REDACTED possible-signed-url]";
        }
      } else if (value.length > 200) {
        redacted[key] = `${value.slice(0, 40)}...[truncated, ${value.length} chars]`;
      } else {
        redacted[key] = value;
      }
    } else {
      redacted[key] = value;
    }
  }
  return JSON.stringify(redacted);
}

export interface InvideoTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

let cachedClient: Client | undefined;
let cachedTools: InvideoTool[] | undefined;

async function connect(): Promise<Client> {
  if (cachedClient) return cachedClient;
  const token = await getValidAccessToken();
  const transport = new StreamableHTTPClientTransport(new URL(env.INVIDEO_MCP_URL), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const client = new Client({ name: "kan-ya-makan-story-studio", version: "0.1.0" });
  await client.connect(transport);
  cachedClient = client;
  return client;
}

export async function listTools(forceRefresh = false): Promise<InvideoTool[]> {
  if (cachedTools && !forceRefresh) return cachedTools;
  const client = await connect();
  const maxAttempts = 1 + DEFAULT_READ_RETRIES;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const startedAt = Date.now();
    try {
      const res = await client.listTools(undefined, { timeout: INVIDEO_TOOL_TIMEOUT_MS });
      cachedTools = res.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      return cachedTools;
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const isTimeout = err instanceof McpError && err.code === ErrorCode.RequestTimeout;
      if (!isTimeout) throw err;
      // eslint-disable-next-line no-console
      console.error(`[invideo] tool timeout: tool=list_tools elapsedMs=${elapsedMs} timeoutMs=${INVIDEO_TOOL_TIMEOUT_MS} attempt=${attempt}/${maxAttempts}`);
      if (attempt < maxAttempts) continue;
      throw new ToolTimeoutError("list_tools", elapsedMs, INVIDEO_TOOL_TIMEOUT_MS, attempt, maxAttempts);
    }
  }
  /* istanbul ignore next -- unreachable: the loop above always returns or throws */
  throw new Error("unreachable");
}

/** Finds a discovered tool whose name contains one of the given hints, without inventing tool names. */
export function findToolByHints(tools: InvideoTool[], hints: string[]): InvideoTool | undefined {
  return tools.find((t) => hints.some((h) => t.name.toLowerCase().includes(h.toLowerCase())));
}

interface ToolSchemaShape {
  required: string[];
  properties: Record<string, unknown>;
  additionalPropertiesAllowed: boolean;
}

function toolSchemaShape(tool: InvideoTool): ToolSchemaShape {
  const schema = (tool.inputSchema ?? {}) as { required?: string[]; properties?: Record<string, unknown>; additionalProperties?: unknown };
  return {
    required: schema.required ?? [],
    properties: schema.properties ?? {},
    additionalPropertiesAllowed: schema.additionalProperties !== false,
  };
}

/**
 * Checks outgoing args against the tool's own live inputSchema before calling it — the exact
 * gap that let a call with made-up argument names (projectId/aspectRatio) reach InVideo's real
 * export tool and get rejected, while our own code still went on to call it "accepted". This
 * is a structural shape check (unknown/required top-level keys), not full JSON-Schema validation.
 */
export function validateToolArgs(tool: InvideoTool, args: Record<string, unknown>): void {
  const { required, properties, additionalPropertiesAllowed } = toolSchemaShape(tool);
  const allowedKeys = Object.keys(properties);
  const unknown = allowedKeys.length > 0 ? Object.keys(args).filter((k) => !allowedKeys.includes(k)) : [];
  const missing = required.filter((k) => args[k] === undefined);
  if ((!additionalPropertiesAllowed && unknown.length > 0) || missing.length > 0) {
    throw new ProviderError(
      "invideo",
      "schema-validation",
      `Tool "${tool.name}" rejected locally against its own live schema before calling it — ` +
        `Unknown: ${unknown.join(", ") || "none"}. Missing required: ${missing.join(", ") || "none"}. ` +
        `Allowed: ${allowedKeys.join(", ") || "(schema has no declared properties)"}.`,
      false
    );
  }
}

export interface ToolCallResult {
  isError: boolean;
  needsConfirmation: boolean;
  confirmationUrl?: string;
  raw: unknown;
  text?: string;
}

export interface CallToolOptions {
  tools?: InvideoTool[];
  /** Per-call timeout in ms, passed straight to the MCP SDK's RequestOptions.timeout. Defaults
   * to INVIDEO_TOOL_TIMEOUT_MS, never the SDK's own 60s default, so a hang fails fast. */
  timeoutMs?: number;
  /** Bounded extra attempts after a request-timeout, for calls the caller has confirmed are
   * idempotent/read-only (a search, a get_timeline read) — 0 for anything that mutates remote
   * state, since a blind retry there could duplicate a real side effect. Default 0. */
  retries?: number;
  /** For logging only — the scene this call was made on behalf of, if any. */
  sceneId?: string;
}

export async function callTool(name: string, args: Record<string, unknown>, opts: CallToolOptions = {}): Promise<ToolCallResult> {
  const tools = opts.tools ?? (await listTools());
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    throw new ProviderError(
      "invideo",
      "tool-call",
      `Tool "${name}" was not found in this MCP server's discovered tool list (${tools.map((t) => t.name).join(", ") || "none"})`,
      false,
      "Re-check docs.invideo.io/reference/mcp-tools for the current tool name"
    );
  }
  validateToolArgs(tool, args);
  const client = await connect();
  const timeoutMs = opts.timeoutMs ?? INVIDEO_TOOL_TIMEOUT_MS;
  const maxAttempts = 1 + Math.max(0, opts.retries ?? 0);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const startedAt = Date.now();
    try {
      const res = (await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs })) as {
        isError?: boolean;
        content?: { type: string; text?: string }[];
      };
      const textBlocks = (res.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
      const text = textBlocks.join("\n");
      const { needsConfirmation, confirmationUrl, toolRefused } = parseToolResultText(text);
      return { isError: Boolean(res.isError) || toolRefused, needsConfirmation, confirmationUrl, raw: res, text };
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const isTimeout = err instanceof McpError && err.code === ErrorCode.RequestTimeout;
      if (!isTimeout) throw err; // never retry or reclassify a non-timeout failure
      // eslint-disable-next-line no-console
      console.error(
        `[invideo] tool timeout: tool=${name} elapsedMs=${elapsedMs} timeoutMs=${timeoutMs} attempt=${attempt}/${maxAttempts}` +
          (opts.sceneId ? ` sceneId=${opts.sceneId}` : "") +
          ` args=${redactArgsForLog(args)}`
      );
      if (attempt < maxAttempts) continue; // bounded retry, read-only calls only (opts.retries)
      throw new ToolTimeoutError(name, elapsedMs, timeoutMs, attempt, maxAttempts, opts.sceneId);
    }
  }
  /* istanbul ignore next -- unreachable: the loop above always returns or throws */
  throw new Error("unreachable");
}

/**
 * The documented needs_confirmation provider status, and a tool-level refusal, both surface
 * as structured/text content rather than a protocol-level flag. Confirmed live: get_timeline
 * and export both answered a "no_timeline" refusal as an ordinary HTTP-200 MCP result with
 * isError left false at the protocol level — the server-side error is only visible in this
 * text. A refusal must be treated as exactly as real a failure as a protocol-level isError,
 * never as an empty/soft result. Exported standalone so this detection is unit-testable
 * without a live MCP connection.
 */
export function parseToolResultText(text: string): { needsConfirmation: boolean; confirmationUrl?: string; toolRefused: boolean } {
  try {
    const parsed = JSON.parse(text) as { status?: string; confirmation_url?: string; confirmationUrl?: string; code?: string; message?: string };
    if (parsed.status === "needs_confirmation") {
      return { needsConfirmation: true, confirmationUrl: parsed.confirmation_url ?? parsed.confirmationUrl, toolRefused: false };
    }
    if (parsed.status === "refused" || parsed.status === "error" || parsed.status === "failed") {
      return { needsConfirmation: false, toolRefused: true };
    }
    return { needsConfirmation: false, toolRefused: false };
  } catch {
    return { needsConfirmation: /needs_confirmation/i.test(text), toolRefused: false };
  }
}

export function isConfigured(): boolean {
  return true; // InVideo auth is a device/OAuth flow, not a static env key
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  try {
    const token = await getValidAccessToken();
    if (!token) {
      return {
        provider: "invideo",
        state: "unauthorized",
        lastCheckedAt: new Date().toISOString(),
        lastError: "No valid access token stored. Start device authorization from Connections & Settings.",
        details: {},
      };
    }
    const tools = await listTools(true);
    const expected = ["search_library", "add_media"];
    const missing = expected.filter((e) => !tools.some((t) => t.name === e));
    if (missing.length > 0) {
      return {
        provider: "invideo",
        state: "unsupported",
        lastCheckedAt: new Date().toISOString(),
        lastError: `Expected tool(s) not found on this MCP server: ${missing.join(", ")}. Discovered: ${tools.map((t) => t.name).join(", ") || "none"}`,
        details: { discoveredTools: tools.map((t) => t.name) },
      };
    }
    return {
      provider: "invideo",
      state: "connected",
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      details: { discoveredTools: tools.map((t) => t.name) },
    };
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err);
    return {
      provider: "invideo",
      state: /401|unauthoriz/i.test(msg) ? "unauthorized" : "error",
      lastCheckedAt: new Date().toISOString(),
      lastError: msg,
      details: {},
    };
  }
}

export async function beginDeviceAuthorization(): Promise<DeviceAuthStart> {
  return startDeviceAuthorization();
}

/**
 * search_library's real live schema (confirmed by a local rejection: "Missing required: url,
 * library") requires both an Invideo project URL and a library name — it is never callable
 * with just a free-text query. `projectUrl` must be the real URL persisted from new_project
 * (via ensureInvideoProjectUrl), never a fabricated or local identifier. `library` is one of
 * the values the live schema documents: stock_video, stock_image, stock_music, or
 * `<model>_voices`.
 */
export async function searchStockLibrary(
  projectUrl: string,
  library: string,
  query: string,
  extra: Record<string, unknown> = {},
  opts: { sceneId?: string } = {}
): Promise<ToolCallResult> {
  // A search is read-only and idempotent — re-running it after a timeout never duplicates a
  // side effect, so a bounded retry here is safe (never applied to add_media/edit_timeline/
  // start_upload/export, which mutate remote state and must be reconciled, not blindly retried).
  return callTool("search_library", { url: projectUrl, library, query, ...extra }, { retries: DEFAULT_READ_RETRIES, sceneId: opts.sceneId });
}

/**
 * Creates a new Invideo project. Every other project-scoped tool (search_library, add_media,
 * new_timeline, export, get_timeline...) needs this project's own URL, which only this call
 * can produce — it is read from the tool's real response, never fabricated.
 */
export async function createProject(title: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("new_project", { title }, { tools });
}

/**
 * Adds media to the project — NOT to a timeline's track; confirmed live, this only ever adds
 * to a media bin or creates a brand-new page/sequence, never places a clip. What it does
 * depends entirely on which kind of URL is passed: a *timeline's own URL* (e.g.
 * `.../tree/main/seq-1.1`, from get_timeline) adds the result to that timeline's media bin;
 * the *bare project URL* is treated as "a page's URL" and creates a whole separate
 * page/thread/sequence instead — this was the actual root cause of clips never reaching the
 * exportable timeline (they landed as orphaned, already-paid-for sequences on page 1 instead).
 * Always pass the real timeline URL here, never the bare project URL, once one exists.
 * The real attachment is one of `stock` ("a stock result's id from search_library, in this
 * project"), `media_url` (a public http(s) URL, a YouTube link, or a file already in this
 * project's assets), `upload_id`, or `file`. The caller picks which of those fields apply;
 * none is invented here. A `stock` attachment is expected to consume the search result's
 * listed credit cost — never call this purely to verify a fix.
 */
export async function addMedia(timelineUrl: string, extra: Record<string, unknown>): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("add_media", { url: timelineUrl, ...extra }, { tools });
}

/**
 * Creates a timeline in the project, sized to the episode's chosen aspect ratio. Confirmed
 * live: InVideo's own "no_timeline" refusal from get_timeline/export explicitly says
 * "new_edit makes one" — not new_timeline, which shares an identical input schema and would
 * otherwise have been indistinguishable from the real tool to call.
 */
export async function createTimeline(projectUrl: string, widthPx: number, heightPx: number, name?: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("new_edit", { url: projectUrl, width: widthPx, height: heightPx, ...(name ? { name } : {}) }, { tools });
}

/**
 * Reads the project's real timeline overview — used to reconcile existing resources before
 * creating or re-populating a timeline, so a resume never duplicates already-attached media.
 * A "no_timeline" refusal (now correctly surfaced as isError via callTool's refusal check)
 * means no timeline exists yet, not a transport failure.
 */
export async function getTimelineOverview(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("get_timeline", { url: projectUrl }, { tools, retries: DEFAULT_READ_RETRIES });
}

/**
 * Reads the real clip collection on the project's main timeline — the actual signal for
 * "media has already been attached", used to avoid re-running add_media (and re-spending
 * credits) on resume. A "no_timeline" refusal (isError, via callTool's refusal check) means no
 * timeline exists at all yet, which is different from an existing-but-empty one.
 */
export async function getTimelineClips(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("get_timeline", { url: projectUrl, mode: "collection", collection: "clip" }, { tools, retries: DEFAULT_READ_RETRIES });
}

/** The real narration/voice-over clips on the timeline's audio tracks — a separate collection
 * from video clips; EDIT completion requires checking both, never video clips alone. */
export async function getTimelineAudioClips(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("get_timeline", { url: projectUrl, mode: "collection", collection: "audio_clip" }, { tools, retries: DEFAULT_READ_RETRIES });
}

export async function getTimelineTracks(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("get_timeline", { url: projectUrl, mode: "collection", collection: "track" }, { tools, retries: DEFAULT_READ_RETRIES });
}

export async function getTimelineAudioTracks(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("get_timeline", { url: projectUrl, mode: "collection", collection: "audio_track" }, { tools, retries: DEFAULT_READ_RETRIES });
}

/** Structural-only check (dangling references, inverted ranges) — confirmed live that it can
 * return ok:true for a completely empty timeline, so it is never used alone to decide EDIT is
 * complete; it only supplements the real clip/audio_clip counts. */
export async function checkTimeline(projectUrl: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("check_timeline", { url: projectUrl }, { tools, retries: DEFAULT_READ_RETRIES });
}

/**
 * Reads what a URL points to — for a project, its notebook pages/threads/sequences with
 * their real status and kind. Used to find already-completed stock-media sequences (from an
 * `add_media` call that landed on the project's first page instead of the timeline's bin —
 * the exact bug this reconciles) without spending anything to re-fetch them.
 */
export async function readProject(url: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("read", { url }, { tools, retries: DEFAULT_READ_RETRIES });
}

/**
 * Starts a direct, single-PUT upload (files here are always well under 5GB) and returns
 * {upload_id, upload_url}. The caller PUTs the real file bytes to upload_url itself, then
 * passes upload_id to addMedia — never complete_upload, which is only for the multipart path.
 */
export async function startUpload(fileName: string, sizeBytes: number): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("start_upload", { file_name: fileName, size: sizeBytes }, { tools });
}

/**
 * Applies a batch of real timeline operations (insert_media, place_media, add_track, ...).
 * Confirmed live: add_media only adds a stock/media_url/upload reference to a timeline's
 * media bin (or, worse, creates a whole separate page/sequence if given a non-timeline URL) —
 * it never places anything on a track. edit_timeline is the only tool that actually puts a
 * clip on a track, which is what EXPORT reads. `timeline_id` and each op's fields come from
 * get_timeline/timeline_catalog — never invented.
 */
export async function editTimeline(url: string, timelineId: string, operations: Record<string, unknown>[]): Promise<ToolCallResult> {
  const tools = await listTools(true);
  return callTool("edit_timeline", { url, timeline_id: timelineId, operations }, { tools });
}

/**
 * Exports the already-persisted timeline. InVideo's real export tool (confirmed via a live
 * rejection) takes {url, format, options?, idempotency_key?} — not a projectId/aspectRatio
 * pair, which were both invented and never what the tool actually wanted. `timelineUrl` must
 * be the real, previously-persisted project/timeline URL (e.g. from addMedia's response),
 * never a fabricated reference such as this app's own episode ID.
 */
export async function exportProject(timelineUrl: string, extra: Record<string, unknown> = {}): Promise<ToolCallResult> {
  const tools = await listTools(true); // reload live schemas — never trust a stale cache for this call
  const exportTool = findToolByHints(tools, ["export"]);
  if (!exportTool) {
    throw new ProviderError(
      "invideo",
      "export",
      `No export-capable tool discovered on this MCP server (have: ${tools.map((t) => t.name).join(", ") || "none"})`,
      false,
      "Check docs.invideo.io/reference/mcp-tools for the current export tool name"
    );
  }
  return callTool(exportTool.name, { url: timelineUrl, format: "video", ...extra }, { tools });
}

/** Polls a job/card URL or operation reference returned by a prior call, until the tool
 * itself reports completion — never assumes a download URL is ready immediately. */
export async function pollOperation(toolNameHint: string, jobRef: string): Promise<ToolCallResult> {
  const tools = await listTools(true);
  const pollTool = findToolByHints(tools, [toolNameHint, "status", "get"]);
  if (!pollTool) {
    throw new ProviderError("invideo", "poll", `No status/poll tool discovered for "${toolNameHint}"`, false);
  }
  const { required, properties } = toolSchemaShape(pollTool);
  const candidateFields = ["url", "job_id", "jobId", "operation_id", "operationId", "card_url", "cardUrl", "id"];
  const field = candidateFields.find((f) => f in properties) ?? required[0];
  if (!field) {
    throw new ProviderError(
      "invideo",
      "poll",
      `Poll tool "${pollTool.name}" has no recognizable reference field in its schema (properties: ${Object.keys(properties).join(", ") || "none"})`,
      false
    );
  }
  return callTool(pollTool.name, { [field]: jobRef }, { tools });
}
