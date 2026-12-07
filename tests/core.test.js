import { test } from "node:test";
import assert from "node:assert/strict";
import { companyCandidates, rootDomain } from "../src/resolve.js";
import { badgeFor, tierFor } from "../src/classify.js";
import { argsFor, normalizeCompany, createZoomInfo } from "../src/zoominfo.js";

const top = (p) => companyCandidates(p)[0];

test("website beats bio; personal link hubs are ignored", () => {
  assert.deepEqual(
    [top({ handle: "a", website: "https://www.northwind.io/blog", bio: "CEO @northwindhq" }).value],
    ["northwind.io"],
  );
  assert.equal(companyCandidates({ handle: "g", website: "linktr.ee/x", bio: "dms open." }).length, 0);
});

test("affiliation badge is the strongest signal", () => {
  const c = top({ handle: "d", website: "acme.com", affiliation: { name: "Globex Corporation" } });
  assert.equal(c.value, "Globex Corporation");
  assert.equal(c.source, "X affiliation badge");
});

test("role-at-company in bio; past roles rank low", () => {
  const cs = companyCandidates({ handle: "l", bio: "Director of Demand Gen at Tessera Health. Opinions mine." });
  assert.equal(cs[0].value, "Tessera Health");
  const past = companyCandidates({ handle: "p", bio: "Founder @newco. prev @bigco" });
  assert.equal(past[0].value, "newco");
  assert.ok(past.find((c) => c.value === "bigco").confidence < 0.5);
});

test("rootDomain keeps co.uk suffixes", () => {
  assert.equal(rootDomain("app.acme.co.uk"), "acme.co.uk");
  assert.equal(rootDomain("blog.acme.io"), "acme.io");
});

test("tiers, kinds and relevance", () => {
  assert.equal(tierFor(5).id, "solo");
  assert.equal(tierFor(199).id, "startup");
  assert.equal(tierFor(2000).id, "enterprise");
  const me = { tier: "startup", kind: "Operator", pastEmployers: ["globex.com"] };
  assert.equal(badgeFor({ employees: 40, industry: "Software" }, me).relevance, "match");
  assert.equal(badgeFor({ employees: 24, industry: "Business Services", subIndustries: ["Advertising & Marketing Services"] }, me).kind, "Agency");
  const g = badgeFor({ name: "Globex Corporation", domain: "globex.com", employees: 48000 }, me);
  assert.equal(g.relevance, "far");
  assert.equal(g.pastEmployer, true);
});

test("argsFor maps a tool's input schema by property name", () => {
  const tool = { inputSchema: { properties: { companyWebsite: { type: "string" }, companyName: { type: "string" }, rpp: {}, pageSize: { type: "number" } } } };
  assert.deepEqual(argsFor(tool, { domain: "acme.com" }), { companyWebsite: "acme.com", pageSize: 1 });
  assert.deepEqual(argsFor(tool, { name: "Acme" }), { companyName: "Acme", pageSize: 1 });
});

test("normalizeCompany reads a nested enrich-style payload", () => {
  const payload = { data: { result: [{ data: [{ id: 123, name: "Acme", website: "https://www.acme.com", employeeCount: 812, revenue: 95000, industries: [{ name: "Software" }], city: "Denver", country: "United States" }] }] } };
  const c = normalizeCompany(payload);
  assert.equal(c.name, "Acme");
  assert.equal(c.domain, "acme.com");
  assert.equal(c.employees, 812);
  assert.equal(c.revenueUsd, 95000);
  assert.equal(c.industry, "Software");
});

test("sample client resolves the demo profiles end to end", async () => {
  const zi = createZoomInfo({ mode: "sample" });
  const demo = [
    [{ handle: "m", website: "northwind.io", bio: "Co-founder & CEO @northwindhq." }, "Northwind Analytics"],
    [{ handle: "d", affiliation: { name: "Globex Corporation" } }, "Globex Corporation"],
    [{ handle: "l", bio: "Director of Demand Gen at Tessera Health." }, "Tessera Health"],
    [{ handle: "j", website: "jkim.me", bio: "Head of Product at Initech." }, "Initech"],
  ];
  for (const [profile, want] of demo) {
    let got = null;
    for (const c of companyCandidates(profile)) if ((got = await zi.lookupCompany(c))) break;
    assert.equal(got?.name, want, profile.handle);
    assert.match(got.provenance.source, /Sample/);
  }
});

test("normalizeCompany reads real ZoomInfo MCP shapes (values made up)", () => {
  const search = { data: [{ attributes: { city: "Denver", country: "United States", employeeCount: "812", name: "Acme", revenue: 95000000, state: "Colorado", website: "www.acme.com" }, id: "123", type: "Company" }], meta: { totalResults: 1 } };
  const s = normalizeCompany(search);
  assert.deepEqual([s.id, s.name, s.domain, s.employees, s.revenueUsd], ["123", "Acme", "acme.com", 812, 95_000_000]);
  const enrich = { company_1: { success: true, data: { id: "123", name: "Acme", website: "www.acme.com", industries: ["Business Services", "Advertising & Marketing"], primaryIndustry: ["Business Services"], employeeCount: 812, revenue: "95000000", industry: "Business Services" } } };
  const e = normalizeCompany(enrich);
  assert.equal(e.industry, "Business Services");
  assert.equal(badgeFor(e, { tier: "startup" }).kind, "Agency");
});
