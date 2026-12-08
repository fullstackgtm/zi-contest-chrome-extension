// Service worker: resolves X profiles to companies, caches, and enforces the
// live-credit budget. Content scripts and the side panel talk to it by message.

import { companyCandidates, conflictingDomain, rootDomain } from "./resolve.js";
import { badgeFor } from "./classify.js";
import { createZoomInfo, normName, ZiError, ZI_MCP_URL } from "./zoominfo.js";
import * as oauth from "./oauth.js";
import { llmCandidates } from "./llm.js";
import { personName, pickPerson } from "./people.js";

const DEFAULTS = {
  mode: "sample", // "sample" | "live"
  token: "", // pasted access token: fallback when OAuth sign-in isn't available
  mcpUrl: "",
  oauthClient: { name: "", id: "", secret: "" }, // overrides for client registration
  tools: { company: "", person: "" },
  me: { tier: "startup", kind: "Operator", pastEmployers: [] },
  fadeFar: false,
  aiMatch: true, // on-device model reads bios the rules can't (when Chrome has it)
  budget: { approved: 10, used: 0 }, // live ZoomInfo calls allowed before asking again
};
const TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_CANDIDATES_LIVE = 3; // search_companies is free; only the enrich costs
// Bump when resolution logic changes, so cached "no company" results are redone.
const RESOLVER_V = 9;

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) await chrome.storage.local.set({ settings: DEFAULTS });
});
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return {
    ...DEFAULTS,
    ...settings,
    me: { ...DEFAULTS.me, ...settings?.me },
    budget: { ...DEFAULTS.budget, ...settings?.budget },
    oauthClient: { ...DEFAULTS.oauthClient, ...settings?.oauthClient },
  };
}

// ------------------------------------------------------------ ZoomInfo sign-in
//
// `auth` in chrome.storage.local holds { meta, client, tokens }. It never goes
// into `settings`, so the side panel only ever sees `authStatus()`.

async function getAuth() {
  return (await chrome.storage.local.get("auth")).auth || {};
}
async function setAuth(patch) {
  const next = { ...(await getAuth()), ...patch };
  await chrome.storage.local.set({ auth: next });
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
    return { clientId: o.id, clientSecret: o.secret || "", authMethod: o.secret ? "client_secret_post" : "none", redirectUri, clientName: "(pasted)" };
  }
  const name = o.name || oauth.DEFAULT_CLIENT_NAME;
  const { client } = await getAuth();
  if (client?.clientId && client.redirectUri === redirectUri && client.clientName === name) return client;
  const fresh = await oauth.registerClient(fetch, meta, { redirectUri, clientName: name });
  await setAuth({ client: fresh });
  return fresh;
}

async function signIn() {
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
  const tokens = oauth.tokensFrom(await oauth.exchangeCode(fetch, meta, client, { code, verifier }));
  await setAuth({ meta, client, tokens });
  liveClient = null;
  await saveSettings({ mode: "live" });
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
  const { meta, client, tokens } = await getAuth();
  if (meta) await allowServerTokenCalls(meta);
  if (meta && client && tokens) await oauth.revoke(fetch, meta, client, tokens.refreshToken || tokens.accessToken);
  await setAuth({ tokens: null });
  liveClient = null;
  return authStatus();
}

// Several lookups can hit an expired token at once; refresh only once.
let refreshing = null;
async function getAccessToken({ forceRefresh = false } = {}) {
  const { meta, client, tokens } = await getAuth();
  if (!tokens) return (await getSettings()).token || "";
  if (!forceRefresh && !oauth.needsRefresh(tokens)) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await setAuth({ tokens: null });
    throw new ZiError("auth", "ZoomInfo session expired. Sign in again.");
  }
  refreshing ??= (async () => {
    try {
      await allowServerTokenCalls(meta);
      const json = await oauth.refresh(fetch, meta, client, tokens.refreshToken);
      const next = oauth.tokensFrom(json, tokens);
      await setAuth({ tokens: next });
      return next.accessToken;
    } catch (e) {
      // A rejected refresh token means the session is over; a network error doesn't.
      if (e instanceof oauth.AuthError) {
        await setAuth({ tokens: null });
        throw new ZiError("auth", "ZoomInfo session expired. Sign in again.");
      }
      throw e;
    } finally {
      refreshing = null;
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
  if (answer) await chrome.storage.local.set({ [key]: { answer, at: Date.now() } });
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
    liveClient = createZoomInfo({ ...settings, getToken: getAccessToken });
    liveKey = key;
  }
  return liveClient;
}
async function saveSettings(patch) {
  const s = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: s });
  return s;
}

