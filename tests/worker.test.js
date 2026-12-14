import { test } from "node:test";
import assert from "node:assert/strict";

const tools = [
  { name: "enrich_companies", inputSchema: { properties: {
    companies: { type: "array", items: { properties: { companyId: { type: "string" } } } },
    requiredFields: { type: "array" }, userIntent: {},
  }, required: ["companies", "requiredFields"] } },
  { name: "search_contacts", inputSchema: { properties: { companyId: { type: "string" }, pageSize: {} } } },
  { name: "search_intent", inputSchema: { properties: { companyId: { type: "string" } } } },
  { name: "search_scoops", inputSchema: { properties: { keyword: {} } } },
];

async function worker(t) {
  const profile = (id, name) => ({
    status: "sized", at: 12, mode: "live", handle: name, profile: { name }, company: { id, name: "Example", employees: 550 },
  });
  const db = {
    settings: { mode: "live", token: "fixture", budget: { approved: 1, used: 0 }, aiMatch: false },
    "p:one": profile("123", "One Author"), "p:two": profile("456", "Two Authors"),
    "p:maybe": { ...profile("987", "Maybe Author"), company: { id: "987", name: "Acme", matchAmbiguous: true } },
  };
  const requests = [];
  let receive;
  const local = {
    async get(keys) {
      return structuredClone(keys == null ? db : Object.fromEntries([].concat(keys).map(k => [k, db[k]])));
    },
    async set(patch) { Object.assign(db, structuredClone(patch)); },
    async remove(keys) { for (const key of [].concat(keys)) delete db[key]; },
  };
  globalThis.chrome = {
    runtime: { id: "fixture", getURL: p => "chrome-extension://fixture/" + p,
      onInstalled: { addListener() {} }, onMessage: { addListener(fn) { receive = fn; } } },
    storage: { local }, identity: { getRedirectURL: () => "https://example.invalid/" },
  };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; delete globalThis.chrome; });
  globalThis.fetch = async (url, options) => {
    if (url.startsWith("chrome-extension:")) return new Response(null, { status: 404 });
    const body = JSON.parse(options.body);
    requests.push(body);
    const result = {};
    if (body.method === "tools/list") result.tools = tools;
    if (body.method === "tools/call") {
      const { name, arguments: args } = body.params;
      result.structuredContent = name === "enrich_companies"
        ? { data: [{ id: args.companies[0].companyId, name: "Example", employeeCount: 600, industry: "Software" }] }
        : { data: [] };
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result }, { headers: { "Mcp-Session-Id": "fixture" } });
  };
  await import("../src/background.js?test=" + Math.random());
  const send = (msg, sender = {}) => new Promise(resolve => receive(msg, sender, resolve));
  const report = (kind, approvedCost, handle = "one", companyId = "123") =>
    send({ type: "company:report", kind, handle, companyId, approvedCost });
  return { send, db, requests, report, calls: () => requests.filter(r => r.method === "tools/call") };
}

test("startup discovery, scoped research, cost consent, concurrent clicks and cache share a session", async t => {
  const { db, send, requests, report, calls } = await worker(t);
  const result = await Promise.all([send({ type: "research:warm" }), send({ type: "company:options", companyId: "123" })]);
  assert.deepEqual(Object.keys(result[1].options), ["overview", "leaders", "intent"]);
  assert.equal(requests.filter(r => r.method === "tools/list").length, 1);
  assert.equal(calls().length, 0);
  assert.equal((await report("news")).unavailable, true);
  assert.match((await report("overview")).error, /credit/);
  assert.match((await report("intent")).error, /credit/);
  assert.match((await report("overview", 1, "maybe", "987")).error, /employer/);
  assert.match((await report("overview", 1, "one", "456")).error, /changed/);
  assert.equal(calls().length, 0);
  assert.equal(db.settings.budget.used, 0);
  const [a, b] = await Promise.all([report("overview", 1), report("overview", 1)]);
  assert.equal(a.company?.employees, 600, JSON.stringify(a));
  assert.deepEqual(a, b);
  assert.deepEqual((await report("overview")).company, a.company);
  assert.deepEqual((await send({ type: "company:options", companyId: "123" })).cached.overview, a);
  assert.equal(calls().length, 1);
  assert.deepEqual(calls()[0].params.arguments.companies, [{ companyId: "123" }]);
  assert.equal(db.settings.budget.used, 1);
  assert.ok((await report("overview", 1, "two", "456")).limit);
  assert.ok((await report("intent", null)).limit);
  assert.deepEqual((await report("leaders")).rows, []);
  assert.equal(db.settings.budget.used, 1);
  assert.equal(calls().length, 2);
  await send({ type: "budget:approve", extra: 1 });
  const races = await Promise.all([report("intent", null), report("overview", 1, "two", "456"),
    send({ type: "settings:set", patch: { feedFilter: "saved" } })]);
  assert.equal(races.filter(r => r.limit).length, 1);
  assert.equal(db.settings.feedFilter, "saved");
  assert.equal(db.settings.budget.used, 2);
  assert.equal(calls().length, 3);
  await send({ type: "auth:signout" });
  assert.equal(db.settings.mode, "sample");
  assert.equal(db.settings.token, "");
  assert.deepEqual(Object.keys(db).filter(k => k.startsWith("report:")), []);
});

