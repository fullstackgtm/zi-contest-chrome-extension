import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { companyCandidates, handleVariants } from "../src/resolve.js";
import { bestMatch, nameSimilarity, normalizeCompanies } from "../src/zoominfo.js";
import { llmCandidates, parseAnswer, profileText } from "../src/llm.js";

const top = (p) => companyCandidates(p).map((c) => `${c.kind}:${c.value}`);

test("verified business accounts are their own company", () => {
  const cs = top({ handle: "attio", name: "Attio", verifiedType: "Business", website: "https://attio.com", bio: "The AI-native CRM" });
  assert.deepEqual(cs.slice(0, 2), ["domain:attio.com", "name:Attio"]);
});

test("a bio @mention resolves through the mentioned account's website", () => {
  const p = { handle: "zeeg", name: "David Cramer", bio: "founder of @getsentry", linked: { getsentry: { name: "Sentry", website: "https://sentry.io" } } };
  assert.equal(top(p)[0], "domain:sentry.io");
  // Without the linked account: the handle, then the handle as a brand name.
  assert.deepEqual(top({ handle: "zeeg", bio: "founder of @getsentry" }), ["name:getsentry", "name:sentry"]);
});

test("affiliation badge uses the affiliate account's website first", () => {
  const p = { handle: "d", affiliation: { name: "Globex Corporation", handle: "globexcorp" }, linked: { globexcorp: { website: "https://www.globex.com" } } };
  assert.equal(top(p)[0], "domain:globex.com");
});

test("handle variants strip brand wrappers but keep real names", () => {
  assert.deepEqual(handleVariants("getsentry"), ["sentry"]);
  assert.deepEqual(handleVariants("northwindhq"), ["northwind"]);
  assert.deepEqual(handleVariants("useattio"), ["attio"]);
  assert.deepEqual(handleVariants("Base44"), []);
});

test("'of' only links a role to an @handle, not to job titles", () => {
  assert.deepEqual(top({ handle: "l", bio: "Director of Demand Gen at Tessera Health." }), ["name:Tessera Health"]);
  assert.deepEqual(top({ handle: "h", bio: "Head of Product. Dog dad." }), []);
});

test("accelerator tags are dropped from names", () => {
  assert.deepEqual(top({ handle: "n", name: "Nathan | Jog (YC W27)" }), ["name:Jog"]);
});

test("employer in the display name", () => {
  assert.deepEqual(top({ handle: "j", name: "Jane Doe | Acme Robotics" }), ["name:Acme Robotics"]);
});

test("fuzzy name matching accepts real variants and rejects lookalikes", () => {
  assert.equal(nameSimilarity("Supermicro", "Super Micro Computer, Inc."), 0.85);
  assert.equal(nameSimilarity("sentry", "Functional Software, Inc. (Sentry)"), 0.85);
  assert.equal(nameSimilarity("Stripe", "Stripe, Inc."), 1);
  assert.ok(nameSimilarity("Demand", "Demandbase") < 0.7);
  assert.ok(nameSimilarity("newco", "Newcomb Corp") < 0.7);
});

test("bestMatch picks the matching domain, not ZoomInfo's first hit", () => {
  const hits = [{ name: "Sentry Insurance", domain: "sentry.com" }, { name: "Functional Software (Sentry)", domain: "sentry.io" }];
  assert.equal(bestMatch({ kind: "domain", value: "sentry.io" }, hits).company.domain, "sentry.io");
  assert.equal(bestMatch({ kind: "name", value: "Demand" }, [{ name: "Demandbase", domain: "demandbase.com" }]), null);
});

test("normalizeCompanies reads every search result", () => {
  const search = { data: [
    { id: "1", attributes: { name: "Sentry Insurance", website: "www.sentry.com", employeeCount: 4000 } },
    { id: "2", attributes: { name: "Functional Software", website: "www.sentry.io", employeeCount: 300 } },
  ] };
  assert.deepEqual(normalizeCompanies(search).map((c) => c.domain), ["sentry.com", "sentry.io"]);
});

test("LLM answers are parsed defensively and ranked below explicit signals", () => {
  assert.equal(parseAnswer('{"employer":null,"domain":null,"isCompanyAccount":false,"confidence":0}'), null);
  assert.equal(parseAnswer('{"employer":"Unknown","domain":null,"isCompanyAccount":false,"confidence":0.9}'), null);
  assert.equal(parseAnswer("not json"), null);
  const a = parseAnswer('{"employer":"Stripe","domain":"https://www.stripe.com/","isCompanyAccount":false,"confidence":0.8}');
  assert.deepEqual(a, { employer: "Stripe", domain: "stripe.com", isCompanyAccount: false, confidence: 0.8 });
  const cs = llmCandidates(a);
  assert.deepEqual(cs.map((c) => `${c.kind}:${c.value}`), ["domain:stripe.com", "name:Stripe"]);
  assert.ok(cs.every((c) => c.confidence < 0.7));
  assert.match(profileText({ handle: "x", bio: "eng @getsentry", linked: { getsentry: { name: "Sentry", website: "sentry.io" } } }), /Linked account @getsentry: name "Sentry", website sentry\.io/);
});

