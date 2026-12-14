// Service worker: resolves X profiles to companies, caches, and enforces the
// live-credit budget. Content scripts and the side panel talk to it by message.

import { RESOLVER_V, TTL_MS, clearCache, freshProfile, freshReport, persist, prune } from "./cache.js";
import { feedSettings, normalizeSettings } from "./settings.js";
import { research, requestFor, reportOptions, toolCredits } from "./research.js";
import { companyCandidates, conflictingDomain, rootDomain } from "./resolve.js";
import { badgeFor } from "./classify.js";
import { createZoomInfo, normName, ZiError, ZI_MCP_URL } from "./zoominfo.js";
import * as oauth from "./oauth.js";
import { llmCandidates } from "./llm.js";
import { demoProfile } from "./sample.js";
import { personName, pickPerson } from "./people.js";

const MAX_CANDIDATES_LIVE = 3; // search_companies is free; only the enrich costs

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  await persist({ settings: normalizeSettings(settings) });
  prune(chrome.storage.local).catch(() => {});
  warmResearch().catch(() => {});
});
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return normalizeSettings(settings);
}

// ------------------------------------------------------------ ZoomInfo sign-in
//
// `auth` in chrome.storage.local holds { meta, client, tokens }. It never goes
// into `settings`, so the side panel only ever sees `authStatus()`.

async function getAuth() {
  return (await chrome.storage.local.get("auth")).auth || {};
}
let authGeneration = 0;
let refreshing = null;
function beginSession() {
  refreshing = null;
  return ++authGeneration;
}
function checkSession(generation) {
  if (generation !== authGeneration) throw new ZiError("auth", "The ZoomInfo connection changed.");
}
async function setAuth(patch, generation = authGeneration) {
  const next = { ...(await getAuth()), ...patch };
  checkSession(generation);
  await persist({ auth: next });
  return next;
}

async function authStatus() {
  const [{ tokens, client }, s] = await Promise.all([getAuth(), getSettings()]);
  return {
    signedIn: !!tokens?.refreshToken || !!(tokens?.accessToken && tokens.expiresAt > Date.now()),
    user: oauth.userFromIdToken(tokens?.idToken) || tokens?.user || null,
    expiresAt: tokens?.expiresAt || null,
    scope: tokens?.scope || "",
    clientId: client?.clientId || "",
    redirectUri: chrome.identity.getRedirectURL("zoominfo"),
    pastedToken: !!s.token,
    clientSource: s.oauthClient.id ? "settings" : (await localClient()).id ? "config.local.json" : "registration",
  };
}

// Client ID/secret from config.local.json in the extension folder (gitignored),
// so a ZoomInfo-issued client survives reinstalls without pasting it again.
async function localClient() {
  try {
    const res = await fetch(chrome.runtime.getURL("config.local.json"));
    const j = res.ok ? await res.json() : {};
    return { id: j.oauthClient?.id || "", secret: j.oauthClient?.secret || "" };
  } catch {
    return { id: "", secret: "" };
  }
}

// The client to use: one pasted in Settings, else the one registered before for
// this redirect URI and name, else a fresh dynamic registration.
async function clientFor(meta, settings) {
  const redirectUri = chrome.identity.getRedirectURL("zoominfo");
  const o = settings.oauthClient.id ? settings.oauthClient : await localClient();
  if (o.id) {
    return { clientId: o.id, clientSecret: o.secret || "", authMethod: o.secret ? "client_secret_basic" : "none", redirectUri, clientName: "(pasted)" };
  }
  const name = settings.oauthClient.name?.trim() || oauth.DEFAULT_CLIENT_NAME;
  const { client } = await getAuth();
  const priorDefault = !settings.oauthClient.name && client?.clientName === "X Company Context";
  if (client?.clientId && client.redirectUri === redirectUri && (client.clientName === name || priorDefault)) return client;
  const fresh = await oauth.registerClient(fetch, meta, { redirectUri, clientName: name });
  await setAuth({ client: fresh });
  return fresh;
}

