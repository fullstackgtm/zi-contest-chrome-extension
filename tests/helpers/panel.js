import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createPanelFixture } from "../../demo/panel-fixture.js";

export async function panel(t, connected = true) {
  const dom = new JSDOM(readFileSync("sidepanel/panel.html", "utf8"));
  const fixture = createPanelFixture(connected);
  globalThis.chrome = fixture.chrome;
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.chrome;
    delete globalThis.document;
  });
  await import("../../sidepanel/panel.js?test=" + Math.random());
  const $ = selector => dom.window.document.querySelector(selector);
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const click = async selector => { $(selector).click(); await wait(); };
  return { ...fixture, w: dom.window, $, click, wait };
}