test("the feed cannot change advanced credentials or accidentally overwrite an ICP from another tab", async t => {
  const { db, send, requests } = await worker(t);
  const sender = { tab: { id: 2 }, url: "https://x.com/home" };
  const a = await send({ type: "settings:get" }, sender);
  assert.equal(a.token, undefined);
  const [one] = await Promise.all([
    send({ type: "settings:set", patch: { token: "new", skin: false } }, sender),
    send({ type: "settings:set", patch: { icps: [{ id: "abc", name: "A", min: "200" }] } }, sender),
  ]);
  assert.equal(db.settings.token, "fixture");
  assert.equal(one.token, undefined);
  assert.equal(db.settings.skin, false);
  assert.equal(db.settings.icps[0].id, "abc");
  assert.deepEqual((await send({ type: "person", handle: "maybe" })).personStatus, "unavailable");
  assert.equal(requests.length, 0);
});
test("the profile cache only reuses equally informative employer clues and clears short links", async t => {
  const { send, db } = await worker(t);
  const first = { handle: "researcher", name: "Aly", complete: true, bio: "Outdoors", website: "" };
  const query = profile => send({ type: "size", profile });
  const cached = await query(first);
  assert.equal(cached.status, "anonymous");
  db["p:researcher"].steps = [{ text: "cached" }];
  assert.equal((await query({ ...first, location: "Portland" })).steps[0].text, "cached");
  const updated = await query({ ...first, bio: "Elsewhere" });
  assert.equal(updated.profile.bio, "Elsewhere");
  assert.notEqual(updated.steps[0]?.text, "cached");
  const one = query({ ...first, bio: "Gardening" });
  const two = query({ ...first, bio: "Swimming" });
  assert.equal((await one).profile.bio, "Gardening");
  assert.equal((await two).profile.bio, "Swimming");
  assert.equal(db["p:researcher"].profile.bio, "Swimming");
  db["t:https://t.co/EXAMPLE"] = { to: "https://example.invalid" };
  await send({ type: "cache:clear" });
  assert.equal(db["t:https://t.co/EXAMPLE"], undefined);
  assert.equal(db["p:researcher"], undefined);
});

