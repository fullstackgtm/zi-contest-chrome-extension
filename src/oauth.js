// OAuth 2.1 sign-in to the ZoomInfo MCP server, the way the MCP authorization
// spec describes it:
//
//   1. Protected resource metadata (RFC 9728) names the authorization server.
//   2. Authorization server metadata (RFC 8414) gives the endpoints.
//   3. Dynamic client registration (RFC 7591) gets a client_id/secret, unless
//      the user pasted one.
//   4. Authorization code + PKCE (S256), with `resource` (RFC 8707).
//   5. Refresh tokens (offline_access) keep the session alive.
//
// No chrome.* calls here. The service worker supplies `fetch` and the browser
// step (chrome.identity.launchWebAuthFlow), so this file runs under Node tests.
//
// Checked against the live server on 2026-12-07: discovery and the endpoints
// below are real. Registration refuses client names that ZoomInfo hasn't put on
// its "approved vendors" list, so `registerClient` reports that case as its own
// error kind.

export const MCP_RESOURCE = "https://mcp.zoominfo.com/mcp";
export const DEFAULT_CLIENT_NAME = "LinkedX";
const WANTED_SCOPES = ["openid", "profile", "email", "offline_access", "zi_mcp", "api:data:mcp"];

export class AuthError extends Error {
  /** @param {"discovery"|"vendor"|"register"|"cancelled"|"state"|"denied"|"token"|"refresh"|"network"|"rate"|"signed-out"} kind */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

async function getJson(fetchFn, url) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
  if (!res.ok) throw new AuthError("discovery", `GET ${url} → HTTP ${res.status}`);
  return res.json();
}

/** Finds the authorization server for an MCP endpoint and reads its metadata. */
export async function discover(fetchFn, resource = MCP_RESOURCE) {
  const u = new URL(resource);
  const prmUrls = [
    `${u.origin}/.well-known/oauth-protected-resource${u.pathname === "/" ? "" : u.pathname}`,
    `${u.origin}/.well-known/oauth-protected-resource`,
  ];
  let prm;
  for (const url of prmUrls) {
    try {
      prm = await getJson(fetchFn, url);
      break;
    } catch { /* try the next one */ }
  }
  const issuer = prm?.authorization_servers?.[0] || u.origin;
  const iss = new URL(issuer);
  const asUrls = [
    `${iss.origin}/.well-known/oauth-authorization-server${iss.pathname === "/" ? "" : iss.pathname}`,
    `${iss.origin}/.well-known/openid-configuration${iss.pathname === "/" ? "" : iss.pathname}`,
  ];
  let as;
  for (const url of asUrls) {
    try {
      as = await getJson(fetchFn, url);
      break;
    } catch { /* try the next one */ }
  }
  if (!as?.authorization_endpoint || !as?.token_endpoint) {
    throw new AuthError("discovery", `No OAuth metadata found for ${issuer}`);
  }
  const offered = prm?.scopes_supported || as.scopes_supported || [];
  const scopes = WANTED_SCOPES.filter((s) => !offered.length || offered.includes(s));
  return {
    resource: prm?.resource || resource,
    issuer: as.issuer || issuer,
    authorizationEndpoint: as.authorization_endpoint,
    tokenEndpoint: as.token_endpoint,
    registrationEndpoint: as.registration_endpoint,
    revocationEndpoint: as.revocation_endpoint,
    authMethods: as.token_endpoint_auth_methods_supported || ["client_secret_basic"],
    scope: scopes.join(" "),
  };
}

/** Dynamic client registration. One client per install and redirect URI. */
export async function registerClient(fetchFn, meta, { redirectUri, clientName = DEFAULT_CLIENT_NAME }) {
  if (!meta.registrationEndpoint) {
    throw new AuthError("register", "ZoomInfo doesn't offer client registration here. Paste a client ID in Settings.");
  }
  // Prefer a public client if the server allows it; ZoomInfo's token endpoint
  // only lists the secret-based methods, so we usually get a secret back.
  const method = meta.authMethods.includes("none") ? "none" : meta.authMethods.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic";
  const res = await fetchFn(meta.registrationEndpoint, {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: meta.scope,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.client_id) {
    const desc = body.error_description || body.error || `HTTP ${res.status}`;
    if (/approved vendor/i.test(desc)) {
      throw new AuthError("vendor", "ZoomInfo requires an approved client. Enter your issued client ID in Settings → Advanced connection settings, then try again.");
    }
    throw new AuthError("register", `Client registration failed: ${desc}`);
  }
  return {
    clientId: body.client_id,
    clientSecret: body.client_secret || "",
    authMethod: body.token_endpoint_auth_method || method,
    redirectUri,
    clientName,
    registeredAt: Date.now(),
  };
}

// ------------------------------------------------------------------ PKCE

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomString(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

// ZoomInfo's Okta treats any token request that carries an Origin header as
// coming from a browser, and then demands PKCE on a code that ZoomInfo's MCP
// login didn't bind to our challenge ("Browser requests to the token endpoint
// must use Proof Key for Code Exchange"). Our token calls are confidential-
// client calls (client secret), so the service worker drops Origin on them
// with a declarativeNetRequest session rule. Scoped to this extension's own
// requests (tabIds -1, initiator = our ID) and to exactly these endpoints.
// Sending sign-in straight to Okta instead gets past that, but ZoomInfo then
// fails with "verifyAndUpdateUserContextToken: create user session error".
export const ORIGIN_RULE_ID = 4201;
export function originStripRule(meta, extensionId) {
  const urls = [meta.tokenEndpoint, meta.revocationEndpoint].filter(Boolean);
  return {
    id: ORIGIN_RULE_ID,
    priority: 1,
    action: { type: "modifyHeaders", requestHeaders: [{ header: "origin", operation: "remove" }] },
    condition: {
      regexFilter: `^(${urls.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`,
      resourceTypes: ["xmlhttprequest", "other"],
      tabIds: [-1],
      initiatorDomains: [extensionId],
    },
  };
}

export async function buildAuthorizeUrl(meta, client, { state, verifier }) {
  const u = new URL(meta.authorizationEndpoint);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope: meta.scope,
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
    resource: meta.resource,
    // No prompt=login: ZoomInfo's MCP authorize endpoint drops it (checked
    // 2026-12-07). The popup shares Chrome's cookies, so an existing ZoomInfo
    // session can be reused; the panel shows which login the token is for.
  }).toString();
  return u.toString();
}

