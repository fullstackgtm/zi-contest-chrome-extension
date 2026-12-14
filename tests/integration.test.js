import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { feed } from "./helpers/feed.js";
import { createPanelFixture } from "../demo/panel-fixture.js";

// Run all three surfaces against the same local storage and message routes.
// Only Chrome, X data, and the ZoomInfo HTTP responses are fixtures.
test("one profile follows the author from the worker to the feed and panel, through pause and reconnect", { timeout: 12000 }, async t => {
  const { chrome, db } = createPanelFixture(true);
  for (const key of Object.keys(db)) if (key !== "settings") delete db[key];
  Object.assign(db.settings, { token:"test-only", aiMatch:false, icps:[], skin:false });
  const page = new JSDOM(readFileSync(new URL("../sidepanel/panel.html", import.meta.url), "utf8"));
  const original = globalThis.fetch;
  globalThis.chrome = chrome;
  globalThis.document = page.window.document;
  t.after(() => {
    globalThis.fetch = original;
    delete globalThis.chrome;
    delete globalThis.document;
    page.window.close();
  });

  let receive;
  const sender = { tab: { id:1 }, url:"https://example.invalid/home" };
  const deliver = (msg, origin = {}) => new Promise(resolve => receive(structuredClone(msg), origin, value => resolve(structuredClone(value))));
  Object.assign(chrome.runtime, { id:"fixture", getURL:p => "chrome-extension://fixture/" + p, onInstalled:{ addListener() {} },
    onMessage:{ addListener(fn) { receive = fn; } }, sendMessage:msg => deliver(msg) });
  chrome.identity = { getRedirectURL: () => "https://example.invalid/" };
  const http = [];
  globalThis.fetch = async (url, init) => {
    if (url.startsWith("chrome-extension:")) return new Response(null,{status:404});
    const body = JSON.parse(init.body);
    const result = {};
    if (body.method === "tools/list") result.tools = [{ name:"search_companies" }, { name:"search_contacts" }];
    if (body.method === "tools/call") {
      const { name, arguments: args } = body.params;
      http.push(name);
      const company = { id:"4431", name:"Northwind Analytics", website:"northwind.io", employees:38, industry:"Software" };
      const contact = { id:"1", type:"Contact", attributes: { firstName:"Maya", lastName:"Okafor",
        jobTitle:"Co-founder & CEO", company:{ id:company.id, name:company.name } } };
      const data = name === "search_contacts" ? [contact] : args.industryList ? [] : [company];
      result.structuredContent = { data };
    }
    return Response.json({ id: body.id, jsonrpc:"2.0", result }, { headers:{ "Mcp-Session-Id":"account" } });
  };
  await import("../src/background.js?integration");
  const app = await feed(t, {}, {
    url: sender.url, intercept(msg, callback) { deliver(msg, sender).then(callback); return true; },
    beforeLoad(w) { w.chrome.storage.local = chrome.storage.local; },
  });
  chrome.storage.local.onChanged.addListener(app.changed);
  chrome.tabs.sendMessage = (id,msg) => app.message(msg);
  await import("../sidepanel/panel.js?integration");
  const panel = selector => page.window.document.querySelector(selector);
  const { $, w, wait, enter } = app;
  const until = async predicate => {
    for (let i = 0; i < 100 && !predicate(); i++) await wait(25);
    assert.ok(predicate(), predicate.toString());
  };
await until(() => w.__zic.canLookUp());
  assert.equal(w.__zic.settings.skin, false);
  assert.equal(w.__zic.settings.token, undefined);
  assert.equal(panel("#mode-pill").textContent, "Connected");
  panel("#open-icp").click();
  await until(() => $("dialog[open] [data-template=founder]"));
  assert.equal(w.__zic.settings.skin, true);
  $("dialog [data-template=founder]").click();
  $("dialog [type=submit]").click();
  await until(() => $("dialog [data-filter=icp]") && panel("#icp-state").textContent.includes("Founders"));
  $("dialog [data-filter=icp]").click();
  await until(() => panel("#reset-filter").hidden === false);

  const header = $('article [data-testid="User-Name"]');
  w.dispatchEvent(new w.MessageEvent("message", { source:w, data:{source:"zic-page", kind:"users",
    users: [{handle:"northwindhq", name:"Northwind Analytics", website:"northwind.io", complete:true}] } }));
  await enter(header);
  await until(() => $(".lx-chip") && panel("#recent [data-handle=mayaokafor] .live"));
  assert.match(header.textContent,/Co-founder & CEO at Northwind Analytics/);
  assert.equal($(".lx-chip").textContent,"Founders");
  assert.equal(panel("#filters [data-filter=icp]").textContent,"ICP matches 1");
  assert.equal(http.filter(name => name === "search_contacts").length, 1);
  assert.ok(http.every(name => ["search_companies","search_contacts"].includes(name)));
  const before = http.length;
  panel("#pause").click();
  await until(() => !w.__zic.canLookUp() && !$(".lx-chip") && !panel("#recent").children.length);
  assert.equal(w.document.querySelectorAll("article[data-lx-hidden]").length, 0);
  assert.equal(db.settings.icps.length, 1);
  panel("#pause").click();
  await until(() => w.__zic.canLookUp() && app.observed.has(header));
  await enter(header);
  await until(() => $(".lx-chip") && panel("#recent [data-handle=mayaokafor] .live"));
  assert.equal(http.length, before, "resuming can reuse the same cached author");
  panel("#reset-filter").click();
  await until(() => $(".lx-filter-select")?.value === "all");
  assert.equal($(".lx-chip").textContent, "Founders");
  assert.equal(db.settings.budget.used, 0);
});