test("temporary person search errors can be retried and never become cached misses", async t => {
  const { send, db } = await worker(t);
  const handler = globalThis.fetch;
  const profile = { handle: "individual", name: "Arnold Smith", complete: true, bio: "Outdoors" };
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method !== "tools/call") return handler(url, options);
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: "Temporary error" }] } });
  };
  const error = await send({ type: "size", profile });
  assert.equal(error.status, "error", JSON.stringify(error));
  assert.equal(db["p:individual"], undefined);
  globalThis.fetch = handler;
  assert.equal((await send({ type: "size", profile })).status, "anonymous");
});
test("automatic searches skip paid or unpriced tools even with a stale enrichment override", async t => {
  const { db, send, calls } = await worker(t);
  db.settings.tools = { company: "enrich_companies" };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method !== "tools/list") return original(url, options);
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [
      { name: "search_companies", _meta: { creditsPerRequest: 2 } },
      { name: "search_contacts", _meta: { creditsPerRequest: "variable" } },
      tools[0],
    ] } });
  };
  const access = await send({ type: "research:warm" });
  assert.deepEqual(access.access, { companies: false, titles: false });
  const company = await send({ type: "size", profile: { handle: "abc", name: "Alex", website: "acme.com", complete: true } });
  assert.equal(company.status, "unavailable");
  assert.equal((await send({ type: "person", handle: "one" })).personStatus, "unavailable");
  assert.equal(calls().length, 0);
  assert.equal(db.settings.budget.used, 0);
});
test("registration uses a configured vendor name and preserves a previously approved default client", async t => {
  const { db, send } = await worker(t);
  const names = [];
  globalThis.fetch = async (url, options) => {
    if (url.startsWith("chrome-extension:")) return new Response(null, { status:404 });
    if (url.includes(".well-known")) return Response.json({
      authorization_endpoint: "https://example.invalid/auth", token_endpoint: "https://example.invalid/token",
      registration_endpoint: "https://example.invalid/register",
    });
    if (url.endsWith("/register")) {
      names.push(JSON.parse(options.body).client_name);
      return Response.json({ error_description: "Vendor missing from approved vendors" }, { status:400 });
    }
    throw new Error("Unexpected call");
  };
  db.settings.oauthClient = { name: "Example Integration" };
  assert.equal((await send({ type: "auth:signin" })).kind, "vendor");
  db.settings.oauthClient = { name: "" };
  const message = await send({ type: "auth:signin" });
  assert.match(message.error, /approved client/);
  assert.doesNotMatch(message.error, /Vendor missing/);
  db.auth = { client: { clientId:"approved", clientName:"X Company Context", redirectUri:"https://example.invalid/" } };
  chrome.declarativeNetRequest = { updateSessionRules: async () => {} };
  chrome.identity.launchWebAuthFlow = async ({url}) => {
    assert.equal(new URL(url).searchParams.get("client_id"), "approved");
    throw new Error("Close fixture");
  };
  assert.equal((await send({ type: "auth:signin" })).kind, "cancelled");
  assert.deepEqual(names, ["Example Integration","LinkedX"]);
});
test("two tabs cannot both commit different ICP lists from the same snapshot", async t => {
  const { db, send } = await worker(t);
  const sender = { tab: { id: 1 }, url: "https://x.com/home" };
  const save = name => send({ type: "settings:set", expectedIcps: [], patch: { icps: [{ id: name, name, min: "2" }] } }, sender);
  const [current, late] = await Promise.all([save("First"), save("Second")]);
  assert.equal(current.icps[0].name, "First");
  assert.equal(late.conflict, true);
  assert.equal(late.current.token, undefined);
  assert.deepEqual(late.current.icps, db.settings.icps);
  assert.equal(db.settings.icps[0].name, "First");
});
test("reading the same criteria from storage with reordered keys doesn't block a profile edit", async t => {
  const { db, send } = await worker(t);
  const profile = { id: "my-icp", name: "Founders", titles: "Founder", min: "10", enabled: true };
  db.settings.icps = [Object.fromEntries(Object.entries(profile).reverse())];
  const edit = { type: "settings:set", expectedIcps: [profile], patch: { icps: [{ ...profile, max: "100" }] } };
  const sender = { tab: { id: 2 }, url: "https://x.com/home" };
  assert.deepEqual((await send(edit, sender)).icps, edit.patch.icps);
  assert.equal((await send(edit, sender)).conflict, true);
});
test("a rejected domain conflict stays private to that author and identical lookups share one search", async t => {
  const { send } = await worker(t);
  const original = globalThis.fetch, searches = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const answer = result => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "tools/list") return answer({ tools: [{ name: "search_companies" }] });
    if (body.method !== "tools/call") return original(url, options);
    const args = body.params.arguments;
    searches.push(args);
    const company = args.companyWebsite?.endsWith("northwind.test")
      ? { id: "north", name:"Northwind", website:"northwind.test", employees:38 }
      : { id: "mail", name:"Mailyard", website:"mailyard.com", employees:499 };
    return answer({ structuredContent:{ data:[company] } });
  };
  const lookup = (handle, website, bio="") => send({ type: "size", profile: {handle, name:handle, website, bio, complete:true} });
  const rejected = await lookup("first", "mailyard.ai", "Founder at Mailyard");
  assert.equal(rejected.status, "unmatched");
  assert.ok(rejected.steps.some(s => /Skipped Mailyard/.test(s.text)));
  const fresh = await lookup("second", "", "Founder at Mailyard");
  assert.equal(fresh.company.domain, "mailyard.com");
  assert.equal(searches.length, 2);
  const results = await Promise.all(["alpha","bravo","charlie"].map(h => lookup(h,"northwind.test")));
  assert.ok(results.every(r => r.company?.id === "north"));
  assert.equal(searches.length, 3);
});
test("changing the source clears lookups and research but keeps local profiles and allowance", async t => {
  const { send, db, report } = await worker(t);
  db.settings.icps = [{ id: "mine", name: "Small", max: "30" }];
  db["saved-person:one"] = { name: "One" };
  await report("overview", 1);
  assert.ok(db["report:123:overview"]?.at);
  await send({ type:"settings:set", patch: { mode: "sample" } });
  assert.ok(db["report:123:overview"]?.at, "pausing alone keeps today's report");
  await send({ type:"settings:set", patch: { mode: "live", token: "second-fixture" } });
  assert.equal(db["report:123:overview"], undefined);
  assert.equal(db["p:one"], undefined);
  assert.equal(db["saved-person:one"].name, "One");
  assert.equal(db.settings.icps[0].name, "Small");
  assert.equal(db.settings.budget.used, 1);
});
test("clear cache discards delayed profile replies even without a recent list", {timeout: 6000}, async t => {
  const { send, db } = await worker(t);
  const fetchFixture = globalThis.fetch;
  const started = Promise.withResolvers(), released = Promise.withResolvers();
  globalThis.fetch = async (url, options) => {
    if (JSON.parse(options.body).method === "tools/call") {
      started.resolve();
      await released.promise;
    }
    return fetchFixture(url, options);
  };
  const lookup = send({ type:"size", profile:{ handle:"late", name:"Sam Rivera", complete:true } });
  await started.promise;
  await send({ type:"cache:clear" });
  released.resolve();
  await lookup;
  assert.equal(db["p:late"], undefined);
  assert.equal(db.recent, undefined);
});
function fixtureSession(db) {
  db.settings.token = "";
  db.auth = {
    meta: { tokenEndpoint: "https://example.invalid/token", resource:"https://example.invalid/mcp" },
    client: { clientId: "sample-client" },
    tokens: { accessToken: "access", refreshToken: "renew", expiresAt: 5 },
  };
  chrome.declarativeNetRequest = { updateSessionRules: async () => {} };
}
test("a token refresh that finishes after sign out cannot reconnect the reader", {timeout: 6000}, async t => {
  const { db, send } = await worker(t);
  fixtureSession(db);
  const fetchFixture = globalThis.fetch;
  const started = Promise.withResolvers(), released = Promise.withResolvers();
  globalThis.fetch = async (url, options) => {
    if (!url.endsWith("/token")) return fetchFixture(url, options);
    started.resolve();
    await released.promise;
    return Response.json({ access_token: "after-signout", expires_in: 3600 });
  };
  const check = send({ type:"research:warm" });
  await started.promise;
  await send({ type:"auth:signout" });
  released.resolve();
  await check;
  assert.equal((await send({ type:"auth:status" })).signedIn, false);
  assert.equal(db.auth.tokens, null);
});
test("a temporary ZoomInfo failure during token renewal leaves sign-in intact for retry", async t => {
  const { db, send } = await worker(t);
  fixtureSession(db);
  const fetchFixture = globalThis.fetch;
  globalThis.fetch = (url,options) => url.endsWith("/token") ? Response.json({ error:"temporarily_unavailable" },{status:503}) : fetchFixture(url,options);
  const check = await send({ type:"research:warm" });
  assert.equal(check.ok, false);
  assert.equal((await send({ type:"auth:status" })).signedIn, true);
  assert.equal(db.auth.tokens.refreshToken, "renew");
});
test("a price change after opening a company requires another review before reserving allowance", async t => {
  const { db, send, report, calls } = await worker(t);
  const options = await send({ type:"company:options", companyId:"123" });
  assert.equal(options.options.overview.credits, 1);
  const fixture = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const request = JSON.parse(init.body);
    if (request.method !== "tools/list") return fixture(url, init);
    const changed = { ...tools[0], _meta:{creditsPerRequest:2} };
    return Response.json({ id:request.id, result:{tools:[changed]} });
  };
  assert.equal((await report("overview", 1)).review, true);
  assert.equal(calls().length, 0);
  assert.equal(db.settings.budget.used, 0);
  assert.equal((await report("overview", 2)).company.employees,600);
  assert.equal(db.settings.budget.used, 1);
  assert.equal(calls().length, 1);
});