// Counts one live call against the budget, or refuses.
async function spend(settings) {
  if (settings.mode !== "live") return true;
  const s = await getSettings();
  if (s.budget.used >= s.budget.approved) return false;
  await saveSettings({ budget: { ...s.budget, used: s.budget.used + 1 } });
  return true;
}

const inflight = new Map();

async function sizeProfile(profile, { force = false } = {}) {
  const key = `p:${profile.handle.toLowerCase()}`;
  const settings = await getSettings();
  if (!force) {
    const cached = (await chrome.storage.local.get(key))[key];
    // Reuse only results from this resolver, and never one made from less
    // profile data than we have now (a name only, before the bio arrived).
    const fresh = cached && cached.v === RESOLVER_V && Date.now() - cached.at < TTL_MS && cached.mode === settings.mode;
    const asGood = cached && (cached.profile?.complete || !profile.complete) &&
      (Object.keys(cached.profile?.linked || {}).length >= Object.keys(profile.linked || {}).length);
    if (fresh && asGood) {
      // Relevance depends on the reader's settings, so recompute it.
      if (cached.company) cached.badge = badgeFor(cached.company, settings.me);
      return cached;
    }
  }
  if (inflight.has(key)) return inflight.get(key);
  const p = resolve(profile, settings).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// X shows links as t.co short links. The real domain behind them is often the
// employer, so unwrap them. t.co answers a browser with a tiny page naming the
// target (<title>https://usejog.com</title>) and anything else with a 301.
const TCO = /https?:\/\/t\.co\/[A-Za-z0-9]+/g;
async function unshorten(url) {
  const key = `t:${url}`;
  const hit = (await chrome.storage.local.get(key))[key];
  if (hit) return hit.to;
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
  if (to) await chrome.storage.local.set({ [key]: { to, at: Date.now() } });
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

async function resolve(profile, settings) {
  profile = await expandShortLinks(profile);
  const zi = zoomInfoFor(settings);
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
    const companyKey = `c${RESOLVER_V}:${settings.mode}:${c.kind}:${c.value.toLowerCase()}`;
    const cached = (await chrome.storage.local.get(companyKey))[companyKey];
    if (cached && Date.now() - cached.cachedAt < TTL_MS) {
      steps.push({ text: `${c.source} → "${c.value}" → cached ${cached.company ? cached.company.name : "no match"}` });
      if (c.kind === "domain" && !cached.company) missedDomains.add(rootDomain(c.value));
      return vetConflict(c, cached.company);
    }
    let company = await zi.lookupCompany(c); // free search
    company = vetConflict(c, company);
    // Business kind (agency/investor/media) from free industry-filtered searches.
    if (company?.id && zi.classifyCompany) {
      try {
        const k = await zi.classifyCompany(company);
        if (k) {
          company = { ...company, kind: k.kind };
          steps.push({ text: `${company.name} is ${k.kind === "Operator" ? "not an agency, investor or media company" : `a ${k.kind.toLowerCase()}`} (ZoomInfo industry filter, free)` });
        }
      } catch (e) {
        steps.push({ text: `Couldn't check ${company.name}'s industry: ${e.message}` });
      }
    }
    if (c.kind === "domain" && !company) missedDomains.add(rootDomain(c.value));
    await chrome.storage.local.set({ [companyKey]: { company, cachedAt: Date.now() } });
    steps.push({ text: `${c.source} → "${c.value}" → ${company ? `${company.name}${company.matchScore != null ? ` (match ${Math.round(company.matchScore * 100)}%)` : ""}` : "no close ZoomInfo match"}` });
    return company;
  }

  // Nothing in the profile led to a ZoomInfo company: look the author up as
  // a person (free contact search) and take their employer, if the profile
  // backs the match up (people.js).
  async function findByPerson() {
    const fullName = personName(profile);
    if (!fullName || !zi.searchPeople) return false;
    let people, total;
    try {
      ({ people, total } = await zi.searchPeople({ fullName }));
    } catch (e) {
      steps.push({ text: `ZoomInfo person search failed: ${e.message}` });
      return false;
    }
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
      if (await findByPerson()) return store(out);
      out.status = "anonymous";
      if (TCO.test(`${profile.website} ${profile.bio}`)) steps.push({ text: "Some t.co links couldn't be unwrapped." });
      TCO.lastIndex = 0;
      steps.push({ text: profile.complete
        ? "Nothing in the profile points to a company (no website, affiliation or employer in bio)."
        : "Only the name was available (X's profile data didn't load), so there was nothing to match." });
      return store(out);
    }
    if (await tryAll(candidates)) {
      await checkKnownDomain();
      return store(out);
    }
    // The rules' guesses all missed: let the model read the profile, then try its answer.
    if (!aiAsked) {
      const extra = await askAi();
      if (extra.length && (await tryAll(extra))) {
        await checkKnownDomain();
        return store(out);
      }
    }
  } catch (e) {
    out.status = "error";
    out.error = e instanceof ZiError ? e.message : String(e);
    steps.push({ text: `ZoomInfo error: ${out.error}` });
    return out;
  }
  try {
    if (await findByPerson()) return store(out);
  } catch (e) {
    steps.push({ text: `ZoomInfo person search failed: ${e.message}` });
  }
  out.status = "unmatched";
  return store(out);
}

