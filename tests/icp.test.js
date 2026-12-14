import { test } from "node:test";
import assert from "node:assert/strict";
import { tierFor, rangeText, TIERS } from "../src/classify.js";
import { normalizeSettings, feedSettings } from "../src/settings.js";
import { leaders, reportOptions } from "../src/research.js";
import "../src/icp.js";

const { evaluate, snapshot, templates, validate } = globalThis.LinkedXFit;
const { seniorities } = globalThis.LinkedXModel;
const sized = (title, fields = {}) => ({ status: "sized", person: { title }, company: { id: "1", employees: 1500, ...fields } });
const fits = (p, title, fields) => evaluate(p, sized(title, fields)).fits;

test("HQ matches a location component or state alias, never a substring", () => {
  for (const hq of ["Chicago, IL", "Boca Raton, FL, US", "Calgary, Alberta, Canada", "Cape Town, South Africa", "Newcastle, UK"]) {
    assert.equal(fits({ places: "CA" }, "", { hq }), false, hq);
  }
  assert.equal(fits({ places: "CA" }, "", { city: "San Diego", state: "California", country: "United States" }), true);
  assert.equal(fits({ places: "California" }, "", { hq: "San Francisco, CA, US" }), true);
  assert.equal(fits({ places: "California" }, "", { city: "Toronto", country: "CA" }), false);
  assert.equal(fits({ places: "Canada" }, "", { city: "Toronto", country: "CA" }), true);
  assert.equal(fits({ places: "NY, United States" }, "", { hq: "Chicago, IL, USA" }), true);
  assert.equal(fits({ places: "Sao Paulo" }, "", { city: "São Paulo" }), true);
  assert.equal(fits({ places: "York" }, "", { hq: "New York, NY, US" }), false);
  assert.equal(evaluate({ places: "NY" }, sized("CEO")).missing, 1);
});

test("role and seniority match the subject, not the executive they support", () => {
  for (const title of ["Assistant to the CEO", "Executive Assistant to CEO & Founder", "Former CEO", "ex-CEO",
    "CEO’s Assistant", "Advisor to the CEO", "Office of the CEO", "Chief of Staff to the CEO", "CEO coach", "nonceo", "Not CEO"]) {
    assert.equal(fits({ titles: "CEO" }, title), false, title);
    assert.equal(fits({ level: "Executive" }, title), false, title);
  }
  for (const title of ["Chief Executive Officer", "CEO", "Co-founder & CEO"]) assert.equal(fits({ titles: "CEO" }, title), true);
  for (const title of ["Cofounder", "Founder & CTO", "Co-founder", "Co Founder"]) assert.equal(fits(templates[0], title), true, title);
  assert.equal(fits(templates[0], "CEO"), false);
  assert.equal(fits({ titles: "VP Sales" }, "Senior Vice President of Sales"), true);
  assert.equal(fits({ titles: "sales" }, "Salesforce Architect"), false);
  assert.deepEqual(seniorities("Vice President, Customer Success"), ["VP"]);
  assert.deepEqual(seniorities("Product Owner"), ["Individual contributor"]);
  assert.deepEqual(seniorities("HR Business Partner"), ["Individual contributor"]);
  assert.deepEqual(leaders([{ companyId: "1", name: "Sam", title: "Executive Assistant to CEO" }], { id: "1" }), []);
});

test("stage ranges and templates have one inclusive boundary", () => {
  for (const n of [1, 9, 10, 199, 200, 1500, 1999, 2000, 1e6]) {
    const tier = tierFor(n);
    assert.equal(TIERS.filter(t => t.min <= n && n <= t.max).length, 1);
    const found = templates.filter(p => p.min && fits(p, "", { employees: n }));
    assert.deepEqual(found.map(p => p.id), n < 10 ? [] : [tier.id]);
  }
  assert.equal(tierFor(0), null);
  assert.equal(tierFor(1).label, "1–9 employees");
  assert.equal(rangeText(tierFor(1500)), "200–1,999 employees");
  assert.equal(rangeText(tierFor(2000)), "2,000+ employees");
});

test("unknowns and tenuous identities cannot report a full fit", () => {
  const p = { min: "200", titles: "Founder" };
  for (const r of [
    sized("Founder", { matchAmbiguous: true }), sized(""),
    { ...sized("Founder"), candidate: { confidence: 0.5, source: "Bio mention" } },
    { ...sized("Founder"), candidate: { kind: "person", confidence: 0.6 } },
    { ...sized("Founder"), candidate: { source: "Bio mention (past role)" } },
  ]) {
    const result = evaluate(p, r);
    assert.equal(result.fits, false);
    assert.equal(result.score, null);
    assert.ok(result.reason || result.missing);
  }
  const r = evaluate({ revMax: "0" }, sized("Founder", { revenueUsd: 0 }));
  assert.equal(r.fits, true);
});

