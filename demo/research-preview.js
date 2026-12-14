// A local-only, fictional connected state for exercising paid-action UI.
// All messages terminate here. It never imports the network client or worker.
import { createPanelFixture } from "./panel-fixture.js";
import { feedSettings } from "../src/settings.js";

const { chrome, db } = createPanelFixture();
const profiles = document.getElementById("zic-demo-profiles");
const users = JSON.parse(profiles.textContent).map(p => ({ ...p, complete: true }));
profiles.remove();
// Stress the horizontal space X gives a header, including an unbroken brand,
// a long active ICP, four-digit action counts and a company-only result.
if (location.hash === "#long") {
  const r = db["p:mayaokafor"];
  r.company = { ...r.company, name: "NorthwindAnalyticsInternationalHoldings", industry: "Cloud Infrastructure & Business Intelligence",
    hq: "San Francisco, California, United States" };
  r.person = { ...r.person, title: "Co-founder and Executive Vice President of Revenue Operations, North America" };
  db.settings.icps[0].name = "Founders building cloud infrastructure products";
  db.settings.icps.push({ id: "technology", name: "Technology executives", titles: "Founder, CTO", enabled: true });
  for (const span of document.querySelectorAll("article:first-child [role=group] button span")) {
    if (span.textContent) span.textContent = "12.8K";
  }
  const second = db["p:dreyes_revops"];
  second.person = null;
  second.personStatus = "not-found";
  const third = db["p:priyabuilds"];
  third.company = { ...third.company, matchAmbiguous: true };
}
const send = chrome.runtime.sendMessage;
const cached = {};
const options = {
  overview: { credits: 1, source: "enrich_companies" },
  leaders: { credits: 0, source: "search_contacts", pageSize: 25 },
  news: { credits: null, source: "search_scoops" },
};
async function answer(msg) {
  if (msg.type === "settings:get" || msg.type === "settings:set") return feedSettings(await send(msg));
  if (msg.type === "size") {
    const r = db["p:" + msg.profile.handle];
    if (!r) return { mode: "live", status: "anonymous" };
    const report = cached[r.company.id]?.overview;
    return structuredClone({ ...r, company: report?.company || r.company, profile: msg.profile });
  }
  if (msg.type === "company:options") return { options, cached: cached[msg.companyId] || {} };
  if (msg.type === "company:report") {
    const record = db["p:" + msg.handle];
    if (record?.company?.id !== msg.companyId) return { error: "Wrong company" };
    const { credits } = options[msg.kind];
    if (credits !== 0 && msg.approvedCost !== credits) return { error: "Review required" };
    const history = cached[msg.companyId] ||= {};
    if (history[msg.kind]) return history[msg.kind];
    if (credits !== 0) {
      const budget = { ...db.settings.budget, used: db.settings.budget.used + 1 };
      await send({ type: "settings:set", patch: { budget } });
    }
    const at = Date.now();
    const report = msg.kind === "overview" ? { at, company: { ...record.company, description: "The company builds analytics tools for software teams." } }
      : { at, rows: msg.kind === "leaders" && record.person ? [{ name: record.person.name, title: record.person.title }] : [] };
    await chrome.storage.local.set({ ["report:" + msg.companyId + ":" + msg.kind]: report });
    return history[msg.kind] = report;
  }
  return send(msg);
}
window.chrome ||= {};
Object.assign(window.chrome, { storage: { local: chrome.storage.local, onChanged: { addListener(fn) { chrome.storage.local.onChanged.addListener(ch => fn(ch, "local")); } } },
  runtime: { id: "fixture", sendMessage(msg, cb) { answer(msg).then(cb); } },
});
for (const name of ["icp", "content", "ui", "views", "drawer", "skin"]) await import("/src/" + name + ".js");
window.postMessage({ source: "zic-page", kind: "users", users }, location.origin);
