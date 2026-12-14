// Content script for x.com: puts a small company badge next to each post's
// author and reads profile details for the service worker to resolve.
// It never calls ZoomInfo itself; that goes through background.js -> zoominfo.js.

(() => {
  const BADGE_ATTR = "data-zic";
  const profiles = new Map(); // handle(lower) -> partial profile collected from the page
  const results = new Map(); // handle(lower) -> result from the service worker
  const waiting = new Map(); // handle(lower) -> Set<badge element>
  const headlines = new Map(); // handle(lower) -> Set<headline element> (feed skin)
  const personAsked = new Set();
  const checking = new Set();
  const model = globalThis.LinkedXModel;
  let connected = null, access;
  let settings = { skin: true, me: {}, icps: [], feedFilter: "all", mode: "sample", lookupRevision: 0 };
  const canLookUp = () => !dead && !model.nativePage(location.pathname) && (!!demo || (settings.mode === "live" && connected === true && access?.companies === true));
  const listeners = new Set();
  let notifyQueued = false;
  function notify() {
    if (notifyQueued) return;
    notifyQueued = true;
    setTimeout(() => {
      notifyQueued = false;
      if (dead) return;
      for (const fn of listeners) fn();
    }, 50);
  }
  function applySkin() {
    if (dead) return;
    const root = document.documentElement;
    const native = model.nativePage(location.pathname);
    const on = !native && settings.skin !== false;
    root.toggleAttribute("data-zic-native", native);
    root.toggleAttribute("data-zic-skin", on);
    const rgb = document.body.style.backgroundColor.match(/\d+/g);
    const dark = rgb && !/rgba\(.*,[\s]*0\)$/.test(document.body.style.backgroundColor)
      ? rgb.slice(0, 3).every(n => Number(n) < 95) : scheme?.matches;
    root.toggleAttribute("data-zic-dark", !native && !!dark);
  }

  // An extension update invalidates existing tabs. Restore native X, including
  // every filtered post, and let the reader refresh when their draft is safe.
  let dead = false;
  const observers = [];
  function shutdown() {
    if (dead) return;
    dead = true;
    for (const o of observers) o.disconnect?.();
    listeners.clear();
    window.__zic?.dispose?.();
    for (const attr of ["data-zic-skin", "data-zic-dark", "data-zic-wide", "data-zic-native"]) document.documentElement.removeAttribute(attr);
    for (const header of document.querySelectorAll("[data-zic]")) detach(header);
    for (const attr of ["data-lx-hidden", "data-lx-fit", "data-lx-wait", "data-lx-stop", "data-zic-faded", "data-zic-post"]) {
      document.querySelectorAll("[" + attr + "]").forEach(node => node.removeAttribute(attr));
    }
    const link = document.createElement("button");
    link.className = "zic-reload";
    link.type = "button";
    link.textContent = "Refresh to reconnect LinkedX";
    link.addEventListener("click", () => location.reload());
    document.body.append(link);
  }
  window.addEventListener("focus", () => { if (!chrome.runtime?.id) shutdown(); });
  const send = (msg) => new Promise((resolve) => {
    if (dead || !chrome.runtime?.id) {
      shutdown();
      return resolve(null);
    }
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        // Reading lastError marks it handled (e.g. worker restarting).
        if (chrome.runtime.lastError) {
          if (!chrome.runtime.id) shutdown();
          return resolve(null);
        }
        resolve(r);
      });
    } catch {
      shutdown();
      resolve(null);
    }
  });
  const lower = (h) => h.replace(/^@/, "").toLowerCase();

  // ------------------------------------------------------------ reading X

  function handleFromHref(href) {
    const m = /^\/([A-Za-z0-9_]{1,15})(?:\/?$|\?)/.exec(href || "");
    return m && !/^(home|explore|notifications|messages|i|search|settings|compose)$/i.test(m[1]) ? m[1] : null;
  }

  // Tweet header: display name, handle, and the org affiliation badge if X shows one.
  function readTweetHeader(userNameEl) {
    const links = [...userNameEl.querySelectorAll('a[href^="/"]')];
    const handle = links.map((a) => handleFromHref(a.getAttribute("href"))).find(Boolean);
    if (!handle) return null;
    const name = userNameEl.querySelector("span")?.textContent?.trim();
    const aff = links.find((a) => {
      const h = handleFromHref(a.getAttribute("href"));
      return h && h.toLowerCase() !== handle.toLowerCase() && a.querySelector("img");
    });
    return {
      handle,
      name,
      affiliation: aff ? { handle: handleFromHref(aff.getAttribute("href")), name: aff.querySelector("img")?.alt || "" } : undefined,
    };
  }

  // Profile page header or a hover card: bio, website, affiliation.
  function readProfileBlock(root) {
    const userName = root.querySelector('[data-testid="UserName"]');
    if (!userName) return null;
    const handle = [...userName.querySelectorAll("span")].map(s => s.textContent.trim())
      .find(t => /^@[a-z0-9_]{1,15}$/i.test(t));
    const head = handle ? { handle: handle.slice(1), name: userName.querySelector("span")?.textContent.trim() }
      : readTweetHeader(userName);
    if (!head) return null;
    const bio = root.querySelector('[data-testid="UserDescription"]')?.textContent || "";
    const urlEl = root.querySelector('[data-testid="UserUrl"]');
    const website = urlEl ? (urlEl.innerText || urlEl.textContent || "").trim() : "";
    return { ...head, bio, website, complete: true };
  }

  const fullProfiles = new Set();
  function remember(p, fromDom = false) {
    if (!/^[a-zA-Z0-9_]{1,15}$/.test(p?.handle || "")) return;
    const key = lower(p.handle);
    const prev = profiles.get(key) || {};
    // The visible website can be truncated in a hover card. A complete API
    // profile takes precedence, including when someone removed a previous job.
    if (fromDom && fullProfiles.has(key)) return;
    if (p.complete && !fromDom) fullProfiles.add(key);
    if (prev.complete && !p.complete && (!p.affiliation || prev.affiliation)) return;
    const merged = p.complete && !fromDom ? { ...p } :
      { ...prev, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) };
    profiles.set(key, merged);
    const r = results.get(key);
    // If a visible author's full profile arrives during the grace period or
    // while the fallback queue is running, there is no reason to wait.
    if (!r && merged.complete && checking.has(key)) return resolveVisible(key);
    // Re-resolve when we learned something new (a bio after only a name).
    // Authors without a result yet are sized when their badge scrolls into
    // view; the page hook reports whole timelines, most never seen.
    if (r && r.status !== "pending" && model.profileEvidence(prev) !== model.profileEvidence(merged)) size(merged);
  }

  // ------------------------------------------------------------ X GraphQL

  const fetchingProfiles = new Map();
  function fetchProfile(handle) {
    const key = lower(handle);
    if (!fetchingProfiles.has(key)) {
      fetchingProfiles.set(key, globalThis.LinkedXProfiles.fetchProfile(handle)
        .finally(() => fetchingProfiles.delete(key)));
    }
    return fetchingProfiles.get(key);
  }
  let graphqlBroken = !globalThis.LinkedXProfiles;
  const fetchQueue = [];
  let fetching = false;

  // The page hook (page-hook.js) reports profiles from X's own API responses,
  // and how X calls UserByScreenName when it does.
  window.addEventListener("message", (e) => {
    if (dead || demo || e.source !== window || e.data?.source !== "zic-page") return;
    if (e.data.kind === "query") {
      if (globalThis.LinkedXProfiles?.learn(e.data)) graphqlBroken = false;
    } else if (e.data.kind === "users" && Array.isArray(e.data.users)) {
      for (const u of e.data.users) remember(u);
    }
  });

  function needsProfile(key) {
    return checking.has(key) && !results.has(key) && canLookUp() &&
      [...(waiting.get(key) || [])].some(node => node.isConnected && !node.closest("[data-lx-hidden], [data-lx-stop]"));
  }
  function resolveVisible(key) {
    if (needsProfile(key)) return size(profiles.get(key));
    if (checking.delete(key)) {
      // A filter may have hidden this post between intersection and lookup.
      // Watch it again so returning to All posts can still resolve it.
      if (!results.has(key)) for (const node of waiting.get(key) || []) {
        if (node.isConnected) viewport.observe(node.parentElement);
      }
      notify();
    }
  }
  async function drainQueue() {
    if (fetching) return;
    fetching = true;
    while (fetchQueue.length && !graphqlBroken && canLookUp()) {
      const handle = fetchQueue.shift();
      const key = lower(handle);
      if (!needsProfile(key) || profiles.get(key)?.complete) {
        resolveVisible(key);
        continue;
      }
      try {
        const p = await fetchProfile(handle);
        if (p && !profiles.get(key)?.complete) remember(p);
      } catch (e) {
        graphqlBroken = true; // stop trying this page view; hover cards still work
        console.debug("[zic] profile fetch disabled:", e.message);
      }
      // A slow second author must not hold the first result off screen.
      resolveVisible(key);
      if (!graphqlBroken) await new Promise((r) => setTimeout(r, 350));
    }
    fetching = false;
    // Whatever is still unresolved goes with what we have (affiliation/name only).
    for (const handle of fetchQueue.splice(0)) resolveVisible(lower(handle));
  }

  // ------------------------------------------------------------ badges

  // Accounts the profile points at: "@getsentry" in a bio, or the affiliation
  // badge's account. Their website is usually the employer's real domain.
  function linkedHandles(profile) {
    const hs = [...(profile.bio || "").matchAll(/@([A-Za-z0-9_]{2,15})/g)].map((m) => m[1]);
    if (profile.affiliation?.handle) hs.unshift(profile.affiliation.handle);
    return [...new Set(hs.map(lower))].filter((h) => h !== lower(profile.handle)).slice(0, 3);
  }

  async function withLinked(profile) {
    const linked = {};
    for (const h of linkedHandles(profile)) {
      let p = profiles.get(h);
      if (!p?.complete && !graphqlBroken) {
        try {
          p = await fetchProfile(h);
          if (p) remember(p);
        } catch {
          // Lookups unavailable; use what we have.
        }
      }
      if (p) linked[h] = { name: p.name, website: p.website, verifiedType: p.verifiedType, bio: (p.bio || "").slice(0, 160) };
    }
    return Object.keys(linked).length ? { ...profile, linked } : profile;
  }

  async function size(profile, opts = {}) {
    if (!profile?.handle || !canLookUp()) return;
    const key = lower(profile.handle);
    checking.delete(key);
    if (!opts.force && results.get(key)?.status === "pending") return;
    const pending = { status: "pending", mode: settings.mode };
    const evidence = model.profileEvidence(profile);
    results.set(key, pending);
    personAsked.delete(key);
    paint(key);
    if (!demo) profile = await withLinked(profile);
    if (dead || results.get(key) !== pending) return;
    const r = await send({ type: "size", profile, force: opts.force });
    if (dead || results.get(key) !== pending) return;
    if (evidence !== model.profileEvidence(profiles.get(key))) return size(profiles.get(key), { force: true });
    if (r?.mode && r.mode !== settings.mode) {
      results.delete(key);
      paint(key);
      return;
    }
    results.set(key, r?.status ? r : { status: "error", error: r?.error || "Couldn’t reach LinkedX. Try again." });
    paint(key);
  }

  function shortName(n) {
    return String(n).replace(/,?\s+(inc|llc|ltd|limited|corp|corporation|gmbh|plc|co|s\.?a|ag|bv|pty)\.?$/i, "").trim();
  }
  function badgeText(r) {
    if (model.uncertainty(r)) return "Check match";
    if (model.identified(r)) {
      const b = r.badge;
      return [b.tierLabel, b.tier && b.tier !== "solo" && b.employeesLabel, b.kind !== "Operator" && b.kind].filter(Boolean).join(" · ");
    }
    return { pending: "Checking…", anonymous: "No company", unmatched: "No match", unavailable: "Check access", error: "Retry lookup",
      "needs-approval": "Review allowance" }[r?.status] || "";
  }
  const control = (text, action, key, label) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = text;
    btn.dataset[action] = key;
    btn.setAttribute("aria-label", label);
    return btn;
  };
  function paintHeadline(key, r) {
    for (const el of headlines.get(key) || []) {
      if (!el.isConnected) continue;
      const focused = el.contains(document.activeElement) ? document.activeElement : null;
      const chip = el.querySelector(".lx-chip");
      el.replaceChildren();
      el.dataset.status = r?.status || "idle";
      const profile = profiles.get(key);
      const label = "View profile for " + (profile?.name || "@" + key);
      const line = document.createElement("span");
      line.className = "zic-hl-title";
      if (r?.status === "sized" && r.company?.name) {
        const c = r.company;
        const company = shortName(c.name);
        const uncertain = model.uncertainty(r);
        const title = r.person?.title;
        if (uncertain) {
          line.append(control("Possible employer · " + company, "person", key, "Possible employer " + c.name + ". Check employer for @" + key));
          line.classList.add("zic-possible");
          el.append(line);
        } else {
          const employer = document.createElement("span");
          employer.className = "zic-hl-employer";
          if (title) {
            line.append(control(title, "person", key, title + ". " + label), " ");
            employer.append("at ");
          }
          const link = control(company, "company", key, "View company " + c.name);
          link.title = c.name;
          employer.append(link);
          line.append(employer);
          el.append(line);
          const details = [
            c.employees > 0 && Number(c.employees).toLocaleString("en-US") + (Number(c.employees) === 1 ? " employee" : " employees"),
            c.industry || (r.badge.kind !== "Operator" && r.badge.kind),
            c.hq, r.badge.relevance === "match" && "My stage", r.badge.pastEmployer && "Past employer",
          ].filter(Boolean);
          if (details.length || !title) {
            const meta = control(details.join(" · ") || "View profile", "person", key, [...details, label].join(". "));
            meta.className = "zic-hl-meta";
            meta.title = details.join(" · ");
            el.append(meta);
          }
          if (r.personStatus === "error") el.append(r.retryAt > Date.now()
            ? control("ZoomInfo busy · Details", "person", key, "ZoomInfo is busy. " + label)
            : control("Retry title", "retry", key, "Retry title for @" + key));
        }
      } else if (r?.status === "error") {
        el.append(r.retryAt > Date.now() ? control("ZoomInfo busy · Details", "person", key, "ZoomInfo is busy. " + label)
          : control("Retry lookup", "retry", key, "Retry ZoomInfo lookup for @" + key));
      } else if (r && el.closest('[data-testid="UserName"]')) {
        // A quiet fallback on a full profile. Unmatched posts retain X's own handle.
        el.append(control(r.status === "pending" ? "Looking up company…" : "No employer confirmed", "person", key, label));
      }
      if (chip && model.identified(r)) el.append(chip);
      if (focused) {
        const selector = focused === chip ? ".lx-chip" : focused.classList.contains("zic-hl-meta") ? ".zic-hl-meta" :
          focused.dataset.company ? "[data-company]" : "[data-person]";
        el.querySelector(selector)?.focus({ preventScroll: true });
      }
    }
  }

  async function ensurePerson(key, r) {
    if (settings.skin === false || !model.identified(r) || r.person || r.personStatus || personAsked.has(key)) return;
    if (access?.titles === false) {
      r.personStatus = "unavailable";
      return;
    }
    personAsked.add(key);
    const full = await send({ type: "person", handle: profiles.get(key)?.handle || key });
    if (dead || results.get(key) !== r) return;
    results.set(key, { ...r, person: full?.person, personStatus: full?.personStatus || "error",
      personError: full?.personError || full?.error, retryAt: full?.retryAt });
    paint(key);
  }

  function paint(key) {
    const r = results.get(key);
    if (r?.company) r.badge = model.badgeFor(r.company, settings.me);
    paintHeadline(key, r);
    ensurePerson(key, r);
    notify();
    for (const el of waiting.get(key) || []) {
      if (!el.isConnected) continue;
      el.textContent = "";
      if (r?.status === "sized" && r.company?.name) {
        const name = document.createElement("span");
        name.className = "zic-name";
        name.textContent = shortName(r.company.name);
        el.append(name, " · " + badgeText(r));
      } else el.textContent = badgeText(r);
      el.className = "zic-badge zic-" + (r?.status || "idle");
      el.setAttribute("aria-label", "@" + key + " · " + (el.textContent || "Company lookup"));
      if (model.identified(r)) {
        el.classList.add("zic-tier-" + (r.badge.tier || "unknown"), "zic-rel-" + r.badge.relevance);
        if (r.badge.pastEmployer) el.classList.add("zic-past");
        el.title = [r.company.name, r.person?.title, r.company.provenance?.source, r.candidate?.source].filter(Boolean).join(" · ");
      } else el.title = model.uncertainty(r) || r?.error || "View lookup details";
      const article = el.closest("article");
      if (article) article.toggleAttribute("data-zic-faded",
        settings.skin === false && !!settings.fadeFar && model.identified(r) && r.badge.relevance === "far");
    }
  }

  function retry(key) {
    const r = results.get(key);
    personAsked.delete(key);
    if (r && r.personStatus === "error") {
      delete r.personStatus;
      delete r.personError;
      delete r.retryAt;
      return paint(key);
    }
    return size(profiles.get(key), { force: true });
  }

  function applyCompany(data) {
    if (!data?.company?.id || (!offline && settings.mode !== "live")) return;
    for (const [key, r] of results) {
      if (r.company?.id !== data.company.id || r.mode !== settings.mode) continue;
      r.company = { ...r.company, ...data.company, matchAmbiguous: r.company.matchAmbiguous, matchScore: r.company.matchScore };
      paint(key);
    }
  }

  function detach(header) {
    const key = header.getAttribute(BADGE_ATTR);
    if (!key) return;
    viewport.unobserve(header);
    for (const el of header.querySelectorAll(":scope > .zic-headline, :scope > .zic-badge")) {
      waiting.get(key)?.delete(el);
      headlines.get(key)?.delete(el);
      el.remove();
    }
    header.removeAttribute(BADGE_ATTR);
    const post = header.closest("article");
    for (const attr of ["data-lx-hidden", "data-lx-fit", "data-lx-wait", "data-lx-stop", "data-zic-faded", "data-zic-post"]) post?.removeAttribute(attr);
    notify();
  }
  function attach(header, head = readTweetHeader(header)) {
    if (!head) return detach(header);
    const key = lower(head.handle);
    // A virtual timeline can reinsert a detached post or clone one of its
    // headers. Retained attributes alone don't mean the controls are wired.
    if (header.getAttribute(BADGE_ATTR) === key &&
        headlines.get(key)?.has(header.querySelector(":scope > .zic-headline")) &&
        waiting.get(key)?.has(header.querySelector(":scope > .zic-badge"))) return;
    detach(header);
    header.setAttribute(BADGE_ATTR, key);
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "zic-badge zic-idle";
    badge.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      if (demo) return window.__zic.setSkin(true);
      if (results.get(key)?.status === "error") return retry(key);
      send({ type: "focus", handle: head.handle });
    });
    const headline = document.createElement("span");
    headline.className = "zic-headline";
    headline.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      const action = e.target.closest("button")?.dataset;
      if (action?.retry) return retry(key);
      if (action?.company) return window.__zic.openCompany?.(key);
      window.__zic.openPerson?.(key);
    });
    for (const node of [badge, headline]) node.addEventListener("keydown", e => e.stopPropagation());
    header.append(badge, headline);
    if (!waiting.has(key)) waiting.set(key, new Set());
    if (!headlines.has(key)) headlines.set(key, new Set());
    waiting.get(key).add(badge);
    headlines.get(key).add(headline);
    const post = header.closest("article");
    post?.removeAttribute("data-lx-hidden");
    post?.removeAttribute("data-lx-stop");
    post?.removeAttribute("data-zic-faded");
    post?.setAttribute("data-zic-post", "");
    remember(head, true);
    notify();
    if (results.has(key)) return paint(key);
    if (offline && demo) return size(profiles.get(key));
    if (canLookUp()) viewport.observe(header);
  }

  // Only look up authors that scroll into view.
  const viewport = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting || !e.target.isConnected || !canLookUp() || e.target.closest("[data-lx-stop], [data-lx-hidden]")) continue;
      viewport.unobserve(e.target);
      const key = e.target.getAttribute(BADGE_ATTR);
      if (!key || results.has(key) || checking.has(key)) continue;
      const p = profiles.get(key);
      if (p?.complete) size(p);
      else {
        checking.add(key);
        notify();
        setTimeout(() => {
          const q = profiles.get(key);
          if (!q || !needsProfile(key) || q.complete || graphqlBroken) return resolveVisible(key);
          if (!fetchQueue.includes(q.handle)) {
            fetchQueue.push(q.handle);
            drainQueue();
          }
        }, 1200);
      }
    }
  }, { rootMargin: "200px" });

  function scan(root = document) {
    if (dead) return;
    if (model.nativePage(location.pathname)) {
      if (lastPath !== location.pathname + location.search) {
        lastPath = location.pathname + location.search;
        notify();
      }
      return;
    }
    root.querySelectorAll('article [data-testid="User-Name"]').forEach(el => attach(el));
    for (const block of document.querySelectorAll('[data-testid="primaryColumn"], [data-testid="HoverCard"]')) {
      const name = block.querySelector('[data-testid="UserName"]');
      if (!name || name.closest("article")) continue;
      const profile = readProfileBlock(block);
      if (profile) {
        remember(profile, true);
        attach(name, profile);
      }
    }
    for (const map of [waiting, headlines]) {
      for (const [key, nodes] of map) {
        for (const node of nodes) {
          if (node.isConnected) continue;
          if (map === waiting && node.parentElement) viewport.unobserve(node.parentElement);
          nodes.delete(node);
          notify();
        }
        if (!nodes.size) map.delete(key);
      }
    }
    const column = document.querySelector('[data-testid="primaryColumn"]');
    if (lastPath !== location.pathname + location.search || column !== lastColumn || !document.querySelector(".zic-nav") ||
        (settings.skin !== false && isFeed() && column && !column.querySelector(".zic-compose"))) {
      lastColumn = column;
      lastPath = location.pathname + location.search;
      notify();
    }
  }
  let lastPath, lastColumn;

  // Demo page: profiles shipped as JSON stand in for X's API.
  const offline = chrome.runtime.id === "offline";
  const demo = (offline || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) && document.getElementById("zic-demo-profiles");
  const isFeed = () => !!(demo && offline) || model.isFeed(location.pathname);
  if (demo) {
    graphqlBroken = true;
    for (const p of JSON.parse(demo.textContent)) remember({ ...p, complete: true });
  }

  let scheduled = false;
  const mutations = new MutationObserver(() => {
    if (dead) return;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  });
  mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
  observers.push(mutations, viewport);

  const fromSettings = s => {
    const { skin, me, mode, icps, feedFilter, budget, setupDismissed, fadeFar } = s;
    return { skin: skin !== false, me: me || {}, mode: demo ? "sample" : mode,
      icps: icps || [], feedFilter: feedFilter || "all", budget, setupDismissed, fadeFar,
      lookupRevision: demo ? 0 : s.lookupRevision || 0 };
  };
  function updateSettings(s) {
    if (!s || s.error) return;
    const prev = settings;
    settings = fromSettings(s);
    if (model.sameProfiles(prev.icps, settings.icps)) settings.icps = prev.icps;
    applySkin();
    if (prev.mode !== settings.mode || prev.lookupRevision !== settings.lookupRevision) {
      access = null;
      resetResults();
    }
    else if (prev.skin !== settings.skin || prev.fadeFar !== settings.fadeFar ||
        JSON.stringify(prev.me) !== JSON.stringify(settings.me)) {
      for (const key of results.keys()) paint(key);
    }
    notify();
  }
  function resetResults() {
    const keys = [...results.keys()];
    results.clear();
    checking.clear();
    personAsked.clear();
    fetchQueue.length = 0;
    for (const key of keys) paint(key);
    for (const header of document.querySelectorAll("[data-zic]")) {
      if (canLookUp()) viewport.observe(header);
      else viewport.unobserve(header);
    }
    notify();
  }
  let accountCheck = 0;
  async function refreshAuth(refresh = false) {
    const request = ++accountCheck;
    // The offline file loads every fixture at once for reproducible previews.
    // A simulated sign-out would clear them and only recheck the viewport.
    if (demo) {
      connected = false;
      notify();
      return true;
    }
    const auth = await send({ type: "auth:status" });
    if (dead || request !== accountCheck) return;
    const next = !!(auth?.signedIn || auth?.pastedToken);
    if (!next || settings.mode !== "live") access = null;
    if (next !== connected) {
      connected = next;
      resetResults();
    }
    if (connected && settings.mode === "live") {
      const response = await send({ type: "research:warm", refresh });
      if (dead || request !== accountCheck) return;
      const previous = access;
      access = response?.access || { error: true, companies: false, titles: false };
      if (previous?.companies !== access.companies || previous?.titles !== access.titles) resetResults();
      if (access.error) {
        notify();
        return false;
      }
    }
    notify();
    return true;
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (dead || (area && area !== "local")) return;
    if (changes.settings) {
      const prev = changes.settings.oldValue;
      const next = changes.settings.newValue;
      updateSettings(next);
      if (prev?.token !== next?.token || prev?.mode !== next?.mode || prev?.lookupRevision !== next?.lookupRevision) refreshAuth();
    }
    if (changes.auth) refreshAuth();
    if (settings.mode !== "live" || !connected) return;
    for (const [id, { newValue: next }] of Object.entries(changes)) {
      if (id.startsWith("report:") && id.endsWith(":overview")) applyCompany(next);
      if (!id.startsWith("p:") || !next || next.mode !== settings.mode) continue;
      const key = id.slice(2);
      const r = results.get(key);
      // A pending request merges the overview cache before replying. For a
      // panel-initiated title lookup, merge just the person to retain that data.
      if (!r || r.status === "pending" || next.at < r.at) continue;
      if (r.at === next.at) {
        if (!next.personStatus || r.personStatus === next.personStatus) continue;
        Object.assign(r, { person: next.person, personStatus: next.personStatus, personError: next.personError, retryAt: next.retryAt });
      } else {
        results.set(key, next);
        personAsked.delete(key);
      }
      paint(key);
    }
  });
  async function save(patch, expectedIcps) {
    const s = await send({ type: "settings:set", patch, ...(patch.icps ? { expectedIcps } : {}) });
    if (s?.conflict) {
      updateSettings(s.current);
      return false;
    }
    if (!s || s.error) return false;
    updateSettings(s);
    return true;
  }

  // skin.js renders the frame and drawer from this tab's results.
  window.__zic = {
    results, profiles, checking, isFeed, applySkin, offline, send, shortName, paint, retry, applyCompany, save, demo: !!demo, refreshAuth, canLookUp,
    canResearch(r) {
      return !!r?.company?.id && model.identified(r) && canLookUp() &&
        (offline ? r.mode === "sample" : !demo && r.mode === "live");
    },
    get connected() { return connected; },
    get access() { return access; },
    get dead() { return dead; },
    get settings() { return settings; },
    onChange(fn) { listeners.add(fn); },
    setSkin(on) { return save({ skin: on }); },
  };
  const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
  scheme?.addEventListener("change", applySkin);
  const theme = new MutationObserver(applySkin);
  theme.observe(document.body, { attributes: true, attributeFilter: ["style"] });
  observers.push(theme);
  applySkin();
  send({ type: "settings:get" }).then(s => {
    if (dead) return;
    updateSettings(s);
    scan();
    refreshAuth();
  });
})();
