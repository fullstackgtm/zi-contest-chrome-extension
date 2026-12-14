import test from "node:test";
import assert from "node:assert/strict";
import { feed } from "./helpers/feed.js";

const first = 'article [data-testid="User-Name"]';
const founder = { id: "founder", name: "Founders", enabled: true, titles: "Founder" };
const enterprise = { id: "enterprise", name: "Enterprise", enabled: true, min: "2000" };
const live = { url: "https://example.invalid/home", signedIn: true, settings: { mode: "live" } };
const input = (el, value) => {
  el.value = value;
  el.dispatchEvent(new el.ownerDocument.defaultView.Event("input", { bubbles: true }));
};
const navigate = async (app, path) => {
  app.w.history.pushState({}, "", path);
  app.w.dispatchEvent(new app.w.Event("popstate"));
  await app.wait(75);
};

test("new readers can dismiss setup and always reach My ICP from the nav or side panel", async t => {
  const app = await feed(t);
  const { $, message, wait } = app;
  assert.equal(app.settings.me.tier, "");
  assert.equal($(".lx-filter-select").value, "all");
  $(".lx-prompt [data-dismiss]").click();
  await wait();
  assert.ok(app.settings.setupDismissed);
  assert.equal($(".lx-prompt"), null);
  $(".zic-nav [data-icp]").click();
  assert.match($("dialog").textContent, /ideal customer profile/i);
  $("dialog [data-close]").click();
  assert.equal((await message({ type: "icp:open" })).ok, true);
  assert.equal($("dialog").dataset.view, "icp");
});

test("the Founders preset previews and saves without enabling a hidden feed filter", async t => {
  const app = await feed(t);
  const { $, wait, enter, w } = app;
  await enter($(first));
  $(".lx-prompt [data-view=icp]").click();
  $("[data-template=founder]").click();
  assert.equal($("input[name=titles]").value, "Founder");
  assert.match($("[data-preview]").textContent, /1 match among 1 author /);
  input($("input[name=min]"), "100");
  assert.match($("[data-preview]").textContent, /0 matches/);
  input($("input[name=min]"), "10");
  $("dialog button[type=submit]").click();
  await wait();
  assert.equal(app.settings.icps[0].titles, "Founder");
  assert.equal(app.settings.feedFilter, "all");
  assert.equal($(".lx-line > span").textContent, "1 match");
  assert.match($(".lx-groups").textContent, /Maya/);
  await enter(w.document.querySelectorAll(first)[1]);
  assert.equal($(".lx-line > span").textContent, "2 matches");
  assert.equal(w.document.querySelectorAll(".lx-groups [data-person]").length, 2);
  assert.match($(".lx-icp-summary").textContent, /2 matching authors/);
  $("dialog [data-filter=icp]").click();
  await wait();
  assert.equal($(".lx-filter-select").value, "icp");
  $(".zic-nav [data-icp]").click();
  $("dialog [data-enable]").click();
  await wait();
  assert.equal(app.settings.feedFilter, "all");
  assert.equal($("article .lx-chip"), null);
  assert.match($(".lx-message").textContent, /Showing all posts/);
});

test("editing, cancelling and deleting a profile preserve user intent and draft state", async t => {
  const app = await feed(t, {}, { settings: { icps: [founder], feedFilter: "icp" } });
  const { $, enter, wait } = app;
  $(".zic-nav [data-icp]").click();
  $("[data-edit=founder]").click();
  input($("[name=titles]"), "VP");
  await enter($(first));
  assert.equal($("[name=titles]").value, "VP");
  $("dialog [data-close]").click();
  assert.equal($(".lx-guard").hidden, false);
  $("[data-continue]").click();
  assert.equal($("[name=titles]").value, "VP");
  $("dialog header [data-back]").click();
  $("[data-discard]").click();
  assert.equal(app.settings.icps[0].titles, "Founder");
  $("[data-edit=founder]").click();
  $("[data-remove]").click();
  assert.equal($(".lx-remove-confirm").hidden, false);
  $("[data-delete]").click();
  await wait();
  assert.equal(app.settings.icps.length, 0);
  assert.equal(app.settings.feedFilter, "all");
  assert.equal($("article").hasAttribute("data-lx-hidden"), false);
});

