import { test } from "node:test";
import assert from "node:assert/strict";
import * as oauth from "../src/oauth.js";
import { createZoomInfo } from "../src/zoominfo.js";

// Metadata as served by mcp.zoominfo.com on 2026-12-07.
const PRM = {
  resource: "https://mcp.zoominfo.com/mcp",
  authorization_servers: ["https://mcp.zoominfo.com"],
  scopes_supported: ["openid", "profile", "zi_api", "email", "offline_access", "zi_mcp", "api:data:mcp"],
};
const AS = {
  issuer: "https://mcp.zoominfo.com",
  authorization_endpoint: "https://mcp.zoominfo.com/oauth/authorize",
  token_endpoint: "https://okta-login.zoominfo.com/oauth2/default/v1/token",
  registration_endpoint: "https://mcp.zoominfo.com/oauth/register",
  revocation_endpoint: "https://okta-login.zoominfo.com/oauth2/default/v1/revoke",
  token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
  code_challenge_methods_supported: ["S256"],
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, handler] of routes) if (String(url).includes(match)) return handler(init, calls);
    return json({ error: "not found" }, 404);
  };
  fn.calls = calls;
  return fn;
}

const discovery = [
  ["/.well-known/oauth-protected-resource/mcp", () => json(PRM)],
  ["/.well-known/oauth-authorization-server", () => json(AS)],
];

test("discover follows protected-resource metadata to the authorization server", async () => {
  const meta = await oauth.discover(fakeFetch(discovery));
  assert.equal(meta.tokenEndpoint, AS.token_endpoint);
  assert.equal(meta.registrationEndpoint, AS.registration_endpoint);
  assert.equal(meta.resource, "https://mcp.zoominfo.com/mcp");
  assert.equal(meta.scope, "openid profile email offline_access zi_mcp api:data:mcp");
});

test("registration rejected as unapproved vendor gets its own error kind", async () => {
  const f = fakeFetch([
    ...discovery,
    ["/oauth/register", () => json({ error: "invalid_client_metadata", error_description: "Vendor with name X Company Context was not found in approved vendors" }, 400)],
  ]);
  const meta = await oauth.discover(f);
  await assert.rejects(
    oauth.registerClient(f, meta, { redirectUri: "https://abc.chromiumapp.org/zoominfo" }),
    (e) => e instanceof oauth.AuthError && e.kind === "vendor" && /approved/.test(e.message),
  );
  const body = JSON.parse(f.calls.at(-1).init.body);
  assert.equal(body.token_endpoint_auth_method, "client_secret_post");
  assert.deepEqual(body.redirect_uris, ["https://abc.chromiumapp.org/zoominfo"]);
});

test("full code flow: register, PKCE authorize URL, redirect, token exchange", async () => {
  const f = fakeFetch([
    ...discovery,
    ["/oauth/register", () => json({ client_id: "cid", client_secret: "sec", token_endpoint_auth_method: "client_secret_post" }, 201)],
    ["/v1/token", () => json({ access_token: "at1", refresh_token: "rt1", expires_in: 3600, scope: "zi_mcp", id_token: idToken({ email: "pat@example.com", preferred_username: "contest_pat@example.com" }) })],
  ]);
  const meta = await oauth.discover(f);
  const client = await oauth.registerClient(f, meta, { redirectUri: "https://abc.chromiumapp.org/zoominfo" });
  const verifier = oauth.randomString(48);
  const url = new URL(await oauth.buildAuthorizeUrl(meta, client, { state: "s1", verifier }));
  assert.equal(url.origin + url.pathname, AS.authorization_endpoint);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), await oauth.pkceChallenge(verifier));
  assert.equal(url.searchParams.get("resource"), "https://mcp.zoominfo.com/mcp");

  assert.throws(() => oauth.parseRedirect("https://abc.chromiumapp.org/zoominfo?code=c&state=other", "s1"), /state/);
  const code = oauth.parseRedirect("https://abc.chromiumapp.org/zoominfo?code=c1&state=s1", "s1");
  const tokens = oauth.tokensFrom(await oauth.exchangeCode(f, meta, client, { code, verifier }), {}, 0);
  assert.deepEqual([tokens.accessToken, tokens.refreshToken, tokens.expiresAt, tokens.user.email, tokens.user.login], ["at1", "rt1", 3_600_000, "pat@example.com", "contest_pat@example.com"]);

  const sent = new URLSearchParams(f.calls.at(-1).init.body);
  assert.deepEqual(
    [sent.get("grant_type"), sent.get("code"), sent.get("code_verifier"), sent.get("client_id"), sent.get("client_secret")],
    ["authorization_code", "c1", verifier, "cid", "sec"],
  );
});

test("Origin-strip rule targets only the token and revoke endpoints, for our own requests", async () => {
  const meta = await oauth.discover(fakeFetch(discovery));
  const rule = oauth.originStripRule(meta, "extid");
  const re = new RegExp(rule.condition.regexFilter);
  assert.ok(re.test("https://okta-login.zoominfo.com/oauth2/default/v1/token"));
  assert.ok(re.test("https://okta-login.zoominfo.com/oauth2/default/v1/revoke"));
  assert.ok(!re.test("https://okta-login.zoominfo.com/oauth2/default/v1/authorize"));
  assert.ok(!re.test("https://okta-login.zoominfo.com/oauth2/default/v1/tokenX"));
  assert.deepEqual([rule.condition.tabIds, rule.condition.initiatorDomains], [[-1], ["extid"]]);
});