/** Reads `code` out of the redirect URL, checking `state`. */
export function parseRedirect(redirectUrl, expectedState) {
  const u = new URL(redirectUrl);
  const p = u.searchParams.size ? u.searchParams : new URLSearchParams(u.hash.slice(1));
  if (p.get("error")) {
    const d = p.get("error_description") || p.get("error");
    throw new AuthError(p.get("error") === "access_denied" ? "denied" : "token", `ZoomInfo sign-in: ${d}`);
  }
  if (p.get("state") !== expectedState) throw new AuthError("state", "Sign-in response didn't match this request (state mismatch). Try again.");
  const code = p.get("code");
  if (!code) throw new AuthError("token", "Sign-in returned no authorization code.");
  return code;
}

// ------------------------------------------------------------------ tokens

async function tokenRequest(fetchFn, meta, client, params) {
  const body = new URLSearchParams({ ...params, resource: meta.resource });
  const headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (client.clientSecret && client.authMethod === "client_secret_basic") {
    headers.Authorization = `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`)}`;
  } else {
    body.set("client_id", client.clientId);
    if (client.clientSecret) body.set("client_secret", client.clientSecret);
  }
  const res = await fetchFn(meta.tokenEndpoint, { method: "POST", headers, body: body.toString(), signal: AbortSignal.timeout(20000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    if (res.status === 429) throw new AuthError("rate", "ZoomInfo is busy. Wait a moment and try again.");
    if (res.status === 408 || res.status >= 500 || res.ok || ["temporarily_unavailable", "server_error"].includes(json.error)) {
      throw new AuthError("network", "ZoomInfo couldn’t complete the connection. Try again in a moment.");
    }
    const d = json.error_description || json.error || `HTTP ${res.status}`;
    throw new AuthError(params.grant_type === "refresh_token" ? "refresh" : "token", `Token request failed: ${d}`);
  }
  return json;
}

export function tokensFrom(json, previous = {}, now = Date.now()) {
  return {
    accessToken: json.access_token,
    // Okta may rotate refresh tokens; keep the old one if it doesn't.
    refreshToken: json.refresh_token || previous.refreshToken || "",
    idToken: json.id_token || previous.idToken || "",
    scope: json.scope || previous.scope || "",
    expiresAt: now + (Number(json.expires_in) || 3600) * 1000,
    user: userFromIdToken(json.id_token) || previous.user || null,
  };
}

export function exchangeCode(fetchFn, meta, client, { code, verifier }) {
  return tokenRequest(fetchFn, meta, client, {
    grant_type: "authorization_code",
    code,
    redirect_uri: client.redirectUri,
    code_verifier: verifier,
  });
}

export function refresh(fetchFn, meta, client, refreshToken) {
  return tokenRequest(fetchFn, meta, client, { grant_type: "refresh_token", refresh_token: refreshToken });
}

export async function revoke(fetchFn, meta, client, token) {
  if (!meta.revocationEndpoint || !token) return;
  const body = new URLSearchParams({ token, client_id: client.clientId });
  if (client.clientSecret) body.set("client_secret", client.clientSecret);
  await fetchFn(meta.revocationEndpoint, {
    method: "POST",
    signal: AbortSignal.timeout(4000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  }).catch(() => {});
}

/** Display-only: who signed in. The ID token is not verified, so never use it for access decisions. */
export function userFromIdToken(idToken) {
  if (!idToken) return null;
  try {
    const part = idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(decodeURIComponent(escape(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")))));
    // `preferred_username` is the Okta login you typed; `email` is the profile
    // email on that ZoomInfo user, which can differ.
    return { login: claims.preferred_username || "", email: claims.email || "", name: claims.name || "", sub: claims.sub || "" };
  } catch {
    return null;
  }
}

/** True when the access token is missing or expires within `skewMs`. */
export function needsRefresh(tokens, now = Date.now(), skewMs = 60_000) {
  return !tokens?.accessToken || !tokens.expiresAt || tokens.expiresAt - now < skewMs;
}