test("returning from a company preserves the directory tab, query, focus, and scroll", async t => {
  const { $, w, enter } = await feed(t);
  await enter($(first));
  const nav = $(".zic-nav [data-view=people]");
  nav.focus();
  nav.click();
  input($("[data-query]"), "Maya");
  $(".lx-body").scrollTop = 113;
  const result = $("dialog [data-person]");
  result.focus();
  result.click();
  assert.match($(".lx-post").textContent, /founder-led sales/);
  $("dialog [data-company]").click();
  assert.match($("dialog").textContent, /Company profile/);
  $("dialog header [data-back]").click();
  assert.match($("dialog").textContent, /Professional profile/);
  $("dialog header [data-back]").click();
  assert.equal($("[data-query]").value, "Maya");
  assert.equal($(".lx-body").scrollTop, 113);
  assert.equal(w.document.activeElement.dataset.person, "mayaokafor");
  $("dialog [data-view=companies]").click();
  assert.equal($("[data-query]").value, "");
  $("dialog [data-view=people]").click();
  assert.equal($("[data-query]").value, "Maya");
  $("dialog").dispatchEvent(new w.Event("cancel"));
  assert.equal($("dialog").open, false);
  assert.equal(w.document.activeElement, nav);
});

test("one click on the company always opens that company and never the native post", async t => {
  const { $, enter } = await feed(t);
  await enter($(first));
  let clicks = 0;
  $("article").onclick = () => clicks++;
  $("article .zic-headline [data-company]").click();
  assert.equal($("dialog").dataset.view, "company");
  assert.match($("dialog .lx-name").textContent, /Northwind/);
  assert.equal(clicks, 0);
  assert.equal($("dialog header [data-back]").hidden, true);
  $("dialog [data-close]").click();
  $("article .zic-hl-title [data-person]").click();
  assert.equal($("dialog").dataset.view, "person");
  assert.equal(clicks, 0);
});

test("a zero-result filter explains what happened, and never hides profiles or thread posts", async t => {
  const app = await feed(t, {}, { settings: { icps: [enterprise], feedFilter: "icp" } });
  const { $, enter } = app;
  await enter($(first));
  assert.ok($("article").hasAttribute("data-lx-hidden"));
  assert.match($(".lx-filter-summary").textContent, /No matching posts yet/);
  assert.equal($(".zic-right [data-company]"), null);
  for (const path of ["/someone", "/someone/status/123", "/messages", "/i/chat", "/search/status/123"]) {
    await navigate(app, path);
    assert.equal($("article").hasAttribute("data-lx-hidden"), false, path);
    assert.equal($(".zic-compose"), null, path);
  }
  for (const path of ["/home", "/i/lists/123", "/explore", "/search?q=contracts"]) {
    await navigate(app, path);
    assert.ok($("article").hasAttribute("data-lx-hidden"), path);
  }
  assert.equal($(".zic-search input").value, "contracts");
  $(".lx-filter-summary [data-filter=all]").click();
  await app.wait();
  assert.equal($("article").hasAttribute("data-lx-hidden"), false);
  assert.equal($(".lx-filter-summary"), null);
});

test("ICP filtering cannot hide the conversation group or a cell with a composer", async t => {
  const app = await feed(t, {}, { settings: { icps: [enterprise], feedFilter: "icp" } });
  const { $, w, enter } = app;
  const cell = w.document.createElement("div");
  cell.dataset.testid = "cellInnerDiv";
  const post = $("article");
  post.replaceWith(cell);
  cell.append(post);
  cell.insertAdjacentHTML("beforeend", '<div data-testid="tweetTextarea_0"></div>');
  await enter($(first));
  assert.equal(cell.hasAttribute("data-lx-hidden"), false);
  assert.equal(post.hasAttribute("data-lx-hidden"), false);
  assert.equal($(".zic-start"), null);
  cell.lastElementChild.remove();
  cell.append(w.document.querySelectorAll("article")[1]);
  await navigate(app, "/home");
  assert.equal(post.hasAttribute("data-lx-hidden"), false);
});

