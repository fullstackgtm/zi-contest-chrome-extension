import test from "node:test";
import assert from "node:assert/strict";
import { feed } from "./helpers/feed.js";

test("visible headers trigger title lookup and open searchable network, company and saved people", async t => {
  const { $, enter, stored, calls, wait } = await feed(t);
  assert.equal(calls.some(c => c.type === "size"), false);
  await enter($('article [data-testid="User-Name"]'));
  assert.equal($(".zic-hl-title").textContent, "Co-founder & CEO at Northwind");
  $("article .zic-headline").click();
  assert.match($("dialog").textContent, /Maya Okafor/);
  $("dialog [data-save]").click();
  await wait();
  assert.equal(stored["saved-person:mayaokafor"].name, "Maya Okafor");
  $("dialog [data-company]").click();
  assert.match($("dialog").textContent, /People in your feed/);
  $("dialog [data-close]").click();
  $('.zic-nav [data-view="people"]').click();
  const input = $("dialog input");
  input.value = "no-such-role";
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", {bubbles:true}));
  assert.match($(".zic-results").textContent, /No matches/);
  $("dialog [data-view=saved]").click();
  assert.match($(".zic-results").textContent, /Maya/);
  assert.equal(calls.filter(c => c.type === "person").length, 1);
});

test("recycled headers and standalone profile pages bind the right person", async t => {
  const { $, w, wait, enter, changed } = await feed(t);
  const header = $('article [data-testid="User-Name"]');
  await enter(header);
  header.querySelector("a").href = "/priyabuilds";
  await wait(70);
  assert.equal(header.dataset.zic, "priyabuilds");
  assert.equal(header.querySelectorAll(".zic-headline").length, 1);
  const column = $('[data-testid="primaryColumn"]');
  column.insertAdjacentHTML("afterbegin", '<div data-testid="UserName"><span>Lena</span><span>@lena_demand</span></div><div data-testid="UserDescription">Director</div>');
  await wait(70);
  await enter($('[data-testid="UserName"]'));
  assert.match($('[data-testid="UserName"] .zic-headline').textContent, /Northwind/);
  changed({settings: {newValue: {skin:false,mode:"sample"}}});
  assert.equal(w.document.documentElement.hasAttribute("data-zic-skin"), false);
});

test("a single filter is reversible and the native composer receives one click", async t => {
  const { $, w, enter, wait } = await feed(t);
  await enter($('article [data-testid="User-Name"]'));
  for (const [value, hidden] of [["titles", false], ["saved", true], ["all", false]]) {
    const select = $(".lx-filter-select");
    select.value = value;
    select.dispatchEvent(new w.Event("change", { bubbles: true }));
    await wait();
    assert.equal($("article").hasAttribute("data-lx-hidden"), hidden);
    assert.equal($(".lx-filter-select").value, value);
    assert.equal($("article").hasAttribute("data-zic-dim"), false);
  }
  const native = w.document.createElement("button");
  native.dataset.testid = "SideNav_NewTweet_Button";
  let clicks = 0;
  native.onclick = () => clicks++;
  $("header").append(native);
  $(".zic-start").click();
  assert.equal(clicks, 1);
  $('.zic-nav [data-view="hiring"]').click();
  assert.match($(".zic-jobs").textContent, /Search hiring posts on X/);
  assert.match($('dialog .zic-result').href, /Northwind.*hiring/);
});

test("saved profiles survive a reload without showing sample roles in live mode", async t => {
  const first = await feed(t);
  await first.enter(first.$('article [data-testid="User-Name"]'));
  first.$("article .zic-headline").click();
  first.$("dialog [data-save]").click();
  await first.wait();
  const { $, changed, wait } = await feed(t, first.stored, { url: "https://example.invalid/home", signedIn: true, settings: { mode: "live" } });
  $(".zic-left [data-view=saved]").click();
  assert.match(first.$("article .zic-headline").textContent, /Northwind/);
  assert.match($(".zic-results").textContent, /Maya Okafor/);
  assert.doesNotMatch($(".zic-results").textContent, /Northwind/);
  $("dialog [data-person]").click();
  $("dialog [data-save]").click();
  await wait();
  assert.equal(Object.keys(first.stored).length, 0);
});

test("ICP-only mode filters the feed and restores posts when disabled", async t => {
  const { $, enter, changed, wait, w } = await feed(t);
  await enter($('article [data-testid="User-Name"]'));
  const settings = {skin:true,mode:"sample",feedFilter:"icp",icps:[{id:"test",name:"Sales",enabled:true,titles:"VP Sales"}]};
  changed({settings:{newValue:settings}});
  await wait(200);
  assert.ok($("article").hasAttribute("data-lx-hidden"));
  assert.ok(!w.document.querySelectorAll("article")[1].hasAttribute("data-lx-hidden"));
  changed({settings:{newValue:{...settings,icps:[{id:"founders",name:"Founders",enabled:true,titles:"CEO"}]}}});
  await wait(200);
  assert.equal($("article .lx-chip").textContent,"Founders");
  assert.ok(!$("article").hasAttribute("data-lx-hidden"));
  $(".zic-nav [data-icp]").click();
  assert.match($("dialog .lx-groups").textContent,/Maya Okafor/);
  $("dialog [data-edit=founders]").click();
  $("dialog input[name=min]").value="100";
  $("dialog input[name=max]").value="10";
  $("dialog button[type=submit]").click();
  assert.match($("dialog [role=alert]").textContent,/minimum/);
});
