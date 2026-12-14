import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { buildDemo } from "../../scripts/build-demo.js";

export async function offline(t) {
  const html = await buildDemo();
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|config\.local\.json|launchWebAuthFlow|Mcp-Session-Id|UserByScreenName/);
  const errors = [];
  const dom = new JSDOM(html, {
    url: "file:///Downloads/LinkedX%20sample%20(1).html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole().on("jsdomError", error => errors.push(error.message)),
    beforeParse(window) {
      window.structuredClone = structuredClone;
      window.fetch = () => { throw new Error("The offline build may never fetch"); };
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
      window.IntersectionObserver = class {
        // The sample's totals must be independent of scrolling and window size.
        observe() {}
        unobserve() {}
      };
    },
  });
  const w = dom.window;
  t.after(() => w.close());
  const $ = selector => w.document.querySelector(selector);
  const wait = () => new Promise(resolve => setTimeout(resolve, 100));
  await wait();
  assert.deepEqual(errors, []);
  return { $, w, wait, errors };
}