test("stage setup is optional, filter changes are explicit, and relevance updates without lookups", async t => {
  const app = await feed(t);
  const { $, wait, enter, calls } = app;
  await enter($(first));
  $(".lx-filter-main [data-filter=stage]").click();
  assert.equal($("dialog").dataset.view, "stage");
  assert.equal($("dialog [name=tier]:checked").value, "");
  $("dialog [name=tier][value=startup]").click();
  $("dialog [type=submit]").click();
  await wait();
  assert.equal(app.settings.me.tier, "startup");
  assert.equal(app.settings.feedFilter, "stage");
  assert.match($(".zic-hl-meta").textContent, /My stage/);
  assert.equal(calls.filter(c => c.type === "size").length, 1);
  assert.equal(calls.filter(c => c.type === "person").length, 1);
  $(".zic-nav [data-off]").click();
  await wait();
  assert.equal($(".zic-compose"), null);
  assert.equal($("article").hasAttribute("data-lx-hidden"), false);
  $(".zic-return").click();
  await wait();
  assert.ok($(".zic-compose"));
});

test("the demo stays fictional, and a signed-out X tab never requests sample profiles", async t => {
  const demo = await feed(t, {}, { settings: { mode: "live" }, signedIn: true });
  assert.equal(demo.w.__zic.settings.mode, "sample");
  assert.equal(demo.calls.some(c => c.type === "research:warm"), false);
  const { $, observed, calls } = await feed(t, {}, { ...live, signedIn: false });
  assert.equal(observed.size, 0);
  assert.equal(calls.some(c => c.type === "size"), false);
  assert.ok($(".lx-prompt [data-signin]"));
  assert.equal($(".lx-filter-select"), null);
});
test("a long run without matches pauses once, resumes and clears every recycled row", async t => {
  const app = await feed(t, {}, { settings: { icps: [enterprise], feedFilter: "icp" } });
  const { $, enter, wait, w } = app;
  await enter($(first));
  const feedEl = $("#feed");
  const initial = $("article");
  for (let i = 0; i < 34; i++) {
    const copy = initial.cloneNode(true);
    copy.querySelector("a[href*='/status/']").href = "/mayaokafor/status/" + (i + 100);
    copy.querySelectorAll(".zic-badge,.zic-headline").forEach(n => n.remove());
    feedEl.append(copy);
  }
  await wait(165);
  const count = selector => w.document.querySelectorAll(selector).length;
  assert.equal(count("article[data-lx-stop]"), 1);
  assert.match($(".lx-filter-summary").textContent, /24 posts/);
  $("[data-resume]").click();
  await wait(80);
  assert.equal(count("article[data-lx-stop]"), 0);
  assert.equal(count("article[data-lx-hidden]"), 35);
  const next = feedEl.lastElementChild;
  next.querySelector("a").href = "/newperson";
  next.querySelector("a[href*='/status/']").href = "/newperson/status/2026";
  await wait(90);
  assert.equal(next.hasAttribute("data-lx-hidden"), false);
  assert.ok(next.hasAttribute("data-lx-wait"));
  $(".lx-filter-summary [data-filter=all]").click();
  await wait();
  assert.equal(count("[data-lx-hidden],[data-lx-stop],[data-lx-wait]"), 0);
});

test("possible employers have no full match, no title lookup, no research or company count", async t => {
  const app = await feed(t, {}, {
    ...live, settings: { ...live.settings, icps: [founder] },
    intercept(msg, cb) {
      if (msg.type !== "size") return false;
      cb({ status: "sized", mode: "live", company: { id: "1", name: "Acme", employees: 100, matchAmbiguous: true },
        person: { title: "Founder" } });
      return true;
    },
  });
  const { $, enter, calls } = app;
  await enter($(first));
  assert.match($(".zic-headline").textContent, /Possible employer/);
  assert.equal($(".lx-chip"), null);
  assert.equal($(".zic-right [data-company]"), null);
  assert.equal(calls.some(c => c.type === "person"), false);
  $(".zic-headline [data-person]").click();
  assert.match($("dialog").textContent, /uncertain/i);
  assert.doesNotMatch($("dialog").textContent, /100%/);
  $("dialog [data-company]").click();
  assert.equal($(".lx-research"), null);
  assert.equal(calls.some(c => c.type === "company:options"), false);
});

test("unknown identities keep the original X handle without redundant fake headlines", async t => {
  const app = await feed(t, {}, { intercept(msg, cb) {
    if (msg.type !== "size") return false;
    cb({ status: "anonymous", mode: "sample" });
    return true;
  } });
  const { $, enter } = app;
  await enter($(first));
  assert.equal($(".zic-headline").textContent, "");
  assert.equal($("article .hd").textContent, "@mayaokafor");
  assert.equal($("article time").textContent, "1h");
  assert.equal($(".zic-right [data-company]"), null);
  $(".zic-nav [data-view=people]").click();
  assert.match($(".zic-results").textContent, /No employer confirmed/);
});