test("PKCE challenge matches RFC 7636 appendix B", async () => {
  assert.equal(await oauth.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("denied consent and refresh token rotation", async () => {
  assert.throws(
    () => oauth.parseRedirect("https://abc.chromiumapp.org/zoominfo?error=access_denied&state=s", "s"),
    (e) => e.kind === "denied",
  );
  const kept = oauth.tokensFrom({ access_token: "at2", expires_in: 60 }, { refreshToken: "rt1", user: { email: "a@b.c" } }, 0);
  assert.equal(kept.refreshToken, "rt1");
  assert.equal(kept.user.email, "a@b.c");
  assert.ok(oauth.needsRefresh(kept, 30_000));
  assert.ok(!oauth.needsRefresh({ accessToken: "x", expiresAt: 10 * 60_000 }, 0));
});

test("live MCP client refreshes the token once on 401 and retries", async () => {
  const tokensAsked = [];
  let initCount = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const auth = init.headers.Authorization;
    const body = JSON.parse(init.body);
    if (auth === "Bearer stale") return json({ title: "Unauthorized" }, 401);
    if (body.method === "initialize") {
      initCount++;
      return json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }, 200, { "Mcp-Session-Id": "sess1" });
    }
    if (!body.id) return new Response(null, { status: 202 });
    return json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search_companies" }] } });
  };
  try {
    let token = "stale";
    const zi = createZoomInfo({
      mode: "live",
      getToken: async ({ forceRefresh }) => {
        tokensAsked.push(forceRefresh);
        if (forceRefresh) token = "fresh";
        return token;
      },
    });
    const tools = await zi.listTools();
    assert.deepEqual(tools.map((t) => t.name), ["search_companies"]);
    assert.equal(initCount, 1);
    assert.equal(tokensAsked.filter(Boolean).length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("live MCP client without a token says to sign in", async () => {
  const zi = createZoomInfo({ mode: "live", getToken: async () => "" });
  await assert.rejects(zi.listTools(), /Sign in with ZoomInfo/);
});

function idToken(claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(claims)}.`;
}
test("a failed session handshake ends cleanly and the next check can reconnect", { timeout: 5000 }, async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let count = 0, fail = true;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === "initialize") {
      count++;
      return json({ id:body.id, result:{} }, 200, { "Mcp-Session-Id":"handshake-" + count });
    }
    if (body.method === "notifications/initialized") return new Response(null, {status:fail ? 404 : 202});
    return json({id:body.id,result:{ tools:[{ name:"search_companies" }] }});
  };
  const client = createZoomInfo({ mode:"live", token:"fixture" });
  await assert.rejects(client.listTools(), /404/);
  assert.equal(count, 1);
  fail = false;
  assert.equal((await client.listTools())[0].name, "search_companies");
  assert.equal(count, 2);
});

test("persistent 404s and repeated tool pages cannot trap users in a loading state", { timeout: 6000 }, async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let sessions = 0, requests = 0;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === "initialize") {
      sessions++;
      return json({ id:body.id, result:{} }, 200, { "Mcp-Session-Id":"repeat-" + sessions });
    }
    if (!body.id) return new Response(null, {status:202});
    requests++;
    if (requests <= 2) return new Response(null,{ status:404 });
    return json({id:body.id,result:{ tools:[], nextCursor:"again" }});
  };
  const client = createZoomInfo({ mode:"live", token:"fixture" });
  await assert.rejects(client.listTools(), /404/);
  assert.equal(sessions, 2);
  assert.equal(requests, 2);
  await assert.rejects(client.listTools({refresh:true}), /repeated/);
  assert.equal(requests,4);
});
test("a long Retry-After ends the loading state and pauses other lookups for the same session", { timeout:3000 }, async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const header of ["120", new Date(Date.now() + 82_000).toUTCString()]) {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return new Response(null, { status:429, headers: { "Retry-After":header } });
    };
    const client = createZoomInfo({ mode:"live", token:"fixture" });
    const busy = error => error.kind === "rate" && error.retryAt > Date.now() + 60_000;
    await assert.rejects(client.listTools(), busy);
    await assert.rejects(client.listTools({refresh:true}), busy);
    assert.equal(attempts, 1);
  }
});
test("a short rate limit can recover once while callers share their session", { timeout: 4000 }, async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let sessions = 0;
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === "initialize") {
      if (++sessions === 1) return new Response(null, {status:429, headers: { "Retry-After":"0.1" }});
      return json({ id:body.id, result:{} }, 200, { "Mcp-Session-Id":"retry" });
    }
    if (!body.id) return new Response(null,{status:202});
    return json({id:body.id, result:{ tools:[{name:"search_contacts"}] }});
  };
  const client = createZoomInfo({mode:"live",token:"fixture"});
  const [a,b] = await Promise.all([client.listTools(),client.listTools()]);
  assert.equal(a[0].name, "search_contacts");
  assert.deepEqual(a,b);
  assert.equal(sessions, 2);
});
