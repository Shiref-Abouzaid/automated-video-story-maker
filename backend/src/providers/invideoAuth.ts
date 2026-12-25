import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { ProviderError } from "./types.js";

export interface StoredToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // epoch ms
  clientId: string;
  scope?: string;
}

export interface AuthServerMetadata {
  authorization_endpoint?: string;
  token_endpoint: string;
  registration_endpoint?: string;
  device_authorization_endpoint?: string;
  grant_types_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface ProtectedResourceMetadata {
  authorization_servers: string[];
  resource?: string;
  /** InVideo's own documented extension for headless/no-browser agents (see mcp.invideo.io/mcp/agents.md#no-browser). */
  invideo_device_authorization?: {
    client_id: string;
    device_authorization_endpoint: string;
    guide?: string;
    cli_client_id?: string;
  };
}

function tokenPath(): string {
  return join(env.INVIDEO_AUTH_DIR, "token.json");
}
function clientRegPath(): string {
  return join(env.INVIDEO_AUTH_DIR, "client-registration.json");
}

export function loadStoredToken(): StoredToken | undefined {
  const p = tokenPath();
  if (!existsSync(p)) return undefined;
  return JSON.parse(readFileSync(p, "utf8")) as StoredToken;
}

function saveStoredToken(t: StoredToken): void {
  mkdirSync(env.INVIDEO_AUTH_DIR, { recursive: true });
  writeFileSync(tokenPath(), JSON.stringify(t, null, 2));
}

export function clearStoredToken(): void {
  if (existsSync(tokenPath())) writeFileSync(tokenPath(), "");
}

/**
 * Discovers OAuth metadata from the MCP resource server and its authorization server,
 * per RFC9728 (protected resource metadata) and RFC8414 (authorization server metadata).
 * Never hardcodes a client ID or endpoint beyond the documented MCP URL itself — the
 * protected-resource metadata is fetched fresh every call, and any client ID used comes
 * from that live response (InVideo's own `invideo_device_authorization.client_id`, a
 * documented field for headless agents — see mcp.invideo.io/mcp/agents.md#no-browser —
 * not a value saved from a previous run).
 */
export async function discoverOAuthMetadata(): Promise<{ resource: ProtectedResourceMetadata; authServer: AuthServerMetadata }> {
  const mcpUrl = new URL(env.INVIDEO_MCP_URL);
  // RFC9728 path-aware resource metadata: the well-known path carries the resource's own path suffix.
  const resourceMetaUrl = new URL(`/.well-known/oauth-protected-resource${mcpUrl.pathname}`, mcpUrl.origin);
  const resourceRes = await fetch(resourceMetaUrl);
  if (!resourceRes.ok) {
    throw new ProviderError(
      "invideo",
      "oauth-discovery",
      `Protected resource metadata fetch failed: HTTP ${resourceRes.status} at ${resourceMetaUrl}`,
      false,
      "Verify INVIDEO_MCP_URL and InVideo's current MCP auth documentation"
    );
  }
  const resource = (await resourceRes.json()) as ProtectedResourceMetadata;
  const authServerBase = resource.authorization_servers?.[0];
  if (!authServerBase) {
    throw new ProviderError("invideo", "oauth-discovery", "No authorization_servers listed in protected resource metadata", false);
  }
  const authMetaUrl = new URL("/.well-known/oauth-authorization-server", authServerBase);
  const authRes = await fetch(authMetaUrl);
  if (!authRes.ok) {
    throw new ProviderError("invideo", "oauth-discovery", `Authorization server metadata fetch failed: HTTP ${authRes.status} at ${authMetaUrl}`, false);
  }
  const authServer = (await authRes.json()) as AuthServerMetadata;
  return { resource, authServer };
}

/**
 * Resolves (clientId, deviceAuthorizationEndpoint) for the device flow. InVideo's protected-
 * resource metadata carries a dedicated `invideo_device_authorization` block specifically for
 * this case (no dynamic registration needed, and indeed InVideo's /oauth/register rejects it
 * with HTTP 400) — use that when present, per their documented no-browser flow. Only if that
 * field is absent do we fall back to RFC7591 dynamic client registration against the
 * authorization server's own registration_endpoint.
 */
async function resolveDeviceClient(
  resource: ProtectedResourceMetadata,
  authServer: AuthServerMetadata
): Promise<{ clientId: string; deviceAuthorizationEndpoint: string }> {
  if (resource.invideo_device_authorization) {
    return {
      clientId: resource.invideo_device_authorization.client_id,
      deviceAuthorizationEndpoint: resource.invideo_device_authorization.device_authorization_endpoint,
    };
  }
  if (!authServer.device_authorization_endpoint) {
    throw new ProviderError("invideo", "oauth-device", "No device_authorization_endpoint advertised by either the resource or authorization server metadata", false);
  }
  if (existsSync(clientRegPath())) {
    const reg = JSON.parse(readFileSync(clientRegPath(), "utf8")) as { client_id: string };
    return { clientId: reg.client_id, deviceAuthorizationEndpoint: authServer.device_authorization_endpoint };
  }
  if (!authServer.registration_endpoint) {
    throw new ProviderError("invideo", "oauth-register", "Authorization server does not advertise a registration_endpoint", false);
  }
  const res = await fetch(authServer.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Kan Ya Makan Story Studio (personal, local)",
      grant_types: ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) {
    throw new ProviderError("invideo", "oauth-register", `Dynamic client registration failed: HTTP ${res.status}`, false);
  }
  const reg = (await res.json()) as { client_id: string };
  mkdirSync(env.INVIDEO_AUTH_DIR, { recursive: true });
  writeFileSync(clientRegPath(), JSON.stringify(reg, null, 2));
  return { clientId: reg.client_id, deviceAuthorizationEndpoint: authServer.device_authorization_endpoint };
}

export interface DeviceAuthStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  clientId: string;
  tokenEndpoint: string;
}