test("only available company actions appear and cached reports refresh the open drawer and chips", async t => {
  const app = await feed(t, {}, {
    ...live, settings: { ...live.settings, icps: [enterprise] },
    intercept(msg, cb) {
      if (msg.type !== "company:options") return false;
      cb({ options: { overview: { credits: 1 }, leaders: { credits: 0, pageSize: 25 }, growth: { credits: null } },
        cached: { leaders: { at: Date.now(), rows: [{ name: "Lee Example", title: "VP, Product" }] } } });
      return true;
    },
  });
  const { $, enter, calls, wait, changed } = app;
  await enter($(first));
  $("article [data-company]").click();
  await wait();
  assert.match($(".lx-research").textContent, /Up to 1 credit/);
  assert.match($(".lx-research").textContent, /Lee Example/);
  assert.match($(".lx-research").textContent, /Cost unknown/);
  assert.doesNotMatch($(".lx-research").textContent, /Buying intent|Company news/);
  assert.equal($(".lx-chip"), null);
  $("dialog [data-report=overview]").click(); // Synthetic clicks cannot incur a charge.
  assert.equal(calls.some(c => c.type === "company:report"), false);
  changed({ "report:1:overview": { newValue: { company: { id: 1, name: "Northwind", employees: 2500 }, at: Date.now() } } });
  await wait(100);
  assert.match($(".lx-facts").textContent, /2,500/);
  assert.equal($(".lx-chip").textContent, "Enterprise");
  assert.match($(".lx-icp-summary").textContent, /1 matching author/);
  assert.equal($("dialog [data-report=overview]"), null);
  changed({ settings: { oldValue: app.settings, newValue: { ...app.settings, mode: "sample" } } });
  await wait(100);
  assert.equal($("dialog").open, false);
  assert.equal($("article .zic-headline").textContent, "");
  assert.equal($(".lx-chip"), null);
});

test("unknown role lookups and failures are recoverable without removing the post", async t => {
  let attempts = 0;
  const app = await feed(t, {}, {
    settings: { icps: [founder], feedFilter: "icp" },
    intercept(msg, cb) {
      if (msg.type !== "person" || attempts++) return false;
      cb({ personStatus: "error", personError: "Retry" });
      return true;
    },
  });
  await app.enter(app.$(first));
  assert.equal(app.$("article").hasAttribute("data-lx-hidden"), false);
  assert.match(app.$(".lx-filter-summary").textContent, /1 lookup to retry/);
  app.$(".zic-headline [data-retry]").click();
  await app.wait(90);
  assert.equal(app.$(".lx-chip").textContent, "Founders");
  assert.equal(app.calls.filter(msg => msg.type === "size").length, 1);
  assert.equal(attempts, 2);
});
test("new profiles keep templates available and return straight to the complete match list", async t => {
  const app = await feed(t, {}, { settings: { icps: [founder] } });
  const { $, wait, enter } = app;
  await enter($(first));
  $(".zic-nav [data-icp]").click();
  $("dialog [data-view=templates]").click();
  assert.ok($("dialog [data-template=sales]"));
  $("dialog [data-template=founder]").click();
  assert.equal($("input[name=name]").value, "Founders 2");
  input($("input[name=max]"), "40");
  $("dialog button[type=submit]").click();
  await wait();
  assert.equal($("dialog").dataset.view, "icp");
  assert.equal(app.settings.icps.length, 2);
  assert.equal(app.settings.icps[1].enabled, true);
  assert.equal($("header [data-back]").hidden, true);
  assert.match($("dialog h3").textContent, /^1 matching author$/);
  assert.match($("article .lx-chip").textContent, /Founders \+1/);
});

