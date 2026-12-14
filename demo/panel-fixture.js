// Standalone side-panel fixture for local recording and DOM tests.
// No identity, service worker, network access or on-disk extension storage.
import { SAMPLE_COMPANIES, SAMPLE_PEOPLE } from "../data/sample.js";
import { normalizeSettings } from "../src/settings.js";
import { RESOLVER_V } from "../src/cache.js";
import { badgeFor } from "../src/classify.js";

export function createPanelFixture(connected = true) {
  const db = { recent: [], settings: normalizeSettings(connected ? {
    mode: "live", stageChosen: true, me: { tier: "startup" },
    icps: [{ id: "founder", name: "Founders", enabled: true, titles: "Founder" }],
  } : {}) };
  const calls = [];
  const storage = data => {
    const listeners = [];
    return {
      onChanged: { addListener: listener => listeners.push(listener) },
      async get(keys) {
        return structuredClone(keys == null ? data : Object.fromEntries([].concat(keys).map(key => [key, data[key]])));
      },
      async set(patch) {
        const changes = Object.fromEntries(Object.entries(patch).map(([key, next]) => [key, { oldValue: data[key], newValue: next }]));
        Object.assign(data, structuredClone(patch));
        listeners.forEach(listener => listener(changes));
      },
      async remove(keys) {
        const changes = {};
        for (const key of [].concat(keys)) {
          changes[key] = { oldValue: data[key] };
          delete data[key];
        }
        listeners.forEach(listener => listener(changes));
      },
    };
  };
  const local = storage(db), session = storage({});
  const handles = ["mayaokafor", "dreyes_revops", "priyabuilds", "samw_vc", "lena_demand"];
  SAMPLE_PEOPLE.forEach((person, i) => {
    const handle = handles[i];
    const company = SAMPLE_COMPANIES.find(c => c.domain === person.domain);
    db.recent.push(handle);
    db["p:" + handle] = {
      v: RESOLVER_V, at: Date.now(), profile: { handle, name: person.name, website: company.domain }, mode: "live", handle, person,
      company: { ...company, provenance: { source: "Sample data", tool: "sample.company_lookup" } },
      badge: badgeFor(company, db.settings.me), candidate: { source: "X profile website" }, status: "sized",
    };
  });
  async function sendMessage(msg) {
    calls.push(msg);
    if (msg.type === "research:warm") return { ok: true, access: { companies: true, titles: true } };
    if (msg.type === "auth:status") return { signedIn: connected, user: connected ? { name: "Alex Chen" } : null };
    if (msg.type === "auth:signin" || msg.type === "auth:signout") {
      connected = msg.type === "auth:signin";
      await local.set({ settings: { ...db.settings, mode: connected ? "live" : "sample" } });
      return { signedIn: connected };
    }
    if (msg.type === "ai:status") return { availability: "unavailable" };
    if (msg.type === "settings:get") return structuredClone(db.settings);
    if (msg.type === "settings:set") {
      const me = { ...db.settings.me, ...msg.patch.me };
      await local.set({ settings: normalizeSettings({ ...db.settings, ...msg.patch, me, stageChosen: !!me.tier }) });
      return structuredClone(db.settings);
    }
    if (msg.type === "budget:approve") {
      const { used } = db.settings.budget;
      await local.set({ settings: { ...db.settings, budget: { used, approved: used + msg.extra } } });
      return structuredClone(db.settings);
    }
    if (msg.type === "cache:clear") {
      await local.remove(["recent", ...Object.keys(db).filter(k => k.startsWith("p:"))]);
      return { ok: true };
    }
    if (msg.type === "size") return db["p:" + msg.profile.handle];
    if (msg.type === "tools:list") return [{ name: "sample.company_lookup" }];
    return { error: "Unavailable in this sample." };
  }
  return {
    calls, db,
    chrome: {
      storage: { local, session }, runtime: { sendMessage },
      tabs: { query: async () => [{ id: 1 }], async sendMessage(id, msg) { calls.push({ ...msg, id }); return { ok: true }; } },
    },
  };
}
