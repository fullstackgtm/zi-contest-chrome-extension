// Service worker: resolves X profiles to companies, caches, and enforces the
// live-credit budget. Content scripts and the side panel talk to it by message.

import { companyCandidates } from "./resolve.js";
import { badgeFor } from "./classify.js";
import { createZoomInfo, ZiError } from "./zoominfo.js";

const DEFAULTS = {
  mode: "sample", // "sample" | "live"
  token: "",
  mcpUrl: "",
  tools: { company: "", person: "" },
  me: { tier: "startup", kind: "Operator", pastEmployers: [] },
  fadeFar: false,
  budget: { approved: 10, used: 0 }, // live ZoomInfo calls allowed before asking again
};
const TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_CANDIDATES_LIVE = 2;

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) await chrome.storage.local.set({ settings: DEFAULTS });
});
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...settings, me: { ...DEFAULTS.me, ...settings?.me }, budget: { ...DEFAULTS.budget, ...settings?.budget } };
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
    if (cached && Date.now() - cached.at < TTL_MS && cached.mode === settings.mode) {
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

async function resolve(profile, settings) {
  const zi = createZoomInfo(settings);
  const candidates = companyCandidates(profile);
  const steps = [];
  const out = { handle: profile.handle, profile, mode: settings.mode, candidates, steps, at: Date.now() };

  if (!candidates.length) {
    out.status = "anonymous";
    steps.push({ text: "Nothing in the profile points to a company (no website, affiliation or employer in bio)." });
    return store(out);
  }

  const tries = settings.mode === "live" ? candidates.slice(0, MAX_CANDIDATES_LIVE) : candidates;
  for (const c of tries) {
    const companyKey = `c:${settings.mode}:${c.kind}:${c.value.toLowerCase()}`;
    let company = (await chrome.storage.local.get(companyKey))[companyKey];
    if (company && Date.now() - company.cachedAt < TTL_MS) {
      steps.push({ text: `${c.source} → "${c.value}" → cached ${company.company ? company.company.name : "no match"}` });
      company = company.company;
    } else {
      try {
        company = await zi.lookupCompany(c); // free search
        // Industry (agency/investor) needs a paid enrich; only within budget.
        if (company?.id && zi.mode === "live") {
          if (await spend(settings)) {
            const rich = await zi.enrichCompany(company);
            if (rich) company = { ...company, ...rich, id: company.id };
            steps.push({ text: `Enriched ${company.name} for industry (1 ZoomInfo credit)` });
          } else {
            out.creditsPaused = true;
            steps.push({ text: `Skipped industry enrich for ${company.name}: credit budget used up. Size comes from the free search.` });
          }
        }
      } catch (e) {
        out.status = "error";
        out.error = e instanceof ZiError ? e.message : String(e);
        steps.push({ text: `ZoomInfo error on "${c.value}": ${out.error}` });
        return out;
      }
      await chrome.storage.local.set({ [companyKey]: { company, cachedAt: Date.now() } });
      steps.push({ text: `${c.source} → "${c.value}" → ${company ? company.name : "no ZoomInfo match"}` });
    }
    if (company) {
      out.status = "sized";
      out.company = company;
      out.candidate = c;
      out.badge = badgeFor(company, settings.me);
      return store(out);
    }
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
  if (!(await spend(settings))) return { ...r, personStatus: "needs-approval" };
  try {
    r.person = await createZoomInfo(settings).lookupPerson(r.profile.name || handle, r.company);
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
  await chrome.storage.local.remove(Object.keys(all).filter((k) => /^(p|c):/.test(k) || k === "recent"));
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
        return createZoomInfo(await getSettings()).listTools();
      case "cache:clear":
        await clearCache();
        return { ok: true };
      default:
        return { error: `unknown message ${msg.type}` };
    }
  })().then(reply, (e) => reply({ error: String(e?.message || e) }));
  return true;
});