test("selecting ICP matches with all profiles disabled can activate a saved profile and the filter in one step", async t => {
  const app = await feed(t, {}, { settings: { icps: [{ ...founder, enabled: false }] } });
  const { $, wait } = app;
  $(".zic-compose [data-filter=icp]").click();
  assert.match($("dialog").textContent, /Enable a profile to show/);
  $("dialog [data-enable]").click();
  await wait();
  assert.equal(app.settings.feedFilter, "icp");
  assert.equal(app.settings.icps[0].enabled, true);
  assert.equal($("dialog").open, false);
  assert.equal($(".lx-filter-select").value, "icp");
});
test("a changed X profile replaces a confirmed employer and ignores duplicate events", async t => {
  const app = await feed(t, {}, { ...live, intercept(msg, cb) {
    if (msg.type !== "size" || msg.profile.bio !== "Moved on") return false;
    cb({ status: "anonymous", mode: "live" });
    return true;
  } });
  const { $, enter, calls, w, wait } = app;
  await enter($(first));
  const p = calls.find(x => x.type === "size").profile;
  assert.ok($("article .zic-hl-title [data-company]"));
  const send = item => w.dispatchEvent(new w.MessageEvent("message", { source: w, data: {
    source: "zic-page", kind: "users", users: [item],
  } }));
  send(p);
  send({ ...p, bio: "Moved on", website: "", affiliation: undefined });
  send({ ...p, bio: "Moved on", website: "", affiliation: undefined });
  await wait(100);
  assert.equal(calls.filter(x => x.type === "size").length, 2);
  assert.equal($("article .zic-hl-title [data-company]"), null);
  assert.doesNotMatch($(".zic-right").textContent, /Northwind/);
});

test("losing the extension restores the native feed and unblocks conversations", async t => {
  const app = await feed(t, {}, { settings: { icps: [enterprise], feedFilter: "icp" } });
  const { $, enter, w, wait } = app;
  await enter($(first));
  assert.ok($("article[data-lx-hidden]"));
  $(".zic-nav [data-icp]").click();
  w.chrome.runtime.id = null;
  w.dispatchEvent(new w.Event("focus"));
  w.dispatchEvent(new w.Event("popstate"));
  await wait(100);
  assert.equal($("dialog[open], .zic-nav, .zic-badge, .zic-headline, [data-lx-hidden], [data-zic-skin]"), null);
  assert.match($(".zic-reload").textContent, /Refresh/);
  assert.ok($(first + ' a[href]'));
});
test("setting up one filter leaves unrelated stage and past-employer settings intact", async t => {
  const app = await feed(t);
  const { $, w, wait } = app;
  const more = $(".lx-more select");
  more.value = "past";
  more.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.equal($("#zic-heading").textContent, "Past employers");
  assert.equal($("dialog [name=tier]"), null);
  assert.equal(w.document.activeElement, $("dialog textarea"));
  $("dialog [type=submit]").click();
  assert.match($("dialog [role=alert]").textContent, /past employer/);
  await wait();
  input($("dialog textarea"), "Northwind, acme.com");
  $("dialog [type=submit]").click();
  await wait();
  assert.equal(app.settings.feedFilter, "past");
  assert.equal(app.settings.me.tier, "");
  $(".lx-filter-main [data-filter=stage]").click();
  assert.equal($("dialog textarea"), null);
  $("dialog [name=tier][value=midmarket]").click();
  $("dialog [type=submit]").click();
  await wait();
  assert.equal(app.settings.feedFilter, "stage");
  assert.equal(app.settings.me.tier, "midmarket");
  assert.equal(app.settings.me.pastEmployers.join(","), "Northwind,acme.com");
});
test("when free access disappears the filter stands down and the account can recover", async t => {
  let available = false;
  const app = await feed(t, {}, { ...live, settings: { ...live.settings, icps: [founder], feedFilter: "icp" },
    intercept(msg, cb) {
      if (msg.type !== "research:warm") return false;
      cb({ ok: true, access: { titles: true, companies: available } });
      return true;
    },
  });
  const { $, wait, enter } = app;
  assert.match($("[data-zi]").textContent, /Limited/);
  assert.match($(".lx-prompt").textContent, /Company search unavailable/);
  assert.equal($("[data-lx-hidden], .lx-filter-row"), null);
  $(".lx-prompt [data-view=account]").click();
  assert.equal($("dialog [data-signin]"), null);
  available = true;
  $("dialog [data-recheck]").click();
  await wait(90);
  assert.match($("[data-zi]").textContent, /Connected/);
  $("dialog [data-close]").click();
  await enter($(first));
  assert.equal($(".lx-filter-select").value, "icp");
  assert.ok($("article .lx-chip"));
});