async function signIn() {
  const generation = authGeneration;
  const settings = await getSettings();
  const meta = await oauth.discover(fetch, settings.mcpUrl || ZI_MCP_URL);
  const client = await clientFor(meta, settings);
  await allowServerTokenCalls(meta);
  const state = oauth.randomString(16);
  const verifier = oauth.randomString(48);
  const url = await oauth.buildAuthorizeUrl(meta, client, { state, verifier });
  let redirect;
  try {
    redirect = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  } catch (e) {
    throw new oauth.AuthError("cancelled", `Sign-in window closed before finishing (${e?.message || e}).`);
  }
  const code = oauth.parseRedirect(redirect, state);
  checkSession(generation);
  const tokens = oauth.tokensFrom(await oauth.exchangeCode(fetch, meta, client, { code, verifier }));
  checkSession(generation);
  await setAuth({ meta, client, tokens }, beginSession());
  await updateSettings(() => ({ mode: "live", token: "" }), { reset: true });
  warmResearch().catch(() => {});
  return authStatus();
}

// Session rules don't survive a browser restart; install before each token call.
async function allowServerTokenCalls(meta) {
  if (!meta?.tokenEndpoint) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [oauth.ORIGIN_RULE_ID],
    addRules: [oauth.originStripRule(meta, chrome.runtime.id)],
  });
}

async function signOut() {
  const generation = beginSession();
  const { meta, client, tokens } = await getAuth();
  await setAuth({ tokens: null }, generation);
  await updateSettings(() => ({ mode: "sample", token: "" }), { reset: true });
  // A failed remote revocation must never leave the browser signed in.
  if (meta?.revocationEndpoint && client && tokens) {
    await allowServerTokenCalls(meta).catch(() => {});
    await oauth.revoke(fetch, meta, client, tokens.refreshToken || tokens.accessToken);
  }
  return authStatus();
}

// Several lookups can hit an expired token at once; refresh only once.
async function getAccessToken({ forceRefresh = false } = {}) {
  const generation = authGeneration;
  const { meta, client, tokens } = await getAuth();
  checkSession(generation);
  if (!tokens) return (await getSettings()).token || "";
  if (!forceRefresh && !oauth.needsRefresh(tokens)) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await setAuth({ tokens: null }, generation);
    throw new ZiError("auth", "ZoomInfo session expired. Sign in again.");
  }
  refreshing ??= (async () => {
    try {
      await allowServerTokenCalls(meta);
      const json = await oauth.refresh(fetch, meta, client, tokens.refreshToken);
      const next = oauth.tokensFrom(json, tokens);
      await setAuth({ tokens: next }, generation);
      return next.accessToken;
    } catch (e) {
      // A rejected refresh token means the session is over; a network error doesn't.
      if (e instanceof oauth.AuthError && e.kind === "refresh") {
        await setAuth({ tokens: null }, generation);
        throw new ZiError("auth", "ZoomInfo session expired. Sign in again.");
      }
      throw e;
    } finally {
      if (generation === authGeneration) refreshing = null;
    }
  })();
  return refreshing;
}

// ------------------------------------------------------------ on-device AI
//
// Chrome's built-in model only works in a document, so it runs in an
// offscreen page; see offscreen/ai.js.

