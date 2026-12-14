import "./model.js";

const { TIERS } = globalThis.LinkedXModel;
const enterprise = TIERS.find(t => t.id === "enterprise");
const defaults = {
  mode: "sample", token: "", mcpUrl: "", oauthClient: { name: "", id: "", secret: "" },
  tools: { company: "", person: "" }, me: { tier: "", kind: "", pastEmployers: [] },
  skin: true, aiMatch: true, fadeFar: false, budget: { approved: 10, used: 0 },
  icps: [], feedFilter: "all", setupDismissed: false, stageChosen: false, lookupRevision: 0,
};

// Only migrate the exact presets shipped with the previous version. User-authored
// ranges, titles, names, and activation choices take precedence.
function migratePreset(p) {
  const keys = Object.keys(p).filter(k => !["id", "name", "enabled"].includes(k));
  if (keys.length === 1 && p.id === "large" && p.name === "Enterprise" && p.min === "1000") {
    return { ...p, min: String(enterprise.min) };
  }
  if (keys.length === 1 && p.id === "founder" && p.name === "Founders" && p.titles === "Founder, CEO, Chief Executive") {
    return { ...p, titles: "Founder" };
  }
  return p;
}

export function normalizeSettings(stored = {}) {
  const s = { ...defaults, ...stored };
  for (const name of ["me", "budget", "oauthClient", "tools"]) s[name] = { ...defaults[name], ...stored[name] };
  if (!Object.hasOwn(stored, "stageChosen")) {
    // Older builds wrote Startup / Operator even if the reader never chose a stage.
    const legacyDefault = s.me.tier === "startup" && s.me.kind === "Operator" &&
      !s.me.pastEmployers?.length && !s.fadeFar;
    if (legacyDefault) s.me = { ...s.me, tier: "", kind: "" };
    s.stageChosen = !!s.me.tier;
  }
  s.icps = Array.isArray(stored.icps) ? stored.icps.filter(p => p?.id && p.name).map(migratePreset) : [];
  if (stored.icpOnly && !stored.feedFilter) s.feedFilter = "icp";
  delete s.icpOnly;
  if (!["all", "icp", "stage", "saved", "past", "titles"].includes(s.feedFilter) ||
      (s.feedFilter === "icp" && !s.icps.some(p => p.enabled)) ||
      (s.feedFilter === "stage" && !s.me.tier) ||
      (s.feedFilter === "past" && !s.me.pastEmployers?.length)) s.feedFilter = "all";
  return s;
}

// Configured secrets and tool overrides belong in extension pages, never feed messages.
export function feedSettings(s) {
  const { mode, me, skin, fadeFar, icps, feedFilter, budget, setupDismissed, lookupRevision } = s;
  return { mode, me, skin, fadeFar, icps, feedFilter, budget, setupDismissed, lookupRevision };
}
