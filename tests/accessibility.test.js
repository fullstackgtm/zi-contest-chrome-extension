import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import axe from "axe-core";
import { feed } from "./helpers/feed.js";
import { panel } from "./helpers/panel.js";
import { offline } from "./helpers/offline.js";

const read = file => readFileSync(file, "utf8");
const feedCss = ["src/content.css", "src/skin.css", "src/drawer.css"].map(read).join("\n");
const panelCss = read("sidepanel/panel.css");

// jsdom does not lay out the screen. Use axe for DOM and semantic checks, and
// verify the actual palette separately instead of claiming rendered coverage.
function audit(window, css) {
  window.HTMLCanvasElement.prototype.getContext = () => null;
  const style = window.document.createElement("style");
  style.textContent = css;
  window.document.head.append(style);
  window.eval(axe.source);
  return async name => {
    const { violations } = await window.axe.run(window.document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    const findings = Array.from(violations, item => [item.id, Array.from(item.nodes, n => n.target.join(" "))]);
    assert.deepEqual(findings, [], name);
  };
}

test("feed, setup, editor, results, profiles and directory expose accessible controls", async t => {
  const { w, $, enter, wait } = await feed(t);
  await enter($('article [data-testid="User-Name"]'));
  const check = audit(w, feedCss);
  await check("timeline");
  for (const [selector, name] of [
    [".zic-nav [data-icp]", "choose profile"],
    ["dialog [data-template=founder]", "ICP editor"],
    ["dialog [data-preview-toggle]", "match preview"],
    ["dialog [type=submit]", "saved ICP"],
    ["dialog [data-person]", "person"],
    ["dialog [data-company]", "company"],
    ["dialog [data-close]"],
    [".zic-nav [data-view=people]", "directory"],
    ["dialog [data-close]"],
    [".lx-filter-main [data-filter=saved]", "empty filter"],
  ]) {
    $(selector).click();
    await wait();
    if (name) await check(name);
  }
});

test("side panel keeps labeled account controls, stage fields, details and settings", async t => {
  const { w, click } = await panel(t);
  const copy = new JSDOM(w.document.documentElement.outerHTML, { runScripts: "outside-only" });
  t.after(() => copy.window.close());
  const check = audit(copy.window, panelCss);
  for (const [selector, name] of [[null, "connected"], ["#recent [data-handle]", "author"], ["#signout", "signed out"]]) {
    if (selector) await click(selector);
    copy.window.document.body.innerHTML = w.document.body.innerHTML;
    for (const details of copy.window.document.querySelectorAll("details")) details.open = true;
    await check(name);
  }
});

test("company research exposes the credit notice, cancellation and results to the keyboard", async t => {
  const { w, $, wait } = await offline(t);
  const check = audit(w, "");
  $("article [data-company]").click();
  await wait();
  await check("sample reports");
  $("dialog [data-report=overview]").click();
  const run = $("dialog [data-run]");
  assert.equal(w.document.activeElement, $("dialog #lx-cost"));
  assert.match(w.document.getElementById(run.getAttribute("aria-describedby")).textContent, /simulation/);
  await check("review cost");
  $("dialog").dispatchEvent(new w.Event("cancel", { cancelable: true }));
  assert.equal($("dialog").open, true);
  assert.equal($("dialog [data-run]"), null);
  assert.equal(w.document.activeElement, $("dialog [data-report=overview]"));
  $("dialog [data-report=leaders]").click();
  await wait();
  assert.equal(w.document.activeElement, $("dialog [data-result=leaders]"));
  await check("completed report");
});

function luminance(color) {
  const full = color.length === 3 ? color.split("").map(c => c+c).join("") : color;
  return full.match(/../g).map(x => parseInt(x,16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
}
function ratio(a, b) {
  const l = luminance(a), r = luminance(b);
  return (Math.max(l, r) + 0.05) / (Math.min(l, r) + 0.05);
}
test("both feed and panel palettes have readable text, button labels and control boundaries", () => {
  for (const css of [feedCss, panelCss]) {
    const themes = css.replaceAll("--lx-", "--").split("--paper:").slice(1);
    assert.equal(themes.length, 2);
    for (const theme of themes) {
      const tokens = Object.fromEntries([...("--paper:" + theme.split("}")[0]).matchAll(/--(\w+):\s*#(\w+);/g)].map(m => [m[1], m[2]]));
      for (const key of ["ink", "muted", "blue", "good", "error"]) {
        for (const surface of ["paper","hover","soft","bg"].filter(k => tokens[k])) {
          assert.ok(ratio(tokens[key], tokens[surface]) >= 4.5, key + " on " + surface);
        }
      }
      assert.ok(ratio("ffffff", tokens.action) >= 4.5);
      for (const key of ["action", "field"]) assert.ok(ratio(tokens[key], tokens.paper) >= 3, key + " outline");
    }
  }
});