// Lookups finish concurrently; serialize the read-modify-write of `recent`.
let recentChain = Promise.resolve();
async function store(result) {
  await chrome.storage.local.set({ [`p:${result.handle.toLowerCase()}`]: result });
  recentChain = recentChain.then(async () => {
    const { recent = [] } = await chrome.storage.local.get("recent");
    const next = [result.handle, ...recent.filter((h) => h.toLowerCase() !== result.handle.toLowerCase())].slice(0, 50);
    await chrome.storage.local.set({ recent: next });
  });
  await recentChain;
  return result;
}

async function lookupPerson(handle) {
  const key = `p:${handle.toLowerCase()}`;
  const r = (await chrome.storage.local.get(key))[key];
  if (!r?.company) return { error: "Size the company first." };
  if (r.person) return r;
  const settings = await getSettings();
  try {
    // Free: the contact search returns title and employer, no credit needed.
    const zi = zoomInfoFor(settings);
    const fullName = personName(r.profile) || r.profile.name || handle;
    const { people } = await zi.searchPeople({ fullName, companyId: r.company.id });
    const p = people.find((x) => !r.company.id || x.companyId === String(r.company.id)) || null;
    r.person = p ? { name: p.name, title: p.title, provenance: p.provenance } : null;
    r.personStatus = r.person ? "found" : "not-found";
  } catch (e) {
    r.personStatus = "error";
    r.personError = e.message;
  }
  await chrome.storage.local.set({ [key]: r });
  return r;
}

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => /^(p|c\d*|d):/.test(k) || k === "recent"));
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case "size":
        return sizeProfile(msg.profile, { force: msg.force });
      case "person":
        return lookupPerson(msg.handle);
      case "focus":
        await chrome.storage.session.set({ focus: msg.handle });
        if (sender.tab?.id != null) await chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {});
        return { ok: true };
      case "settings:get":
        return getSettings();
      case "settings:set":
        return saveSettings(msg.patch);
      case "budget:approve": {
        const s = await getSettings();
        return saveSettings({ budget: { approved: s.budget.used + msg.extra, used: s.budget.used } });
      }
      case "tools:list":
        return zoomInfoFor({ ...(await getSettings()), mode: "live" }).listTools();
      case "ai:status":
        return { availability: await llmAvailability(), enabled: (await getSettings()).aiMatch };
      case "auth:status":
        return authStatus();
      case "auth:signin":
        return signIn().catch((e) => ({ ...e, error: e.message, kind: e.kind }));
      case "auth:signout":
        return signOut();
      case "cache:clear":
        await clearCache();
        return { ok: true };
      default:
        return { error: `unknown message ${msg.type}` };
    }
  })().then(reply, (e) => reply({ error: String(e?.message || e) }));
  return true;
});