test("free company-only access can still show employer data without automatic title calls", async t => {
  const app = await feed(t, {}, { ...live, intercept(msg, cb) {
    if (msg.type !== "research:warm") return false;
    cb({ ok: true, access: { titles: false, companies: true } });
    return true;
  } });
  const { $, calls, enter } = app;
  await enter($(first));
  assert.ok($(".zic-hl-title [data-company]"));
  assert.equal(calls.some(c => c.type === "person"), false);
  $(".zic-hl-meta").click();
  assert.match($("dialog").textContent, /Free contact search/);
});
test("X account and sign-in routes keep their native layout and never filter content", async t => {
  const app = await feed(t, {}, { ...live, settings: { ...live.settings, icps: [enterprise], feedFilter: "icp" } });
  const { $, enter, message } = app;
  await enter($(first));
  assert.ok($("[data-lx-hidden]"));
  for (const path of ["/i/flow/login", "/account/access", "/i/oauth2/authorize", "/intent/post"]) {
    await navigate(app, path);
    assert.ok($("html[data-zic-native]"), path);
    assert.equal($("html[data-zic-skin], [data-lx-hidden], .zic-compose"), null);
    assert.ok((await message({ type: "icp:open" })).error);
  }
  await navigate(app, "/home");
  assert.ok($("html[data-zic-skin]"));
  assert.ok($("[data-lx-hidden]"));
});

test("opening My ICP again and typing in the drawer protect the active draft and X shortcuts", async t => {
  const app = await feed(t);
  const { $, w, message } = app;
  $(".zic-nav [data-icp]").click();
  $("dialog [data-template=founder]").click();
  const field = $("input[name=titles]");
  input(field, "Consultant");
  let nativeKeys = 0;
  w.document.addEventListener("keydown", () => { nativeKeys++; });
  field.dispatchEvent(new w.KeyboardEvent("keydown", { key: "n", bubbles: true }));
  assert.equal(nativeKeys, 0);
  await message({ type: "icp:open" });
  assert.equal($("dialog").dataset.view, "editor");
  assert.equal($("input[name=titles]").value, "Consultant");
  $("dialog [data-close]").click();
  assert.equal($(".lx-guard").hidden, false);
});
test("visible authors appear independently, even while another profile is slow", async t => {
  const timers = [], requests = [];
  const app = await feed(t, {}, { ...live, incomplete: true, beforeLoad(w) {
    const timeout = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => [1200, 350].includes(ms)
      ? timers.push({ fn, ms }) : timeout(fn, ms, ...args);
    w.LinkedXProfiles = { fetchProfile: handle => new Promise(resolve => requests.push({ handle, resolve })) };
  } });
  const { w, enter, wait, calls } = app;
  const [a, b, c] = w.document.querySelectorAll(first);
  await Promise.all([a,b,c].map(enter));
  assert.equal(w.__zic.checking.size, 3);
  const deliver = (header, bio) => w.dispatchEvent(new w.MessageEvent("message", { source: w, data: {
    source: "zic-page", kind: "users", users: [{ handle: header.dataset.zic, bio, complete: true }],
  } }));
  deliver(a, "Ready now");
  await wait();
  assert.ok(a.querySelector("[data-company]"));
  assert.equal(requests.length, 0);
  for (const { fn } of timers.splice(0)) fn();
  assert.equal(requests.length, 1);
  requests[0].resolve({ handle: b.dataset.zic, bio: "First fallback", complete: true });
  await wait();
  assert.ok(b.querySelector("[data-company]"));
  assert.equal(c.querySelector("[data-company]"), null);
  assert.equal(timers[0].ms, 350);
  timers.shift().fn();
  await wait();
  assert.equal(requests.length, 2);
  deliver(c, "Newer information");
  requests[1].resolve({ handle: c.dataset.zic, bio: "Stale information", complete: true });
  await wait();
  assert.deepEqual(calls.filter(m => m.type === "size").map(m => m.profile.bio),
    ["Ready now", "First fallback", "Newer information"]);
  assert.equal(w.__zic.checking.size, 0);
  assert.ok(c.querySelector("[data-company]"));
});
test("a slow or broken discovery request keeps every post visible and can recover from the panel", async t => {
  let release, issue = true;
  const app = await feed(t, {}, { ...live, settings: { ...live.settings, icps: [enterprise], feedFilter: "icp" },
    intercept(msg, cb) {
      if (msg.type !== "research:warm" || !issue) return false;
      release = cb;
      return true;
    },
  });
  const { $, wait, enter, observed, message } = app;
  assert.equal(observed.size, 0);
  assert.match($("[data-zi]").textContent, /Checking/);
  assert.equal($("[data-lx-hidden], .lx-filter-row"), null);
  release({ error: "Timeout" });
  await wait(90);
  assert.match($(".lx-prompt").textContent, /Couldn’t reach/);
  assert.equal($("[data-lx-hidden], .lx-filter-row"), null);
  assert.equal(observed.size, 0);
  $(".zic-nav [data-view=people]").click();
  assert.match($("dialog").textContent, /connection/);
  $("dialog [data-close]").click();
  issue = false;
  assert.equal((await message({ type: "access:checked" })).ok, true);
  await enter($(first));
  assert.match($("[data-zi]").textContent, /Connected/);
  assert.equal($(".lx-filter-select").value, "icp");
  assert.ok($("article[data-lx-hidden]"));
});
test("another tab can update a profile without destroying the current draft or the saved criteria", async t => {
  const app = await feed(t, {}, { settings: { icps: [founder] } });
  const { $, changed, wait } = app;
  $(".zic-nav [data-icp]").click();
  $("[data-edit=founder]").click();
  input($("[name=titles]"), "VP");
  changed({settings:{ oldValue: app.settings, newValue:{...app.settings, icps:[{...founder, min:"200"}, enterprise]}}});
  await wait(85);
  assert.match($(".lx-message").textContent, /updated in another tab/);
  assert.equal($("[name=titles]").value, "VP");
  assert.equal($("[data-remove]").hidden, true);
  assert.equal($("dialog [type=submit]").textContent, "Save a copy");
  $("dialog [type=submit]").click();
  await wait();
  assert.deepEqual(Array.from(app.settings.icps, p => p.name), ["Founders", "Enterprise", "Founders copy"]);
  assert.equal(app.settings.icps[0].min, "200");
  assert.equal(app.settings.icps[0].titles, "Founder");
  assert.equal(app.settings.icps[2].titles, "VP");
  assert.notEqual(app.settings.icps[2].id, "founder");
});