/** Step 1 of RFC8628 device authorization. Call startDeviceAuthorization, show the URL/code to the owner, then pollDeviceToken. */
export async function startDeviceAuthorization(): Promise<DeviceAuthStart> {
  const { resource, authServer } = await discoverOAuthMetadata();
  const { clientId, deviceAuthorizationEndpoint } = await resolveDeviceClient(resource, authServer);
  const res = await fetch(deviceAuthorizationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new ProviderError("invideo", "oauth-device", `Device authorization request failed: HTTP ${res.status}: ${errBody}`, false);
  }
  const body = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    interval?: number;
    expires_in: number;
  };
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    verificationUriComplete: body.verification_uri_complete,
    intervalSeconds: body.interval ?? 5,
    expiresInSeconds: body.expires_in,
    clientId,
    tokenEndpoint: authServer.token_endpoint,
  };
}

export type DevicePollResult =
  | { status: "authorized"; token: StoredToken }
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "denied" }
  | { status: "expired" };

/** Step 2: call once per interval (the caller owns the timing; this never sleeps internally). */
export async function pollDeviceToken(start: DeviceAuthStart): Promise<DevicePollResult> {
  const res = await fetch(start.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: start.deviceCode,
      client_id: start.clientId,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (res.ok && body.access_token) {
    const token: StoredToken = {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
      clientId: start.clientId,
      scope: body.scope,
    };
    saveStoredToken(token);
    return { status: "authorized", token };
  }
  switch (body.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "slow_down" };
    case "access_denied":
      return { status: "denied" };
    case "expired_token":
      return { status: "expired" };
    default:
      throw new ProviderError("invideo", "oauth-device-poll", `Unexpected token error: ${body.error ?? res.status}`, false);
  }
}

export async function refreshAccessToken(): Promise<StoredToken | undefined> {
  const stored = loadStoredToken();
  if (!stored?.refreshToken) return undefined;
  const { authServer } = await discoverOAuthMetadata();
  const res = await fetch(authServer.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: stored.refreshToken,
      client_id: stored.clientId,
    }),
  });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  const token: StoredToken = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? stored.refreshToken,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    clientId: stored.clientId,
  };
  saveStoredToken(token);
  return token;
}

export async function getValidAccessToken(): Promise<string | undefined> {
  let stored = loadStoredToken();
  if (!stored) return undefined;
  if (stored.expiresAt - Date.now() < 60_000) {
    stored = (await refreshAccessToken()) ?? stored;
  }
  return stored.expiresAt > Date.now() ? stored.accessToken : undefined;
}
