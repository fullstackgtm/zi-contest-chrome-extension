// Capture the real extension DOM and CSS with only fictional, in-memory data.
// The CLI scans static HTML files. It never navigates to X or a running service.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feed } from "../tests/helpers/feed.js";
import { panel } from "../tests/helpers/panel.js";
import { offline } from "../tests/helpers/offline.js";

const read = name => readFileSync(name, "utf8");
const temp = mkdtempSync(join(tmpdir(), "linkedx-design-"));
const cleanup = [];
let states = 0;
const life = { after: fn => cleanup.push(fn) };
function save(name, doc, css = "") {
  const root = doc.documentElement.cloneNode(true);
  root.querySelectorAll("script, link").forEach(node => node.remove());
  root.querySelector("head").insertAdjacentHTML("beforeend", "<style>" + css + "</style>");
  writeFileSync(join(temp, name + ".html"), "<!doctype html>" + root.outerHTML);
  states++;
}
try {
  const { $, w, enter, wait } = await feed(life);
  const css = JSON.parse(read("manifest.json")).content_scripts[1].css.map(read).join("\n");
  const capture = name => save(name, w.document, css);
  await enter($('article [data-testid="User-Name"]'));
  capture("welcome");
  const actions = [
    [".zic-nav [data-icp]", "setup"], ["dialog [data-template=founder]", "editor"],
    ["dialog .lx-revenue summary", "revenue"],
    ["dialog [data-preview-toggle]", "match-preview"], ["dialog [data-preview-toggle]"],
    ["dialog [type=submit]", "profiles"], ["dialog [data-filter=icp]", "matches"],
    ["article .zic-hl-title [data-person]", "person"], ["dialog [data-company]", "company"],
    ["dialog [data-close]"], [".zic-nav [data-view=people]", "directory"],
    ["dialog [data-view=saved]", "empty"], ["dialog [data-close]"],
    [".zic-nav [data-view=hiring]", "hiring"], ["dialog [data-close]"],
    [".zic-left [data-view=stage]", "stage"], ["dialog [data-close]"],
    [".zic-nav [data-view=me]", "me"], ["dialog [data-view=account]", "account"],
    ["dialog [data-close]"], [".lx-filter-main [data-filter=saved]", "no-posts"],
    [".zic-nav [data-off]", "compact"],
  ];
  for (const [selector, name] of actions) {
    $(selector).click();
    await wait();
    if (name) capture(name);
  }
  const sidebar = await panel(life);
  const panelCss = read("sidepanel/panel.css");
  save("panel", sidebar.w.document, panelCss);
  await sidebar.click("#recent [data-handle=mayaokafor]");
  save("detail", sidebar.w.document, panelCss);
  await sidebar.click("#signout");
  save("signed-out", sidebar.w.document, panelCss);
  await sidebar.click("#settings summary");
  await sidebar.click(".adv summary");
  save("advanced", sidebar.w.document, panelCss);
  const sample = await offline(life);
  save("standalone", sample.w.document);
  for (const [selector, name] of [
    ["article [data-company]", "reports"], ["dialog [data-report=overview]", "approval"],
    ["dialog [data-cancel-report]"], ["dialog [data-report=news]", "unknown-price"],
    ["dialog [data-run=news]", "news"], ["dialog [data-report=leaders]", "leadership"],
    ["dialog [data-close]"], [".zic-nav [data-view=hiring]", "sample-hiring"],
  ]) {
    sample.$(selector).click();
    await sample.wait();
    if (name) save(name, sample.w.document);
  }
  console.log("Checking " + states + " rendered LinkedX states.");
  execFileSync("npx", ["--yes", "impeccable@4.13.11", "detect", "--no-config", temp], { stdio: "inherit" });
} catch (e) {
  if (!e.status) throw e;
  process.exitCode = e.status;
} finally {
  for (const finish of cleanup) finish();
  rmSync(temp, { recursive: true, force: true });
}
