// LinkedX owns its navigation, rails and drawer. Native posts and their actions
// remain in X's timeline so virtual scrolling and the composer still work.
(() => {
  const zic = window.__zic;
  if (!zic || zic.mounted) return;
  zic.mounted = true;
  const model = globalThis.LinkedXModel;
  const ui = globalThis.LinkedXUI;
  const { esc, plural, icon, action, avatar, join, small, render } = ui;
  const saved = new Map();
  const prefix = "saved-person:";
  const ctx = { zic, saved, state: ui.snapshot(zic, saved), refresh, setFilter, panel, announce, savePerson, signIn, save, go };
  const drawer = globalThis.LinkedXDrawer(ctx);
  const rail = (tag, cls, label) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (label) el.setAttribute("aria-label", label);
    return el;
  };
  const nav = rail("nav", "zic-nav", "LinkedX");
  const left = rail("aside", "zic-left", "Your feed");
  const right = rail("aside", "zic-right", "Company directory");
  const intro = rail("div", "zic-intro");
  const toolbar = rail("div", "zic-compose", "Filter this feed");
  toolbar.setAttribute("role", "group");
  // The status row can wrap or disappear as a filter finishes. Keep X's own
  // sticky timeline tabs and keyboard scrolling clear of the measured controls.
  const toolbarSize = window.ResizeObserver && new ResizeObserver(() => {
    const px = toolbar.isConnected ? toolbar.offsetHeight : 0;
    document.documentElement.style.setProperty("--lx-controls-height", px + "px");
  });
  toolbarSize?.observe(toolbar);
  const feedback = rail("div", "zic-feedback");
  feedback.setAttribute("role", "status");
  const restore = rail("button", "zic-return", "Turn on LinkedX");
  restore.type = "button";
  restore.innerHTML = 'Linked<span>X</span> <span>Off</span>';
  restore.title = "Turn on the professional feed";
  restore.addEventListener("click", () => save({ skin: true }));
  const filters = {
    all: "All posts", icp: "ICP matches", stage: "My stage", saved: "Saved people",
    past: "Past employers", titles: "Known titles",
  };
  let noticeTimer, signingIn = false, lastPath, lastMode, lastConnection, lastRevision;
  Object.defineProperty(ctx, "signingIn", { get: () => signingIn });
  function announce(text) {
    clearTimeout(noticeTimer);
    feedback.textContent = text;
    noticeTimer = setTimeout(() => { feedback.textContent = ""; }, 3800);
  }
  function go(path) {
    if (zic.demo) {
      if (path === "/home") {
        drawer.close();
        window.scrollTo(0, 0);
        return;
      }
      return sampleNotice();
    }
    const link = [...document.querySelectorAll('header[role="banner"] a')].find(a => a.getAttribute("href") === path);
    if (link) link.click();
    else location.assign(path);
  }
  function sampleNotice() {
    const message = "This action is available on X. The sample stays offline.";
    if (document.querySelector(".zic-dialog[open]")) drawer.tell(message);
    else announce(message);
  }
  // Keep fictional accounts, example domains and native X actions inside the
  // sample. Real timelines keep X's own link and action handlers.
  async function sampleAction(e) {
    const el = e.target.closest("a, [data-show-post], article [role=group] button");
    if (!el || zic.dead) return;
    e.preventDefault();
    e.stopPropagation();
    const href = el.getAttribute("href");
    if (el.dataset.path === "/home") return go("/home");
    if (!zic.settings.skin) return sampleNotice();
    const key = el.dataset.showPost || /^\/([a-z0-9_]+)\/status\//i.exec(href)?.[1];
    const item = ctx.state.posts.find(row => row.key === key);
    if (item && el.closest("dialog")) {
      if (item.post.matches("[data-lx-hidden], [data-lx-stop]")) await setFilter("all");
      drawer.close();
      item.post.scrollIntoView?.({ block: "center" });
      item.header.querySelector("a")?.focus({ preventScroll: true });
      return;
    }
    const handle = /^\/([a-z0-9_]+)$/i.exec(href)?.[1] || key;
    if (handle && zic.profiles.has(handle)) return drawer.open("person", { key: handle });
    if (el.matches("article .aff")) {
      const author = el.closest("[data-zic]")?.dataset.zic;
      if (zic.results.get(author)?.company) return drawer.open("company", { key: author });
    }
    if (href === "/demo_me") return drawer.open("me");
    sampleNotice();
  }
  async function save(patch) {
    const expected = ctx.state.profiles;
    if (!await zic.save(patch, expected)) {
      refresh();
      const message = patch.icps && expected !== ctx.state.profiles
        ? "Profiles changed in another tab. Review your changes and try again."
        : "Couldn’t save changes. Try again.";
      if (document.querySelector(".zic-dialog[open]")) drawer.tell(message);
      else announce(message);
      return false;
    }
    refresh();
    return true;
  }
  async function panel(handle, section) {
    const response = await zic.send(handle ? { type: "focus", handle } : { type: "panel:open", section });
    if (!response?.ok) drawer.tell("Use the LinkedX extension icon to open the side panel.");
    else drawer.close();
  }
  async function signIn() {
    if (signingIn || zic.demo) return;
    signingIn = true;
    refresh();
    const response = await zic.send({ type: zic.connected ? "auth:live" : "auth:signin" });
    signingIn = false;
    if (!response || response.error) {
      if (response?.kind !== "cancelled") drawer.open("account", { error: response?.error || "Couldn’t connect to ZoomInfo. Try again." });
    } else await zic.refreshAuth();
    refresh();
  }

  // Keep saved people local. A saved record contains no contact details or bio.
  function updateSaved(id, value) {
    const key = id.slice(prefix.length);
    if (!/^[a-z0-9_]{1,15}$/i.test(key)) return;
    if (value) saved.set(key, value);
    else saved.delete(key);
  }
  async function loadSaved() {
    const local = chrome.storage.local;
    const keys = local.getKeys ? (await local.getKeys()).filter(k => k.startsWith(prefix)) : null;
    const items = await local.get(keys);
    for (const [id, value] of Object.entries(items)) if (id.startsWith(prefix)) updateSaved(id, value);
    refresh();
  }
  async function savePerson(key) {
    if (saved.has(key)) await chrome.storage.local.remove(prefix + key);
    else {
      const r = zic.results.get(key);
      const result = model.identified(r) ? {
        mode: r.mode, lookupRevision: zic.settings.lookupRevision, company: r.company, at: r.at, person: { title: r.person?.title },
        candidate: { source: r.candidate?.source, confidence: r.candidate?.confidence, kind: r.candidate?.kind },
      } : null;
      await chrome.storage.local.set({ [prefix + key]: { name: ctx.state.name(key), result } });
    }
    refresh();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let updated = false;
    for (const [id, change] of Object.entries(changes)) {
      if (id.startsWith(prefix)) { updateSaved(id, change.newValue); updated = true; }
      if (id.startsWith("report:")) drawer.reportChanged(id, change.newValue);
    }
    if (updated) refresh();
  });

  const navItem = (attr, name, glyph, cls = "") => {
    const tag = attr.startsWith("href=") ? "a" : "button";
    return `<${tag} class="${cls}" ${attr} aria-label="${name}">${icon(glyph, 21)}<span>${name}</span></${tag}>`;
  };
  function buildNav() {
    nav.innerHTML = `<div class="zic-nav-in">
      <a class="zic-logo" href="/home" data-path="/home" aria-label="LinkedX Home">Linked<span>X</span></a>
      <form class="zic-search" role="search">${icon("search", 17)}
        <input name="q" type="search" aria-label="Search X" placeholder="Search X" autocomplete="off"></form>
      <div class="zic-nav-items">
        ${navItem('href="/home" data-path="/home"', "Home", "home")}
        ${navItem('data-view="people"', "People", "people")}
        ${navItem('data-view="icp" data-icp', "My ICP", "icp")}
        ${navItem('data-view="hiring"', "Hiring", "hiring", "lx-secondary")}
        ${zic.offline ? navItem('data-view="companies"', "Companies", "company", "lx-secondary")
          : navItem('href="/messages" data-path="/messages" data-messages', "Messages", "messages", "lx-secondary")}
        ${zic.offline ? navItem('data-view="saved"', "Saved", "saved", "lx-secondary")
          : navItem('href="/notifications" data-path="/notifications"', "Notifications", "bell", "lx-secondary")}
        <button data-view="me" aria-label="Me and more" class="zic-me"><span class="zic-me-av"></span><span>Me ${icon("down", 12)}</span></button>
      </div>
      <button data-zi data-view="account" class="zic-source"></button>
      <button data-off role="switch" aria-checked="true" aria-label="LinkedX feed" title="Turn off LinkedX and use X with compact badges"><span class="lx-switch-track"></span><span>Feed on</span></button>
    </div>`;
    if (zic.demo) {
      const input = nav.querySelector("input");
      input.placeholder = "Search people";
      input.setAttribute("aria-label", "Search sample people");
    }
    nav.querySelector("form").addEventListener("submit", e => {
      e.preventDefault();
      const q = e.target.elements.q.value.trim();
      if (q && zic.demo) return drawer.open("people", { queries: { people: q } });
      if (q) go("/search?q=" + encodeURIComponent(q) + "&src=typed_query");
    });
  }
  function updateNav(s) {
    const messages = nav.querySelector("[data-messages]");
    const target = document.querySelector('header [data-testid="AppTabBar_DirectMessage_Link"]')?.getAttribute("href");
    if (messages && /^\/(messages|i\/chat)(\/|$)/.test(target) && messages.dataset.path !== target) messages.href = messages.dataset.path = target;
    for (const link of nav.querySelectorAll(".zic-nav-items [data-path]")) {
      const active = location.pathname === link.dataset.path || location.pathname.startsWith(link.dataset.path + "/") ||
        (zic.demo && link.dataset.path === "/home" && zic.isFeed());
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    const input = nav.querySelector("input");
    if (location.pathname + location.search !== lastPath && document.activeElement !== input) {
      input.value = location.pathname === "/search" ? new URLSearchParams(location.search).get("q") || "" : "";
    }
    render(nav.querySelector(".zic-me-av"), s.me.avatar ? avatar(s.me.name, s.me.avatar, 24) : icon("person", 21));
    const icp = nav.querySelector("[data-icp]");
    icp.toggleAttribute("data-active", !!s.active.length);
    icp.setAttribute("aria-label", s.active.length ? "My ICP, " + plural(s.matches.size, "matching author") : "My ICP, set up your ideal customer profile");
    const status = zic.demo ? "Sample data" : zic.connected == null ? "Checking…" :
      !zic.connected ? "Sign in" : zic.settings.mode !== "live" ? "Paused" :
      model.searchAccess(zic.access).label;
    const zi = nav.querySelector("[data-zi]");
    render(zi, `<span>ZoomInfo</span><span>${status}</span>`);
    zi.setAttribute("aria-label", "ZoomInfo, " + status);
    zi.toggleAttribute("data-live", status === "Connected");
  }
  function signInLabel() {
    return signingIn ? "Connecting…" : zic.connected ? "Use ZoomInfo data" : "Sign in with ZoomInfo";
  }
  function welcome(s, home) {
    if (!home && zic.canLookUp()) return "";
    if (zic.connected && zic.settings.mode === "live" && !zic.access?.companies) {
      const info = model.searchAccess(zic.access);
      return `<div class="lx-prompt"><div><strong>${info.title}</strong>
        <p>${info.detail}</p></div>
        ${info.retry ? '<button data-view="account" class="primary">Check access</button>' : ""}</div>`;
    }
    if (!zic.canLookUp() && zic.connected != null) {
      return `<div class="lx-prompt"><div><strong>${zic.connected ? "ZoomInfo lookups are paused" : "See who’s posting on X"}</strong>
        <p>${zic.connected ? "Resume lookups to see titles and companies." : "Connect ZoomInfo to see job titles and companies in your feed."}</p></div>
        <button class="primary" data-signin ${signingIn ? "disabled" : ""}>${signInLabel()}</button></div>`;
    }
    if (!s.profiles.length && !zic.settings.setupDismissed && zic.canLookUp()) {
      return `<div class="lx-prompt"><div><strong>Who do you want to find?</strong>
        <p>Set your ideal customer profile (ICP) to spot relevant people as you scroll.</p></div>
        <button class="primary" data-view="icp">Set up ICP</button>
        <button class="lx-icon" data-dismiss aria-label="Dismiss setup">${icon("close", 18)}</button></div>`;
    }
    return "";
  }
  function renderIntro(s, column) {
    const home = zic.demo || /^\/(home|demo)(\/|$)/.test(location.pathname);
    const nativeComposer = column.querySelector('[data-testid="tweetTextarea_0"], [data-testid="tweetTextarea_0_label"]');
    const composer = home && !nativeComposer && !zic.offline ? `<div class="lx-start-row">${avatar(s.me.name, s.me.avatar, 38)}
      <button class="zic-start">Start a post ${icon("edit", 18)}</button></div>` : "";
    const label = zic.demo ? '<span class="zic-demo-label">Sample feed · Fictional profiles</span>' : "";
    render(intro, label + welcome(s, home) + composer);
  }
  function pass(filter, key, r, s) {
    switch (filter) {
      case "icp": return s.matches.has(key);
      case "stage": return s.stage.has(key);
      case "saved": return saved.has(key);
      case "past": return model.identified(r) && r.badge.pastEmployer;
      case "titles": return model.identified(r) && !!r.person?.title;
      default: return true;
    }
  }
  function filteringAllowed() {
    return zic.settings.skin && zic.isFeed() && zic.canLookUp();
  }
  async function setFilter(value) {
    if (!filters[value] || !filteringAllowed()) return false;
    if (value === "icp" && !ctx.state.active.length) {
      drawer.open("icp", { filterAfter: true });
      return false;
    }
    if ((value === "stage" && !zic.settings.me.tier) || (value === "past" && !zic.settings.me.pastEmployers?.length)) {
      drawer.open("stage", { filterAfter: value });
      return false;
    }
    if (!await save({ feedFilter: value })) return false;
    drawer.close();
    return true;
  }
  // A sparse filter can collapse a whole virtual timeline and pull in another
  // page without any scrolling. Pause after a run of 24 newly skipped posts.
  const batchSize = 24;
  const considered = new Set();
  let skipped = 0, feedContext;
  const resume = () => { skipped = 0; refresh(); };
  function filterPosts(s) {
    const filter = filteringAllowed() ? s.filter : "all";
    const context = [location.pathname, location.search, filter, JSON.stringify(s.active),
      JSON.stringify(zic.settings.me), [...saved.keys()].join(",")].join("|");
    if (feedContext !== context) {
      skipped = 0;
      considered.clear();
      feedContext = context;
    }
    const present = new Set(s.posts.map(item => item.post));
    for (const el of document.querySelectorAll("[data-lx-hidden], [data-lx-wait], [data-lx-fit], [data-lx-stop]")) {
      if (!present.has(el)) for (const attr of ["data-lx-hidden", "data-lx-fit", "data-lx-wait", "data-lx-stop"]) el.removeAttribute(attr);
    }
    let hidden = 0, pending = 0, shown = 0, errors = 0, icp = 0, kept = 0, paused = false;
    for (const { post, key, r, header } of s.posts) {
      const matches = s.details.get(key)?.filter(m => m.fits) || [];
      const label = header.querySelector(".zic-headline");
      const first = matches[0]?.profile;
      const old = label?.querySelector(".lx-chip");
      const text = first ? first.name + (matches.length > 1 ? " +" + (matches.length - 1) : "") : "";
      if (text && label) {
        const chip = old || document.createElement("button");
        chip.type = "button";
        chip.className = "lx-chip";
        chip.dataset.person = key;
        if (chip.textContent !== text) chip.textContent = text;
        chip.title = "Matches " + matches.map(m => m.profile.name).join(", ");
        chip.setAttribute("aria-label", chip.title + ". See why");
        if (!old) label.append(chip);
      } else old?.remove();
      post.toggleAttribute("data-lx-fit", !!first);
      if (first) icp++;
      // Never remove a virtual cell, a composer, or a conversation group.
      const cell = post.closest('[data-testid="cellInnerDiv"]');
      const safe = !post.closest('[role="dialog"]') && (!cell ||
        (cell.querySelectorAll("article").length === 1 && !cell.querySelector('[data-testid="tweetTextarea_0"]')));
      const ok = pass(filter, key, r, s);
      const wait = !ok && filter !== "saved" && (!r || s.pending.has(key));
      const failed = !ok && filter !== "saved" && s.failed.has(key);
      const postId = header.querySelector('a[href*="/status/"]')?.getAttribute("href") || key;
      const counted = considered.has(postId);
      const defer = !counted && safe && !ok && !failed && filter !== "all" && skipped >= batchSize;
      post.toggleAttribute("data-lx-stop", defer && !paused);
      const hide = defer ? paused : safe && !ok && !wait && !failed && filter !== "all";
      if (defer) paused = true;
      else if (filter !== "all" && !counted && (ok || hide)) {
        considered.add(postId);
        skipped = ok ? 0 : skipped + 1;
      }
      post.toggleAttribute("data-lx-hidden", hide);
      post.toggleAttribute("data-lx-wait", safe && !defer && wait);
      if (hide && !defer) hidden++;
      if (ok) shown++;
      if (!safe && !ok) kept++;
      if (!defer && wait && (r || zic.checking?.has(key))) pending++;
      if (failed) errors++;
    }
    return { filter, hidden, pending, shown, errors, icp, kept, paused };
  }

  function needsTitles(s, filter) {
    return filter === "titles" || (filter === "icp" && s.active.every(p => p.titles || p.level));
  }
  function emptyReason(s, filter, paused) {
    if (filter === "saved") return saved.size ? "No one you saved has posted in this part of the feed."
      : "Open a profile and choose Save person to see that author’s posts here.";
    if (filter === "icp" && s.matches.size && !paused) {
      return plural(s.matches.size, "matching author") + " elsewhere in this tab. Open People to see who matched.";
    }
    if (needsTitles(s, filter) && zic.access?.titles === false) return "This filter needs job titles. Free contact search is unavailable on this account.";
    const checked = new Set(s.posts.filter(({ post, r, key }) => r && post.hasAttribute("data-lx-hidden") && !s.pending.has(key)).map(row => row.key));
    const known = [...checked].filter(key => s.resolved.has(key));
    if (checked.size && !known.length) {
      const coverage = checked.size === 1 ? "This author has no confirmed employer." : "No confirmed employers among the " + checked.size + " authors checked.";
      return coverage + (zic.demo ? "" : " Try an X list or a search where people share their work.");
    }
    if (filter === "stage") return "Your stage uses company size and any business type you chose.";
    if (filter === "past") return "This filter looks for people working at your previous companies.";
    if (filter === "titles") return "No job titles could be verified for these authors.";
    const incomplete = known.map(key => s.details.get(key)?.find(m => m.missing && m.hits + m.missing === m.checks.length)).filter(Boolean);
    if (incomplete.length) {
      const labels = { Role: "job title", Seniority: "job title", HQ: "headquarters", Industry: "industry", Revenue: "revenue", Employees: "headcount" };
      const fields = [...new Set(incomplete.flatMap(m => m.checks.filter(([, ok]) => ok == null).map(([field]) => labels[field])))];
      const why = fields.length === 1 ? fields[0] + " data is missing" : "some required details are missing";
      return "We couldn’t evaluate " + plural(incomplete.length, "author") + " because " + why + ".";
    }
    if (known.length) return plural(known.length, "author") + (known.length === 1 ? " had a confirmed employer but didn’t meet all the criteria." : " had confirmed employers. None met all the criteria.");
    return "Only confirmed employers and profiles that meet every criterion count.";
  }
  function renderToolbar(s, stats) {
    if (!zic.canLookUp()) { render(toolbar, ""); return; }
    const { filter, hidden, pending, shown, errors, icp, kept, paused } = stats;
    const label = key => esc(filters[key]) + (key === "icp" && s.active.length ? " (" + icp + ")" : "");
    const control = key => `<button data-filter="${key}" aria-pressed="${key === filter}"
      ${key === "icp" && s.active.length ? `title="${plural(icp, "matching post")} loaded in this timeline"` : ""}>${label(key)}</button>`;
    const options = keys => keys.map(key => `<option value="${key}" ${key === filter ? "selected" : ""}>${label(key)}</option>`).join("");
    const extra = ["past", "titles"];
    const noMatches = !shown && !pending && !errors && !kept && hidden > 0;
    const emptyCopy = {
      icp: "No matching posts yet.", saved: "No posts from saved people yet.", stage: "No posts at your stage yet.",
      past: "No posts from past employers yet.", titles: "No posts with known titles yet.",
    };
    const empty = noMatches || (paused && !shown);
    const summary = [
      !empty && (paused ? "Paused after " + batchSize + " other posts" : plural(shown, "matching post")),
      pending && "Checking " + plural(pending, "post"),
      errors && plural(errors, "lookup") + " to retry",
      kept && plural(kept, "other post") + " kept in context",
      hidden && plural(hidden, "post") + " hidden",
    ].filter(Boolean).join(" · ");
    const recovery = paused ? action("data-resume", "Check more posts") : !empty ? "" :
      filter === "icp" && s.matches.size ? action('data-view="matches"', "View matching authors") :
      ["stage", "past"].includes(filter) ? action('data-view="stage"', "Edit my stage") :
      zic.access?.titles === false && needsTitles(s, filter)
        ? action('data-view="account"', "Check access") : action('data-view="people"', "Browse people");
    const explanation = empty ? `<div class="lx-filter-empty" role="status">
      <strong>${paused ? "No matches in the last " + batchSize + " posts." : emptyCopy[filter]}</strong>
      <p>${esc(emptyReason(s, filter, paused))}</p></div>` : "";
    render(toolbar, `<div class="lx-filter-row">
      <div class="lx-filter-main">${["all", "icp", "stage", "saved"].map(control).join("")}
        <label class="lx-more" data-selected="${extra.includes(filter)}">
          ${extra.includes(filter) ? label(filter) : "More"} ${icon("down", 14)}
          <select data-filter-select aria-label="More feed filters"><option disabled ${extra.includes(filter) ? "" : "selected"} value="">More filters</option>${options(extra)}</select>
        </label>
      </div>
      <select class="lx-filter-select" data-filter-select aria-label="Feed filter">${options(Object.keys(filters))}</select>
      ${s.profiles.length || !intro.querySelector(".lx-prompt") ? action('data-view="icp"', s.profiles.length ? "Edit ICP" : "Set up ICP") : ""}
    </div>${filter === "all" ? "" : `<div class="lx-filter-summary">
      ${explanation}<span role="status">${esc(summary)}</span>${recovery}${action('data-filter="all"', "Show all posts")}</div>`}`);
  }

  function renderLeft(s) {
    const { me, entries, resolved, matches, active } = s;
    const stage = model.TIERS.find(t => t.id === zic.settings.me.tier);
    const stageText = stage ? join(stage.label, zic.settings.me.kind) : "Set my stage";
    const row = (view, title, count) => `<button data-view="${view}"><span>${title}</span><b>${count}</b></button>`;
    const known = resolved.size, checked = [...zic.results.values()].filter(r => r.status !== "pending").length;
    const progress = !zic.canLookUp() ? (zic.connected ? "Automatic lookups are off." : "Connect ZoomInfo to identify employers.") :
      checked ? `Employer found for ${known} of ${plural(checked, "author")}` : "Scroll to check authors.";
    render(left, `<div class="lx-self">
      <a href="${esc(me.href || "/settings/profile")}">${avatar(me.name, me.avatar, 52)}<strong>${esc(me.name)}</strong></a>
      <button class="lx-link" data-view="stage">${esc(stageText)}${stage ? icon("edit", 14) : ""}</button>
    </div>
    <div class="lx-stats">
      ${row("people", "People in this tab", zic.results.size)}
      ${row("companies", "Companies", entries.length)}
      ${row("saved", "Saved people", saved.size)}
      <p>${esc(progress)}${s.pending.size ? " · " + s.pending.size + " pending" : ""}</p>
    </div>
    <div class="lx-icp-summary">
      <button data-view="icp">${icon("icp", 18)}<b>My ICP</b>${icon("next", 15)}</button>
      ${active.length ? `<button data-view="matches" class="lx-link">${plural(matches.size, "matching author")}</button>
        ${small(active.map(p => p.name).join(", "))}` : small("Choose who you want to find.")}
    </div>
    ${zic.offline ? "" : `<div class="zic-links">
      <a href="/i/bookmarks">${icon("saved", 18)} Bookmarks on X</a>
      <a href="/i/lists">${icon("list", 18)} Lists</a>
      <a href="/i/communities">${icon("people", 18)} Communities</a>
    </div>`}`);
  }
  function renderRight(s) {
    const filtered = filteringAllowed() && s.filter !== "all";
    const visible = new Set(s.posts.filter(({ key, r }) => pass(s.filter, key, r, s)).map(row => row.key));
    const entries = filtered ? s.entries.map(entry => {
      const people = entry.people.filter(key => visible.has(key));
      return { ...entry, people, key: people[0] };
    }).filter(entry => entry.key) : s.entries;
    const rows = entries.slice(0, 5).map(({ key, r, people }) => {
      const who = people.slice(0, 2).map(s.name).join(", ") + (people.length > 2 ? " +" + (people.length - 2) : "");
      const c = r.company;
      return `<button class="lx-company-link" data-company="${esc(key)}">
        <strong>${esc(zic.shortName(c.name))}</strong>
        ${small(join(c.employees > 0 && plural(Number(c.employees), "employee"), c.industry || (r.badge.kind !== "Operator" && r.badge.kind)))}
        ${small(who)}</button>`;
    }).join("");
    const sizes = model.TIERS.map(t => [t.label, entries.filter(e => e.r.badge?.tier === t.id).length]);
    const total = sizes.reduce((n, [, count]) => n + count, 0);
    const mix = sizes.map(([label, n]) => `<div><span>${label}</span><progress aria-label="${label}" value="${n}" max="${total || 1}"></progress><b>${n}</b></div>`).join("");
    const hint = filtered ? "No confirmed companies in the matching posts." : zic.canLookUp() ? "Companies appear as you scroll. Only confirmed employers count." : zic.connected ? "Company lookups are off." : "Sign in to see the companies behind posts.";
    render(right, `<div class="lx-companies"><h2>${filtered ? "Companies in these posts" : "Companies in your feed"}</h2>
      ${rows || small(hint)}
      ${s.entries.length ? `<button class="lx-link" data-view="companies">View all companies ${icon("arrow", 16)}</button>` : ""}
      </div>${total ? `<div class="lx-mix"><h2>Company sizes</h2>${mix}</div>` : ""}
      <div class="zic-foot">${zic.demo ? "Sample feed · Fictional profiles" : "Powered by ZoomInfo"}</div>`);
  }
  function refresh() {
    if (zic.dead) return;
    const root = document.documentElement;
    zic.applySkin();
    const on = zic.settings.skin && !model.nativePage(location.pathname);
    const path = location.pathname + location.search;
    const sourceChanged = lastMode !== zic.settings.mode || lastRevision !== zic.settings.lookupRevision || (lastConnection && !zic.connected);
    if (sourceChanged) drawer.reset({ keepDraft: true });
    else if (lastPath != null && path !== lastPath) drawer.close();
    lastMode = zic.settings.mode;
    lastRevision = zic.settings.lookupRevision;
    lastConnection = zic.connected;
    for (const el of [nav, left, right, feedback, restore]) if (!el.isConnected) document.body.append(el);
    const wide = /^\/(?:messages|i\/chat|settings|i\/jobs|compose)(\/|$)/.test(location.pathname);
    root.toggleAttribute("data-zic-wide", on && wide);
    const s = ctx.state = ui.snapshot(zic, saved);
    const stats = filterPosts(s);
    const column = document.querySelector('[data-testid="primaryColumn"]');
    if (on && zic.isFeed() && column) {
      if (intro.parentNode !== column || toolbar.parentNode !== column) column.prepend(intro, toolbar);
      renderIntro(s, column);
      renderToolbar(s, stats);
    } else {
      intro.remove();
      toolbar.remove();
    }
    if (!on) {
      drawer.close();
      lastPath = path;
      return;
    }
    updateNav(s);
    lastPath = path;
    renderLeft(s);
    renderRight(s);
    drawer.refresh();
  }

  function onAction(e) {
    const button = e.target.closest("button, a");
    if (!button || (button.localName === "a" && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey))) return;
    const d = button.dataset;
    if (d.path) {
      e.preventDefault();
      return go(d.path);
    }
    if ("resume" in d) return resume();
    if (d.filter) return setFilter(d.filter);
    if (d.company) return drawer.open("company", { key: d.company });
    if (d.view) return drawer.open(d.view);
    if ("off" in d) return save({ skin: false });
    if ("signin" in d) return e.isTrusted && signIn();
    if ("dismiss" in d) return save({ setupDismissed: true });
    if (button.classList.contains("zic-start")) {
      const native = document.querySelector('[data-testid="SideNav_NewTweet_Button"]');
      if (native) native.click();
      else if (zic.demo) announce("Posting is available on X. This feed uses fictional profiles.");
      else go("/compose/post");
    }
  }
  for (const el of [nav, intro, toolbar, left, right]) {
    el.addEventListener("click", onAction);
    el.addEventListener("keydown", e => e.stopPropagation());
  }
  toolbar.addEventListener("change", async e => {
    if (!e.target.hasAttribute("data-filter-select")) return;
    if (!await setFilter(e.target.value)) {
      const filter = zic.settings.feedFilter;
      e.target.value = [...e.target.options].some(o => o.value === filter) ? filter : "";
    }
  });
  zic.openPerson = key => { refresh(); drawer.open("person", { key }); };
  zic.openCompany = key => { refresh(); drawer.open("company", { key }); };
  zic.dispose = () => {
    clearTimeout(noticeTimer);
    toolbarSize?.disconnect();
    document.documentElement.style.removeProperty("--lx-controls-height");
    drawer.reset();
    document.querySelector("dialog.zic-dialog")?.remove();
    for (const el of [nav, left, right, intro, toolbar, feedback, restore]) el.remove();
    window.removeEventListener("popstate", refresh);
    document.removeEventListener("click", sampleAction, true);
    document.removeEventListener("auxclick", sampleAction, true);
    window.navigation?.removeEventListener("currententrychange", refresh);
  };
  chrome.runtime.onMessage?.addListener((msg, sender, reply) => {
    if (msg.type === "access:checked") {
      zic.refreshAuth().then(ok => reply({ ok }));
      return true;
    }
    if (msg.type !== "icp:open") return;
    if (model.nativePage(location.pathname)) return reply({ error: "Return to your X feed to edit profiles." });
    if (!zic.settings.skin) return reply({ error: "Enable the LinkedX feed to edit your ICP on X." });
    refresh();
    drawer.showProfiles();
    reply({ ok: true });
  });
  window.addEventListener("popstate", refresh);
  window.navigation?.addEventListener("currententrychange", refresh);
  if (zic.demo) {
    document.addEventListener("click", sampleAction, true);
    document.addEventListener("auxclick", sampleAction, true);
  }
  buildNav();
  zic.onChange(refresh);
  refresh();
  loadSaved().catch(() => announce("Couldn’t load saved people. Refresh to try again."));
})();