test("page hook turns X's GraphQL users into profiles", async () => {
  const posted = [];
  const xResponse = {
    data: { home: { home_timeline_urt: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: {
      core: { user_results: { result: {
        __typename: "User",
        core: { screen_name: "zeeg", name: "David Cramer" },
        legacy: {
          description: "founder of @getsentry https://t.co/abc",
          entities: { description: { urls: [{ url: "https://t.co/abc", expanded_url: "https://cra.mr", display_url: "cra.mr" }] } },
        },
        verification: { verified_type: "" },
        website: { url: "https://t.co/web1" },
        profile_bio: { entities: { url: { urls: [{ url: "https://t.co/web1", expanded_url: "https://usejog.com" }] } } },
        affiliates_highlighted_label: { label: { description: "Sentry", url: { url: "https://twitter.com/getsentry" } } },
      } } },
    } } } } }] }] } } },
  };
  const window = {
    location: { origin: "https://x.com" },
    postMessage: (m) => posted.push(m),
    fetch: async () => new Response(JSON.stringify(xResponse)),
  };
  const XMLHttpRequest = function () {};
  XMLHttpRequest.prototype.open = () => {};
  XMLHttpRequest.prototype.send = () => {};
  const ctx = vm.createContext({ window, location: window.location, XMLHttpRequest, URL, JSON, Response });
  vm.runInContext(readFileSync(new URL("../src/page-hook.js", import.meta.url), "utf8"), ctx);
  await window.fetch("https://x.com/i/api/graphql/AbC123/HomeTimeline?variables=%7B%7D");
  await new Promise((r) => setTimeout(r, 20));
  // Objects from the vm context are from another realm; compare as plain JSON.
  const users = JSON.parse(JSON.stringify(posted.find((m) => m.kind === "users")?.users || []));
  assert.equal(users?.length, 1);
  assert.deepEqual(
    { handle: users[0].handle, bio: users[0].bio, website: users[0].website, affiliation: users[0].affiliation },
    { handle: "zeeg", bio: "founder of @getsentry cra.mr", website: "https://usejog.com", affiliation: { name: "Sentry", handle: "getsentry" } },
  );
});

test("a website that spells the affiliation's name outranks the bare name", () => {
  const cs = top({ handle: "prukalpa", website: "https://atlan.com/", bio: "Cofounder @AtlanHQ",
    affiliation: { handle: "AtlanHQ", name: "Atlan" } });
  assert.equal(cs[0], "domain:atlan.com");
});

test("a handle like @raindrop_ai suggests its domain, which must match exactly", () => {
  const cs = companyCandidates({ handle: "ev", bio: "Marketing @raindrop_ai", affiliation: { handle: "raindrop_ai", name: "Raindrop" } });
  assert.deepEqual([cs[0].kind, cs[0].value, cs[0].strict], ["domain", "raindrop.ai", true]);
  const shop = [{ id: "1", name: "Raindrop eShop", domain: "raindrop.com.bd", employees: 25 }];
  assert.equal(bestMatch(cs[0], shop), null);
  assert.equal(bestMatch(cs[0], [{ id: "2", name: "Raindrop", domain: "raindrop.ai", employees: 20 }]).company.id, "2");
});

test("two different companies with the same name make a name match ambiguous", () => {
  const atlans = [
    { id: "1", name: "Atlan Holdings Berhad", domain: "atlan.com.my", employees: 1075 },
    { id: "2", name: "Atlan", domain: "atlan.com", employees: 300 },
  ];
  assert.equal(bestMatch({ kind: "name", value: "Atlan" }, atlans).ambiguous, true);
  assert.ok(!bestMatch({ kind: "name", value: "Gumloop" }, [{ id: "3", name: "Gumloop", domain: "gumloop.com", employees: 45 }]).ambiguous);
});