test("one author in overlapping profiles contributes once to coverage", () => {
  const profiles = [{ id: "a", min: 200, enabled: true }, { id: "b", titles: "CEO", enabled: true }];
  const state = snapshot(new Map([["j", sized("CEO")], ["k", sized("CEO", { matchAmbiguous: true })], ["l", { status: "pending" }]]), profiles);
  assert.deepEqual([...state.matches], ["j"]);
  assert.deepEqual([...state.resolved], ["j"]);
  assert.deepEqual([...state.pending], ["l"]);
  assert.deepEqual(state.groups.get("a"), state.groups.get("b"));
});

test("editor rejects empty terms, reversed ranges and fractional employees", () => {
  for (const p of [{ titles: ", ," }, { min: "1.5" }, { revMax: "-1" }, { min: "6", max: "2" }, { places: "..." }]) {
    assert.ok(validate({ name: "A", ...p }));
  }
  assert.equal(validate({ name: "A", revMin: "0.5" }), null);
});

test("no implied startup or ICP, and deliberate settings and custom profiles survive migration", () => {
  const me = { tier: "startup", kind: "Operator", pastEmployers: [] };
  assert.equal(normalizeSettings().me.tier, "");
  assert.equal(normalizeSettings({ me }).me.tier, "");
  assert.deepEqual(normalizeSettings({ me, stageChosen: true }).me, me);
  const s = normalizeSettings({ icpOnly: true, icps: [
    { id: "large", name: "Enterprise", min: "1000", enabled: true },
    { id: "custom", name: "Enterprise", min: "1000", enabled: true },
    { id: "founder", name: "Founders", titles: "Founder, CEO, Chief Executive", enabled: false },
  ] });
  assert.equal(s.feedFilter, "icp");
  assert.equal(s.icps[0].min, "2000");
  assert.equal(s.icps[1].min, "1000");
  assert.equal(s.icps[2].titles, "Founder");
  assert.equal(normalizeSettings({ ...s, icps: [] }).feedFilter, "all");
  assert.equal(normalizeSettings({ feedFilter: "stage" }).feedFilter, "all");
  assert.equal(normalizeSettings({ feedFilter: "past" }).feedFilter, "all");
  assert.deepEqual(normalizeSettings(s), s);
  for (const key of ["oauthClient", "token", "mcpUrl", "tools"]) assert.equal(key in feedSettings(s), false);
});

test("only tools with valid company-scoped arguments get an action and a cost", () => {
  const companies = { type: "array", items: { properties: { companyId: { type: "integer" } } } };
  const tools = [
    { name: "enrich_companies", inputSchema: { properties: { companies } } },
    { name: "search_contacts", inputSchema: { properties: { companyId: { type: "string" } } } },
    { name: "search_intent", inputSchema: { properties: { companyIdList: { type: "array", items: { type: "integer" } } } } },
    { name: "search_scoops", inputSchema: { properties: { keyword: {} } } },
    { name: "enrich_company_signals", inputSchema: { properties: { companies: { ...companies, items: { ...companies.items, required: ["domain"] } } } } },
  ];
  const options = reportOptions(tools, { id: "123" });
  assert.deepEqual(Object.keys(options), ["overview", "leaders", "intent"]);
  assert.equal(options.overview.credits, 1);
  assert.equal(options.leaders.credits, 0);
  assert.equal(options.intent.credits, null);
  assert.deepEqual(Object.keys(reportOptions(tools, { id: "non-numeric" })), ["leaders"]);
});
test("leadership rules handle supporting roles, dotted initials and vice presidents", () => {
  for (const title of ["Founder’s Associate", "Executive Assistant, CEO", "Aspiring CEO", "Founders Office",
    "Former CEO & Co-founder", "Advisor to the Cofounder", "Partner Marketing Manager"]) {
    assert.equal(fits({ level: "Executive" }, title), false, title);
    assert.equal(fits({ titles: "CEO, Founder" }, title), false, title);
  }
  assert.equal(fits({ titles: "CEO" }, "C.E.O."), true);
  assert.equal(fits({ titles: "President" }, "Vice President of Sales"), false);
  assert.equal(fits({ titles: "President" }, "President & CFO"), true);
  assert.equal(fits({ level: "Executive" }, "CISO"), true);
});
test("draft preview separates known mismatches from missing evidence and pending job titles", () => {
  const r = new Map([
    ["maya", sized("Founder", { employees: 38 })],
    ["too-small", sized("", { employees: 2 })],
    ["pending", { status:"sized", company:{name:"Example",employees:27} }],
    ["waiting", { status:"pending" }],
    ["unknown", { status:"anonymous" }],
    ["guess", sized("Founder", { employees: 25, matchAmbiguous: true })],
  ]);
  const profile = { id:"founder", enabled:true, min:"10", max:"100", titles:"Founder" };
  const { matched, missed, unknown, checking } = globalThis.LinkedXFit.preview(r, profile);
  const keys = rows => rows.map(item => item.key);
  assert.deepEqual(keys(matched), [...snapshot(r, [profile]).matches]);
  assert.deepEqual(keys(matched), ["maya"]);
  assert.deepEqual(keys(missed), ["too-small"]);
  assert.deepEqual(keys(checking), ["pending", "waiting"]);
  assert.deepEqual(keys(unknown), ["unknown", "guess"]);
});
