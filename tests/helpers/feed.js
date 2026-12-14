import assert from "node:assert/strict";
import { normalizeSettings } from "../../src/settings.js";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
export async function feed(t, stored = {}, options = {}) {
  const dom = new JSDOM(read("demo/index.html"), { url: options.url || "http://127.0.0.1/demo/", runScripts: "dangerously", pretendToBeVisual: true });
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  t.after(() => w.close());
  const observed = new Set(), calls = [], listeners = [];
  let intersect;
  w.IntersectionObserver = class {
    constructor(fn) { intersect = fn; }
    observe(el) { observed.add(el); }
    unobserve(el) { observed.delete(el); }
  };
  let settings = normalizeSettings({ skin: true, mode: "sample", ...options.settings });
  let receive;
  const changed = updates => {
    if (updates.settings?.newValue) settings = normalizeSettings(updates.settings.newValue);
    listeners.forEach(fn => fn(updates, "local"));
  };
  w.chrome = {
    runtime: { id: "demo", onMessage: { addListener(fn) { receive = fn; } }, sendMessage(msg, cb) {
      calls.push(msg);
      if (options.intercept?.(msg, cb)) return;
      if (msg.type === "settings:set") {
        const oldValue = settings;
        settings = normalizeSettings({ ...settings, ...msg.patch });
        changed({ settings: { oldValue, newValue: settings } });
        return cb(settings);
      }
      if (msg.type === "settings:get") return cb(settings);
      if (msg.type === "auth:status") return cb({ signedIn: options.signedIn || false });
      if (msg.type === "research:warm") return cb({ ok: true, access: { companies: true, titles: true } });
      if (msg.type === "size") return cb({
        status: "sized", mode: options.url ? settings.mode : "sample", company: { id: 1, name: "Northwind", employees: 38, industry: "Analytics", provenance: {source:"sample"} },
        badge: { tier: "startup", tierLabel: "Startup", employeesLabel: "38", relevance: "match", kind: "Operator" },
        candidate: { source: "bio" },
      });
      if (msg.type === "person") return cb({person: {title: "Co-founder & CEO"}, personStatus: "found"});
      cb({});
    }},
    storage: { onChanged: { addListener: fn => listeners.push(fn) }, local: {
      getKeys: async () => Object.keys(stored), get: async () => ({ ...stored }),
      async set(items) {
        Object.assign(stored, items);
        changed(Object.fromEntries(Object.entries(items).map(([key,newValue]) => [key, {newValue}])));
      },
      async remove(key) { delete stored[key]; changed({[key]: {}}); },
    }},
  };
  options.beforeLoad?.(w);
  for (const path of JSON.parse(read("manifest.json")).content_scripts[1].js) w.eval(read(path));
  const wait = (ms=30) => new Promise(resolve => setTimeout(resolve, ms));
  if (options.url && !options.incomplete) {
    const profiles = JSON.parse(w.document.getElementById("zic-demo-profiles").textContent);
    w.dispatchEvent(new w.MessageEvent("message", { source: w, data: { source: "zic-page", kind: "users", users: profiles.map(p => ({ ...p, complete: true })) } }));
  }
  await wait(75);
  const $ = selector => w.document.querySelector(selector);
  return { $, w, get settings() { return settings; },
    message: msg => new Promise(resolve => receive(msg, {}, resolve)), observed, calls, stored, changed, wait, enter: async target => {
    assert.ok(observed.has(target));
    intersect([{target, isIntersecting:true}]);
    await wait(75);
  }};
}