test("revenue inputs keep valid bounds through collapse and reopen for errors and edits", async t => {
  const app = await feed(t);
  const { $, wait, w } = app;
  $(".zic-nav [data-icp]").click();
  $("[data-template=founder]").click();
  const section = $(".lx-revenue");
  assert.equal(section.open, false);
  section.open = true;
  input($("[name=revMin]"), "25");
  input($("[name=revMax]"), "10");
  section.open = false;
  $("dialog [type=submit]").click();
  assert.equal(section.open, true);
  assert.equal(w.document.activeElement, $("[name=revMax]"));
  assert.equal($("[name=revMax]").getAttribute("aria-invalid"), "true");
  input($("[name=revMin]"), "0");
  section.open = false;
  await wait();
  assert.match($(".lx-revenue summary").textContent, /\$0M–\$10M/);
  $("dialog [type=submit]").click();
  await wait();
  $("dialog [data-edit]").click();
  assert.equal($(".lx-revenue").open, true);
  assert.equal($("[name=revMin]").value, "0");
  assert.equal($("[name=revMax]").value, "10");
});
test("the empty filter distinguishes unavailable employers, unavailable facts, and ruled-out matches", async t => {
  for (const [outcome, copy] of [
    ["anonymous", /no confirmed employer/i], ["unknown", /job title data is missing/],
    ["unrelated", /didn’t meet all the criteria/], ["limited", /Free contact search/],
  ]) {
    const { $, enter, wait } = await feed(t, {}, { ...live, settings: { ...live.settings, icps:[founder], feedFilter:"icp" },
      intercept(msg, cb) {
        if (outcome === "limited" && msg.type === "research:warm") {
          cb({ ok:true, access:{ companies:true, titles:false } });
        } else if (outcome === "anonymous" && msg.type === "size") {
          cb({ status:"anonymous", mode:"live" });
        } else if (msg.type === "person") {
          cb(outcome === "unknown" ? { personStatus:"not-found" } : { person:{ title:"Marketing Director" }, personStatus:"found" });
        } else return false;
        return true;
      },
    });
    await enter($(first));
    assert.match($(".lx-filter-empty").textContent, copy, outcome);
    $(".lx-filter-summary [data-view]").click();
    assert.equal($("dialog").dataset.view, outcome === "limited" ? "account" : "directory");
    $("dialog [data-close]").click();
    $(".lx-filter-summary [data-filter=all]").click();
    await wait();
    assert.equal($("article[data-lx-hidden]"), null);
  }
});