test("the model's company-website answer is parsed strictly", async () => {
  const { parseDomainAnswer, domainPrompt } = await import("../src/llm.js");
  assert.deepEqual(parseDomainAnswer('{"domain":"https://www.sentry.io/welcome","confidence":0.9}'), { domain: "sentry.io", confidence: 0.9 });
  assert.equal(parseDomainAnswer('{"domain":"sentry.io","confidence":0.3}'), null);
  assert.equal(parseDomainAnswer('{"domain":null,"confidence":0}'), null);
  assert.equal(parseDomainAnswer('{"domain":"not a domain","confidence":0.9}'), null);
  assert.equal(parseDomainAnswer("garbage"), null);
  assert.match(domainPrompt("Sentry", "Bio: eng @getsentry"), /Company name: Sentry\nMentioned in: Bio: eng @getsentry/);
});

test("a name match at another domain is rejected when the profile's domain for that name missed", async () => {
  const { conflictingDomain } = await import("../src/resolve.js");
  const hubei = { name: "Hubei Mailyard Share", domain: "mailyard.com.cn" };
  assert.equal(conflictingDomain("Mailyard", hubei, new Set(["mailyard.ai"])), "mailyard.ai");
  assert.equal(conflictingDomain("Mailyard AI", hubei, new Set(["mailyard.ai"])), "mailyard.ai");
  assert.equal(conflictingDomain("Mailyard", { name: "Mailyard", domain: "mailyard.ai" }, new Set(["mailyard.ai"])), null);
  assert.equal(conflictingDomain("Mailyard", hubei, new Set()), null); // no known domain: nothing to contradict
  assert.equal(conflictingDomain("Atlan", { name: "Atlan", domain: "atlan.com" }, new Set(["janedoe.com"])), null);
});

test("an affiliation with no website ranks below the product the bio names", () => {
  const dax = { handle: "thdxr", name: "dax", website: "https://thdxr.com", bio: "building @opencode at @anomalyco\nnot the ceo",
    affiliation: { handle: "anomalyco", name: "Anomaly" },
    linked: { anomalyco: { name: "Anomaly", website: "", verifiedType: "Business" }, opencode: { name: "OpenCode", website: "https://opencode.ai" } } };
  const cs = top(dax);
  assert.equal(cs[0], "domain:opencode.ai");
  assert.ok(cs.indexOf("name:Anomaly") > cs.indexOf("domain:opencode.ai"));
  // The badge's account wasn't loaded: no reason to doubt the name.
  assert.equal(top({ ...dax, linked: {} })[0], "name:Anomaly");
});
test("a website cannot confirm a namesake, an unrelated first hit or a company with no domain", () => {
  const candidate = { kind:"domain", value:"atlas.example" };
  const results = [
    { id:"1", name:"Other", domain:"somewhere.invalid" }, { id:"2", name:"Atlas", domain:"atlas.com" },
    { id:"3", name:"Atlas" }, { id:"4", name:"Atlas", domain:"notatlas.example" },
  ];
  assert.equal(bestMatch(candidate, results), null);
  const related = { id:"5", name:"Atlas", domain:"app.atlas.example" };
  assert.equal(bestMatch(candidate, [...results, related]).company.id, "5");
  assert.equal(bestMatch({ ...candidate, strict:true }, [related]), null);
  const correct = { id:"6", name:"Atlas", domain:"https://WWW.Atlas.Example/about" };
  assert.equal(bestMatch(candidate, [...results, correct]).score, 1);
  assert.ok(bestMatch({kind:"name", value:"Atlas"}, [{id:"1",name:"Atlas"},{id:"2",name:"Atlas"}]).ambiguous);
});

test("missing or ranged headcount stays unknown and structured ZoomInfo values produce readable company data", () => {
  const values = normalizeCompanies({data:[
    { type:"Company", id:"1", attributes:{ name:"One", website:"WWW.ONE.EXAMPLE", revenue:"$6.5M" } },
    { type:"Company", id:"2", attributes:{ name:"Two", employeeCount:"11–50", revenue:"$1M - $5M" } },
    { id:"3", name:"Three", employeeCount:"1,200", industries:[{id:"99"},{name:"Cloud"}], primaryIndustry:{name:"Software"},
      city:"San Diego", state:{code:"CA"}, country:{name:"United States"}, revenue:"USD 3,200,000" },
    { id:"4", name:"Four", employees:0, revenue:-50 },
    { firstName:"Someone", lastName:"Else", employeeCount: 100 },
  ]});
  assert.equal(values.length, 4);
  assert.deepEqual(values.map(o=>o.employees), [undefined, undefined, 1200, undefined]);
  assert.deepEqual(values.map(o=>o.revenueUsd), [6500000, undefined, 3200000, undefined]);
  assert.equal(values[0].domain, "one.example");
  assert.equal(values[2].industry, "Software");
  assert.equal(values[2].hq, "San Diego, CA, United States");
  assert.deepEqual(values[2].subIndustries, ["Cloud"]);
});