let offscreenReady = null;
function ensureOffscreen() {
  offscreenReady ??= (async () => {
    const url = chrome.runtime.getURL("offscreen/ai.html");
    const existing = await chrome.runtime.getContexts?.({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
    if (!existing?.length) {
      await chrome.offscreen.createDocument({
        url: "offscreen/ai.html",
        reasons: ["WORKERS"],
        justification: "Runs Chrome's built-in Prompt API model, which isn't available to service workers.",
      }).catch((e) => {
        if (!/single offscreen|already/i.test(String(e?.message))) throw e;
      });
    }
  })().catch((e) => {
    offscreenReady = null;
    throw e;
  });
  return offscreenReady;
}

async function askOffscreen(op, extra = {}) {
  try {
    await ensureOffscreen();
    return await chrome.runtime.sendMessage({ target: "ai", op, ...extra });
  } catch {
    offscreenReady = null;
    return null;
  }
}

const llmAvailability = async () => (await askOffscreen("availability")) || "unsupported";
const extractEmployer = (profile) => askOffscreen("extract", { profile });

// The model's idea of a company's website, cached per name and context.
async function aiDomain(name, context) {
  const key = `d:${name.toLowerCase()}:${hash(context)}`;
  const hit = (await chrome.storage.local.get(key))[key];
  if (hit && Date.now() - hit.at < TTL_MS) return hit.answer;
  const answer = await askOffscreen("domain", { name, context });
  // A timeout also comes back null; only keep real answers.
  if (answer) await persist({ [key]: { answer, at: Date.now() } });
  return answer;
}
const hash = (s) => [...String(s || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0).toString(36);

// One live MCP client (and so one MCP session) shared by all lookups until
// the endpoint or sign-in changes.
let liveClient = null;
let liveKey = "";
function zoomInfoFor(settings) {
  if (settings.mode !== "live") return createZoomInfo(settings);
  const key = `${settings.mcpUrl}|${JSON.stringify(settings.tools)}`;
  if (!liveClient || key !== liveKey) {
    const client = createZoomInfo({ ...settings, getToken: async options => {
      if (client !== liveClient) return "";
      const token = await getAccessToken(options);
      return client === liveClient ? token : "";
    } });
    liveClient = client;
    liveKey = key;
  }
  return liveClient;
}
// Serialize preference saves and reservations, including changes from other tabs.
let settingsQueue = Promise.resolve();
function updateSettings(change, { reset = false } = {}) {
  const write = settingsQueue.then(async () => {
    const prev = await getSettings();
    const patch = change(prev);
    if (!patch) return null;
    const next = normalizeSettings({ ...prev, ...patch });
    const clear = reset || next.token !== prev.token || next.mcpUrl !== prev.mcpUrl;
    if (clear || next.mode !== prev.mode) {
      liveClient = null;
      reports.clear();
      inflight.clear();
    }
    if (clear) {
      await clearCache();
      // Also notifies tabs when no completed lookup existed to remove.
      next.lookupRevision = (prev.lookupRevision || 0) + 1;
    }
    await persist({ settings: next });
    return next;
  });
  settingsQueue = write.catch(() => {});
  return write;
}
function saveSettings(patch, expectedIcps) {
  return updateSettings(s => {
    // Compare inside the queue. A second tab may have saved its list between
    // the first tab's storage event and this write.
    if (patch.icps && expectedIcps && !globalThis.LinkedXModel.sameProfiles(expectedIcps, s.icps)) return null;
    return {
      ...patch,
      ...(patch.me ? { me: { ...s.me, ...patch.me }, stageChosen: !!(patch.me.tier ?? s.me.tier) } : {}),
    };
  });
}
function reserveRequest() {
  return updateSettings(s => {
    if (s.mode !== "live" || s.budget.used >= s.budget.approved) return null;
    return { budget: { ...s.budget, used: s.budget.used + 1 } };
  });
}

const inflight = new Map();
async function lookupSettings() {
  await settingsQueue;
  return getSettings();
}

function coversProfile(previous, next) {
  if (!previous || (next.complete && !previous.complete)) return false;
  const evidence = globalThis.LinkedXModel.profileEvidence;
  if (!!previous.complete === !!next.complete && evidence(previous) !== evidence(next)) return false;
  if (!next.complete && next.affiliation?.handle && previous.affiliation?.handle !== next.affiliation.handle) return false;
  return Object.entries(next.linked || {}).every(([handle, linked]) =>
    previous.linked?.[handle] && evidence(previous.linked[handle]) === evidence(linked));
}

async function sizeProfile(profile, options) {
  const r = await resolveCached(profile, options);
  if (r?.mode === "live" && r.company?.id) {
    const key = "report:" + r.company.id + ":overview";
    const cached = (await chrome.storage.local.get(key))[key];
    if (cached?.company && freshReport(cached)) {
      const company = { ...r.company, ...cached.company, matchAmbiguous:r.company.matchAmbiguous };
      return { ...r, company, badge:badgeFor(company,(await getSettings()).me) };
    }
  }
  return r;
}

async function resolveCached(profile, { force = false } = {}) {
  const key = `p:${profile.handle.toLowerCase()}`;
  const settings = await lookupSettings();
  const zi = zoomInfoFor(settings);
  profile = await expandShortLinks(profile);
  if (!force) {
    const cached = (await chrome.storage.local.get(key))[key];
    // Reuse only results from this resolver, and never one made from less
    // profile data than we have now (a name only, before the bio arrived).
    const fresh = freshProfile(cached) && cached.mode === settings.mode;
    if (fresh && coversProfile(cached.profile, profile)) {
      // Relevance depends on the reader's settings, so recompute it.
      if (cached.company) cached.badge = badgeFor(cached.company, settings.me);
      return cached;
    }
  }
  if (zi.mode === "live" && zi !== liveClient) return { error: "The connection changed." };
  const requestKey = settings.mode + ":" + key;
  // Order competing requests for the same handle. A new bio must win even
  // if an older tab's lookup takes longer, while identical lookups coalesce.
  const running = inflight.get(requestKey);
  if (running && coversProfile(running.profile, profile)) return running.promise;
  const entry = { profile };
  entry.promise = (running ? running.promise.catch(() => {}) : Promise.resolve())
    .then(() => resolve(profile, settings, zi))
    .finally(() => { if (inflight.get(requestKey) === entry) inflight.delete(requestKey); });
  inflight.set(requestKey, entry);
  return entry.promise;
}

// X shows links as t.co short links. The real domain behind them is often the
// employer, so unwrap them. t.co answers a browser with a tiny page naming the
// target (<title>https://usejog.com</title>) and anything else with a 301.
const TCO = /https?:\/\/t\.co\/[A-Za-z0-9]+/g;
async function unshorten(url) {
  const key = `t:${url}`;
  const hit = (await chrome.storage.local.get(key))[key];
  if (hit?.at && Date.now() - hit.at < TTL_MS) return hit.to;
  let to = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(url, { redirect: "follow", signal: ctrl.signal, credentials: "omit" });
    clearTimeout(timer);
    if (!/^https?:\/\/t\.co\//.test(res.url)) to = res.url;
    else {
      const html = (await res.text()).slice(0, 4000);
      to = /<title>(https?:\/\/[^<\s]+)<\/title>/i.exec(html)?.[1] || /URL=(https?:\/\/[^"'\s>]+)/i.exec(html)?.[1] || null;
    }
  } catch { /* leave it short */ }
  if (to) await persist({ [key]: { to, at: Date.now() } });
  return to;
}

async function expandShortLinks(profile) {
  const linked = Object.entries(profile.linked || {});
  const text = [profile.website, profile.bio, ...linked.map(([, p]) => p?.website)].join(" ");
  const links = [...new Set(text.match(TCO) || [])].slice(0, 8);
  if (!links.length) return profile;
  const map = Object.fromEntries(await Promise.all(links.map(async (u) => [u, await unshorten(u)])));
  const swap = (s) => (s || "").replace(TCO, (u) => map[u] || u);
  // Linked accounts' websites matter most: an affiliation badge's site is the
  // employer's real domain (@raindrop_ai → raindrop.ai, not a shop called Raindrop).
  const linkedOut = Object.fromEntries(linked.map(([h, p]) => [h, p?.website ? { ...p, website: swap(p.website) } : p]));
  return { ...profile, website: swap(profile.website), bio: swap(profile.bio), ...(profile.linked ? { linked: linkedOut } : {}) };
}

// Share only the underlying search. Whether that result agrees with the
// author's website is a separate, per-profile decision.
const companySearches = new WeakMap();
function searchCompany(zi, candidate, key) {
  if (!companySearches.has(zi)) companySearches.set(zi, new Map());
  const queue = companySearches.get(zi);
  if (queue.has(key)) return queue.get(key);
  const request = (async () => {
    const hit = (await chrome.storage.local.get(key))[key];
    if (hit && Date.now() - hit.cachedAt < TTL_MS) return { company: hit.company, cached: true };
    let company = await zi.lookupCompany(candidate);
    let classification;
    if (company?.id && zi.classifyCompany && !company.matchAmbiguous) {
      try {
        const k = await zi.classifyCompany(company);
        if (k) {
          company = { ...company, kind: k.kind };
          classification = "Business type from ZoomInfo industry filters · " + k.kind;
        }
      } catch {
        classification = "ZoomInfo’s industry filters were unavailable.";
      }
    }
    if (zi.mode !== "live" || zi === liveClient) {
      await persist({ [key]: { company, cachedAt: Date.now() } });
    }
    return { company, classification };
  })().finally(() => queue.delete(key));
  queue.set(key, request);
  return request;
}

async function resolve(profile, settings, zi) {
  let candidates = companyCandidates(profile);
  const steps = [];
  const out = { v: RESOLVER_V, handle: profile.handle, profile, mode: settings.mode, candidates, steps, at: Date.now() };
  let aiAsked = false;

  // The on-device model reads the whole profile when the rules come up short.
  async function askAi() {
    aiAsked = true;
    if (!settings.aiMatch) return [];
    const avail = await llmAvailability();
    if (avail !== "available") {
      if (avail === "downloadable") steps.push({ text: "On-device AI is off until its model is downloaded (side panel → Settings)." });
      return [];
    }
    const answer = await extractEmployer(profile);
    out.ai = answer;
    steps.push({ text: answer ? `On-device AI read the profile → "${answer.employer}"${answer.domain ? ` (${answer.domain})` : ""}, ${Math.round(answer.confidence * 100)}% sure` : "On-device AI found no employer in the profile." });
    const have = new Set(candidates.map((c) => `${c.kind}:${c.value.toLowerCase()}`));
    const fresh = llmCandidates(answer).filter((c) => !have.has(`${c.kind}:${c.value.toLowerCase()}`));
    candidates = [...candidates, ...fresh].sort((a, b) => b.confidence - a.confidence);
    out.candidates = candidates;
    return fresh;
  }

  // Domains the profile gave us that ZoomInfo has no company for.
  const missedDomains = new Set();
  function vetConflict(c, company) {
    if (!company || c.kind !== "name") return company;
    const d = conflictingDomain(c.value, company, missedDomains);
    if (!d) return company;
    steps.push({ text: `Skipped ${company.name} (${company.domain || "no domain"}): this profile's ${c.value} is ${d}, which ZoomInfo doesn't have, so it's a different company` });
    return null;
  }

  async function lookup(c) {
    const kind = c.strict ? "strict-" + c.kind : c.kind;
    const companyKey = `c${RESOLVER_V}:${settings.mode}:${kind}:${c.value.toLowerCase()}`;
    const { company, cached, classification } = await searchCompany(zi, c, companyKey);
    if (c.kind === "domain" && !company) missedDomains.add(rootDomain(c.value));
    steps.push({ text: `${c.source} → "${c.value}" → ${cached ? "cached " : ""}${company?.name || "no close ZoomInfo match"}` });
    if (classification) steps.push({ text: classification });
    return vetConflict(c, company);
  }

  // Nothing in the profile led to a ZoomInfo company: look the author up as
  // a person (free contact search) and take their employer, if the profile
  // backs the match up (people.js).
  async function findByPerson() {
    const fullName = personName(profile);
    if (!fullName || !zi.searchPeople) return false;
    const { people, total } = await zi.searchPeople({ fullName });
    const pick = pickPerson(profile, candidates, people, total);
    if (pick.reject) {
      steps.push({ text: `ZoomInfo person search for "${fullName}": ${pick.reject}` });
      return false;
    }
    const p = pick.person;
    let company = p.companyId ? await zi.companyById(p.companyId) : null;
    if (!company) {
      steps.push({ text: `ZoomInfo person search found ${p.name} at ${p.companyName}, but not the company record` });
      return false;
    }
    if (zi.classifyCompany) {
      try {
        const k = await zi.classifyCompany(company);
        if (k) company = { ...company, kind: k.kind };
      } catch { /* kind is optional */ }
    }
    const c = { kind: "person", value: fullName, confidence: pick.confidence, source: "ZoomInfo person search", evidence: pick.reason };
    steps.push({ text: `${pick.reason} → ${company.name}` });
    out.person = { name: p.name, title: p.title, provenance: p.provenance };
    out.personStatus = "found";
    selectCompany(company, c);
    return true;
  }

  // A company found by name alone may be the wrong one with that name
  // ("Sentry" → sentry.com, not sentry.io). Ask the model for the company's
  // website and switch only if ZoomInfo has a company on exactly that domain.
  async function checkKnownDomain() {
    const c = out.candidate;
    if (c?.kind !== "name" || !settings.aiMatch) return;
    if ((await llmAvailability()) !== "available") return;
    const linkedBio = Object.values(profile.linked || {}).find((l) => normName(l?.name) === normName(c.value))?.bio;
    const context = [c.evidence, linkedBio ? `Its X account: ${linkedBio}` : ""].filter(Boolean).join("\n");
    const answer = await aiDomain(c.value, context);
    const have = rootDomain(out.company.domain || "");
    if (!answer) {
      steps.push({ text: `On-device AI doesn't know ${c.value}'s website; keeping the name match` });
      return;
    }
    if (answer.domain === have || rootDomain(answer.domain) === have) {
      steps.push({ text: `On-device AI agrees: ${c.value} is ${answer.domain}` });
      return;
    }
    const dc = { kind: "domain", value: rootDomain(answer.domain), strict: true, confidence: c.confidence,
      source: `On-device AI → ${c.value}'s website`, evidence: `${c.evidence}; AI says ${c.value} is ${answer.domain} (${Math.round(answer.confidence * 100)}% sure)` };
    const company = await lookup(dc);
    if (company) {
      steps.push({ text: `Switched from ${out.company.name} (${have || "no domain"}) to ${company.name} (${dc.value}): the name search had picked a different company` });
      selectCompany(company, dc);
    } else {
      steps.push({ text: `On-device AI suggested ${answer.domain}, but ZoomInfo has no company there; keeping the name match` });
    }
  }

  // A name-only search that came back with several equally good companies
  // (three "Atlan"s) is held back: a later, sharper candidate wins if it hits.
  async function tryAll(list) {
    const tries = settings.mode === "live" ? list.slice(0, MAX_CANDIDATES_LIVE) : list;
    let fallback = null;
    for (const c of tries) {
      const company = await lookup(c);
      if (!company) continue;
      if (company.matchAmbiguous && !fallback) {
        fallback = { company, c };
        steps.push({ text: `"${c.value}" matches several ZoomInfo companies; checking the other clues first` });
        continue;
      }
      if (company.matchAmbiguous) continue;
      return selectCompany(company, c);
    }
    return fallback ? selectCompany(fallback.company, fallback.c) : false;
  }

  function selectCompany(company, c) {
    out.status = "sized";
    out.company = company;
    out.candidate = c;
    out.badge = badgeFor(company, settings.me);
    return true;
  }

  try {
    if (!candidates.some((c) => c.confidence >= 0.6)) await askAi();
    if (!candidates.length) {
      if (await findByPerson()) return store(out, zi);
      out.status = "anonymous";
      if (TCO.test(`${profile.website} ${profile.bio}`)) steps.push({ text: "Some t.co links couldn't be unwrapped." });
      TCO.lastIndex = 0;
      steps.push({ text: profile.complete
        ? "Nothing in the profile points to a company (no website, affiliation or employer in bio)."
        : "Only the name was available (X's profile data didn't load), so there was nothing to match." });
      return store(out, zi);
    }
    if (await tryAll(candidates)) {
      await checkKnownDomain();
      return store(out, zi);
    }
    // The rules' guesses all missed: let the model read the profile, then try its answer.
    if (!aiAsked) {
      const extra = await askAi();
      if (extra.length && (await tryAll(extra))) {
        await checkKnownDomain();
        return store(out, zi);
      }
    }
    if (await findByPerson()) return store(out, zi);
    out.status = "unmatched";
    return store(out, zi);
  } catch (e) {
    out.status = e.kind === "access" ? "unavailable" : "error";
    if (e.retryAt) out.retryAt = e.retryAt;
    out.error = e instanceof ZiError ? e.message : String(e);
    steps.push({ text: `ZoomInfo error: ${out.error}` });
    return out;
  }
}

// Lookups finish concurrently; serialize the read-modify-write of `recent`.
let recentChain = Promise.resolve();
async function store(result, zi) {
  recentChain = recentChain.catch(() => {}).then(async () => {
    const { recent = [], settings } = await chrome.storage.local.get(["recent", "settings"]);
    if (result.mode !== (settings?.mode || "sample") || (zi.mode === "live" && zi !== liveClient)) return;
    const next = [result.handle, ...recent.filter((h) => h.toLowerCase() !== result.handle.toLowerCase())].slice(0, 50);
    await persist({ [`p:${result.handle.toLowerCase()}`]: result, recent: next });
  });
  await recentChain;
  return result;
}

async function lookupPerson(handle) {
  const key = `p:${handle.toLowerCase()}`;
  const r = (await chrome.storage.local.get(key))[key];
  if (!r?.company) return { error: "Size the company first." };
  const settings = await getSettings();
  if (r.mode !== settings.mode) return { error: "Data source changed." };
  if (!globalThis.LinkedXModel.identified(r) || !r.company.id || !personName(r.profile)) {
    return { person: null, personStatus: "unavailable" };
  }
  if (r.person) return r;
  try {
    // Free: the contact search returns title and employer, no credit needed.
    const zi = zoomInfoFor(settings);
    const fullName = personName(r.profile);
    const { people, total } = await zi.searchPeople({ fullName, companyId: r.company.id });
    const clean = name => name.toLowerCase().normalize("NFKD").replace(/[^\p{L}]/gu,"");
    const same = people.filter(x => x.companyId === String(r.company.id) && clean(x.name) === clean(fullName));
    const p = same.length === 1 && !(total > people.length) ? same[0] : null;
    r.person = p ? { name: p.name, title: p.title, provenance: p.provenance } : null;
    r.personStatus = r.person ? "found" : "not-found";
    delete r.personError;
    delete r.retryAt;
  } catch (e) {
    r.personStatus = e.kind === "access" ? "unavailable" : "error";
    r.personError = e.message;
    r.retryAt = e.retryAt;
  }
  const latest = (await chrome.storage.local.get(key))[key];
  if (latest?.at !== r.at || latest.mode !== r.mode) return { error: "Company changed." };
  await persist({ [key]: r });
  return r;
}

const reports = new Map();
const reportKinds = ["overview", "leaders", "news", "intent", "growth"];
const reportKey = (id, kind) => "report:" + id + ":" + kind;

async function warmResearch(refresh = false) {
  const s = await lookupSettings();
  if (s.mode !== "live" || (!s.token && !(await getAuth()).tokens)) return;
  // This is discovery only. No report or enrichment is requested here.
  const tools = await zoomInfoFor(s).listTools({ refresh });
  const free = name => toolCredits(tools.find(tool => tool.name === name)) === 0;
  return { companies: free("search_companies"), titles: free("search_contacts") };
}
chrome.runtime.onStartup?.addListener(() => {
  warmResearch().catch(() => {});
  prune(chrome.storage.local).catch(() => {});
});

async function availableReports(companyId, refresh = false) {
  const settings = await lookupSettings();
  if (settings.mode !== "live" || !companyId) return { options: {}, cached: {} };
  const zi = zoomInfoFor(settings);
  const ids = reportKinds.map(kind => reportKey(companyId, kind));
  const store = await chrome.storage.local.get(ids);
  const cached = {};
  for (const [i, key] of ids.entries()) if (freshReport(store[key])) cached[reportKinds[i]] = store[key];
  try {
    const tools = await zi.listTools({ refresh });
    return { options: reportOptions(tools, { id: companyId }), cached };
  } catch (error) {
    return { options: {}, cached, error: error.message, retryAt: error.retryAt };
  }
}

async function companyReport({ handle, kind, companyId, approvedCost }) {
  if (!reportKinds.includes(kind)) return { error: "Unknown report." };
  const settings = await lookupSettings();
  const key = "p:" + handle.toLowerCase();
  const r = (await chrome.storage.local.get(key))[key];
  if (!r?.company?.id || r.mode !== settings.mode) return { error: "Open this author in your current feed first." };
  const company = r.company;
  if (String(company.id) !== String(companyId)) return { error: "This author’s company changed. Reopen their profile." };
  if (!globalThis.LinkedXModel.identified(r)) return { error: "Confirm the employer before running research." };
  if (settings.mode !== "live") return { unavailable: true };

  const zi = zoomInfoFor(settings);
  const id = reportKey(company.id, kind);
  const cached = (await chrome.storage.local.get(id))[id];
  if (freshReport(cached)) return cached;
  // A report is an explicit action. Check its current price against what
  // the reader reviewed, even if discovery was cached when the drawer opened.
  const tools = await zi.listTools({ refresh: true });
  const option = reportOptions(tools, company)[kind];
  if (!option) return { unavailable: true };
  if (option.credits !== 0 && option.credits !== approvedCost) return { error: "Review the credit cost before continuing.", review: true };
  if (reports.has(id)) return reports.get(id);

  const work = (async () => {
    const latest = (await chrome.storage.local.get(key))[key];
    if (zi !== liveClient || latest?.company?.id !== company.id || !globalThis.LinkedXModel.identified(latest)) {
      return { error: "The company or account changed. Reopen this profile." };
    }
    if (option.credits !== 0 && !await reserveRequest()) {
      return { error: "Research limit reached. Review your allowance in the side panel.", limit: true };
    }
    const tool = tools.find(t => t.name === option.source);
    let report;
    if (kind === "overview") {
      const detail = await zi.enrichCompany(company, requestFor(tool, company, kind));
      if (!detail || String(detail.id) !== String(company.id)) return { error: "ZoomInfo returned no details for this company." };
      const facts = Object.fromEntries(Object.entries(detail).filter(([, v]) => v != null && v !== "" && (!Array.isArray(v) || v.length)));
      // Cache company facts, never an author's affiliation confidence.
      const { matchAmbiguous, matchScore, ...base } = company;
      report = { company: { ...base, ...facts }, source: option.source };
    } else report = await research(zi, company, kind, tool);
    const current = await getSettings();
    if (zi !== liveClient || current.mode !== "live") return { error: "Data source changed." };
    if (report.company) report.badge = badgeFor(report.company, current.me);
    if (!report.unavailable) {
      report.at = Date.now();
      await persist({ [id]: report });
    }
    return report;
  })().finally(() => { if (reports.get(id) === work) reports.delete(id); });
  reports.set(id, work);
  return work;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    const feed = !!sender.tab && !sender.url?.startsWith("chrome-extension://");
    const demo = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/demo\//.test(sender.url ?? "");
    if (demo && msg.type === "size") return demoProfile(msg.profile, await getSettings());
    if (demo && ["person", "company:report", "company:options", "research:warm"].includes(msg.type)) return { unavailable: true };
    switch (msg.type) {
      case "company:options":
        return availableReports(msg.companyId, msg.refresh);
      case "research:warm":
        try {
          return { ok: true, access: await warmResearch(msg.refresh) };
        } catch (e) {
          return { ok: false, access: { error: e.kind || "network", companies: false, titles: false, retryAt: e.retryAt } };
        }
      case "company:report":
        return companyReport(msg);
      case "size":
        return sizeProfile(msg.profile, { force: msg.force });
      case "person":
        return lookupPerson(msg.handle);
      case "focus":
        // Keep panel.open within the original user gesture.
        await Promise.all([chrome.storage.session.set({ focus: msg.handle }),
          sender.tab?.id == null ? null : chrome.sidePanel.open({ tabId: sender.tab.id })]);
        return { ok: true };
      case "panel:open": {
        const section = msg.section === "allowance" ? "allowance" : "account";
        await Promise.all([chrome.storage.session.set({ panelSection: section }),
          sender.tab?.id == null ? null : chrome.sidePanel.open({ tabId: sender.tab.id })]);
        return { ok: true };
      }
      case "settings:get":
        return feed ? feedSettings(await getSettings()) : getSettings();
      case "settings:set": {
        const patch = feed ? Object.fromEntries(Object.entries(msg.patch).filter(([k]) =>
          ["icps", "feedFilter", "setupDismissed", "me", "skin"].includes(k))) : msg.patch;
        const next = await saveSettings(patch, msg.expectedIcps);
        if (!next) return { conflict: true, current: feedSettings(await getSettings()) };
        return feed ? feedSettings(next) : next;
      }
      case "budget:approve": {
        if (!Number.isSafeInteger(msg.extra) || msg.extra < 1) return { error: "Choose a positive allowance." };
        return updateSettings(s => ({ budget: { ...s.budget, approved: s.budget.used + msg.extra } }));
      }
      case "tools:list":
        return zoomInfoFor({ ...(await getSettings()), mode: "live" }).listTools();
      case "ai:status":
        return { availability: await llmAvailability(), enabled: (await getSettings()).aiMatch };
      case "auth:status": {
        const status = await authStatus();
        return feed ? { signedIn: status.signedIn, pastedToken: status.pastedToken } : status;
      }
      case "auth:live": {
        const auth = await authStatus();
        if (!auth.signedIn && !auth.pastedToken) return { error: "Sign in with ZoomInfo to resume." };
        await saveSettings({ mode: "live" });
        warmResearch().catch(() => {});
        return { ok: true };
      }
      case "auth:signin":
        return signIn().catch((e) => ({ ...e, error: e.message, kind: e.kind }));
      case "auth:signout":
        return signOut();
      case "cache:clear":
        await updateSettings(() => ({}), { reset: true });
        return { ok: true };
      default:
        return { error: `unknown message ${msg.type}` };
    }
  })().then(reply, (e) => reply({ error: String(e?.message || e), ...(e?.retryAt ? { retryAt:e.retryAt } : {}) }));
  return true;
});