test("an empty timeline can still lead back to a prior matching author in this tab", async t => {
  const { $, w, enter, wait } = await feed(t, {}, { settings: { icps:[founder], feedFilter:"icp" },
    intercept(msg, cb) {
      if (msg.type !== "size" || msg.profile.handle === "mayaokafor") return false;
      cb({ status:"unmatched", mode:"sample" });
      return true;
    },
  });
  await enter($(first));
  $("article").remove();
  await wait(90);
  await enter($(first));
  assert.match($(".lx-filter-empty").textContent, /1 matching author elsewhere/);
  assert.equal($(".lx-filter-main [data-filter=icp]").textContent, "ICP matches (0)");
  $(".lx-filter-summary [data-view=matches]").click();
  assert.equal(w.document.querySelectorAll("dialog [data-person]").length, 1);
  assert.match($("dialog [data-person]").textContent, /Maya/);
});
test("clearing the cache removes past results immediately without discarding an open ICP draft", async t => {
  const app = await feed(t, {}, { ...live, settings: { ...live.settings, icps: [founder] } });
  const { $, w, wait, enter, changed } = app;
  await enter($(first));
  assert.ok($("article [data-company]"));
  $(".zic-nav [data-icp]").click();
  $("[data-edit=founder]").click();
  input($("[name=titles]"), "Founder, Sales");
  const clear = lookupRevision => changed({ settings: { oldValue: app.settings, newValue: { ...app.settings, lookupRevision } } });
  clear(1);
  await wait(100);
  assert.equal($("article [data-company]"), null);
  assert.equal($("dialog").open, true);
  assert.equal($("[name=titles]").value, "Founder, Sales");
  assert.equal(w.__zic.results.size, 0);
  $("dialog [type=submit]").click();
  await wait(75);
  assert.equal(app.settings.icps[0].titles, "Founder, Sales");
  $("dialog [data-close]").click();
  await enter($(first));
  $("article [data-company]").click();
  assert.ok($("dialog .lx-company"));
  clear(2);
  await wait(100);
  assert.equal($("dialog").open, false);
  assert.equal($("dialog .lx-company"), null);
});
test("when X temporarily removes a post its match count and company details recover on reattachment", async t => {
  const app = await feed(t, {}, { ...live, settings:{ ...live.settings, icps:[founder] } });
  const { $, enter, wait, calls, changed } = app;
  const post = $("article");
  const parent = post.parentElement;
  const after = post.nextSibling;
  const button = () => $(".lx-filter-main [data-filter=icp]").textContent;
  await enter($(first));
  assert.equal(button(), "ICP matches (1)");
  const seen = calls.filter(msg => msg.type === "size").length;
  post.remove();
  await wait(115);
  assert.equal(button(), "ICP matches (0)");
  assert.match($(".lx-icp-summary").textContent, /1 matching author/);
  parent.insertBefore(post, after);
  await wait(115);
  assert.equal(button(), "ICP matches (1)");
  assert.equal(post.querySelectorAll(".zic-headline").length, 1);
  assert.equal(calls.filter(msg => msg.type === "size").length, seen);
  changed({ "report:1:overview":{ newValue:{ company:{id:1,employees:96} } } });
  await wait(75);
  assert.match(post.querySelector(".zic-headline").textContent, /96 employees/);
});
test("a busy connection gives a local retry time, keeps posts visible and can recover", async t => {
  const until = Date.now() + 90_000;
  let reading = 0;
  const app = await feed(t, {}, { ...live, settings:{ ...live.settings, icps:[founder],feedFilter:"icp" },
    intercept(msg, reply) {
      if (msg.type !== "research:warm" || reading++) return false;
      reply({ access: { companies:false, titles:false, error:"rate", retryAt:until } });
      return true;
    },
  });
  const { $, wait, enter, w } = app;
  assert.match($(".lx-prompt").textContent, /ZoomInfo is busy.*Try again after/s);
  assert.equal(w.document.querySelectorAll("[data-lx-hidden]").length, 0);
  assert.equal($(".lx-filter-row"), null);
  $(".lx-prompt button").click();
  assert.match($("dialog").textContent,/Try again after/);
  $("dialog [data-recheck]").click();
  await wait(90);
  assert.ok($(".lx-filter-row"));
  $("dialog [data-close]").click();
  await enter($(first));
  assert.equal($("article .lx-chip").textContent,"Founders");
});
