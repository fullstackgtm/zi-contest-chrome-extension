// Content script for x.com: puts a small company badge next to each post's
// author and reads profile details for the service worker to resolve.
// It never calls ZoomInfo itself; that goes through background.js -> zoominfo.js.

(() => {
  const BADGE_ATTR = "data-zic";
  const profiles = new Map(); // handle(lower) -> partial profile collected from the page
  const results = new Map(); // handle(lower) -> result from the service worker
  const waiting = new Map(); // handle(lower) -> Set<badge element>
  let settings = { fadeFar: false };

  // After the extension is reloaded or updated, this script keeps running in
  // already-open tabs but can't reach the extension any more ("Extension
  // context invalidated"). Then it stops quietly; refreshing the tab loads
  // the new version.
  let dead = false;
  const observers = [];
  function shutdown() {
    if (dead) return;
    dead = true;
    for (const o of observers) o.disconnect();
    console.debug("[zic] extension was reloaded; refresh this tab to get badges again.");
  }
  const send = (msg) => new Promise((resolve) => {
    if (dead || !chrome.runtime?.id) {
      shutdown();
      return resolve(null);
    }
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        // Reading lastError marks it handled (e.g. worker restarting).
        if (chrome.runtime.lastError) return resolve(null);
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
    const userName = root.querySelector('[data-testid="UserName"], [data-testid="User-Name"]');
    if (!userName) return null;
    const head = readTweetHeader(userName);
    if (!head) return null;
    const bio = root.querySelector('[data-testid="UserDescription"]')?.innerText || "";
    const urlEl = root.querySelector('[data-testid="UserUrl"]');
    const website = urlEl ? (urlEl.innerText || urlEl.textContent || "").trim() : "";
    return { ...head, bio, website, complete: true };
  }

  function remember(p) {
    if (!p?.handle) return;
    const key = lower(p.handle);
    const prev = profiles.get(key) || {};
    const merged = { ...prev, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) };
    profiles.set(key, merged);
    const r = results.get(key);
    // Re-resolve when we learned something new (a bio after only a name).
    // Authors without a result yet are sized when their badge scrolls into
    // view; the page hook reports whole timelines, most never seen.
    if (p.complete && r && !prev.complete && r.status !== "sized" && r.status !== "pending") size(merged, { force: true });
  }

  // ------------------------------------------------------------ X GraphQL

  // X's web client fetches profiles with UserByScreenName. Its query id rotates,
  // so read it from the loaded bundle; required feature flags are learned from
  // the 400 response. Failures fall back to hover cards and profile pages.
  const BEARER =
    "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
  let queryId = null;
  let features = { hidden_profile_subscriptions_enabled: true, responsive_web_graphql_exclude_directive_enabled: true,
    verified_phone_label_enabled: false, responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    responsive_web_graphql_timeline_navigation_enabled: true };
  let graphqlBroken = location.hostname !== "x.com" && location.hostname !== "twitter.com";
  const fetchQueue = [];
  let fetching = false;

  async function findQueryId() {
    if (queryId) return queryId;
    // X already called it on this page (hover card, profile visit)?
    for (const e of performance.getEntriesByType("resource")) {
      const m = /\/i\/api\/graphql\/([\w-]+)\/UserByScreenName\?/.exec(e.name);
      if (m) return (queryId = m[1]);
    }
    // Otherwise search X's scripts. X has moved bundles before (main.*.js →
    // x-web assets), so look at every script it loaded, not one file name.
    const srcs = [...new Set([
      ...[...document.querySelectorAll("script[src]")].map((s) => s.src),
      ...performance.getEntriesByType("resource").map((e) => e.name),
    ])].filter((s) => /^https:\/\/abs\.twimg\.com\/.*\.js(\?|$)/.test(s));
    for (const src of srcs.slice(0, 60)) {
      const js = await (await fetch(src)).text().catch(() => "");
      const m = /queryId:\s*"([^"]+)",\s*operationName:\s*"UserByScreenName"/.exec(js) ||
        /"([\w-]{20,})",\s*"UserByScreenName"/.exec(js);
      if (m) return (queryId = m[1]);
    }
    throw new Error("UserByScreenName query id not found");
  }

  // The page hook (page-hook.js) reports profiles from X's own API responses,
  // and how X calls UserByScreenName when it does.
  window.addEventListener("message", (e) => {
    if (dead || e.source !== window || e.data?.source !== "zic-page") return;
    if (e.data.kind === "query" && e.data.op === "UserByScreenName") {
      queryId = e.data.queryId;
      try {
        if (e.data.features) features = { ...features, ...JSON.parse(e.data.features) };
      } catch { /* keep ours */ }
      graphqlBroken = false;
    } else if (e.data.kind === "users") {
      for (const u of e.data.users) remember(u);
    }
  });

  async function fetchProfile(handle) {
    const id = await findQueryId();
    const ct0 = /(?:^|; )ct0=([^;]+)/.exec(document.cookie)?.[1];
    for (let attempt = 0; attempt < 3; attempt++) {
      const params = new URLSearchParams({
        variables: JSON.stringify({ screen_name: handle, withSafetyModeUserFields: true }),
        features: JSON.stringify(features),
      });
      const res = await fetch(`/i/api/graphql/${id}/UserByScreenName?${params}`, {
        credentials: "include",
        headers: { authorization: `Bearer ${decodeURIComponent(BEARER)}`, "x-csrf-token": ct0 || "",
          "x-twitter-active-user": "yes", "x-twitter-auth-type": "OAuth2Session" },
      });
      if (res.status === 400) {
        const missing = /cannot be null: ([\w, ]+)/.exec(await res.text())?.[1];
        if (!missing) break;
        for (const f of missing.split(",")) features[f.trim()] = true;
        continue;
      }
      if (!res.ok) throw new Error(`X GraphQL ${res.status}`);
      const u = (await res.json())?.data?.user?.result;
      if (!u) return null;
      const legacy = u.legacy || {};
      const label = u.affiliates_highlighted_label?.label;
      return {
        handle,
        name: u.core?.name || legacy.name,
        bio: u.profile_bio?.description || legacy.description || "",
        website: legacy.entities?.url?.urls?.[0]?.expanded_url || u.website?.url || "",
        location: u.location?.location || legacy.location || "",
        verifiedType: u.verification?.verified_type || legacy.verified_type || "",
        affiliation: label?.description
          ? { name: label.description, handle: /(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})/.exec(label.url?.url || "")?.[1] } : undefined,
        complete: true,
      };
    }
    throw new Error("X GraphQL feature negotiation failed");
  }

  async function drainQueue() {
    if (fetching) return;
    fetching = true;
    while (fetchQueue.length && !graphqlBroken) {
      const handle = fetchQueue.shift();
      if (profiles.get(lower(handle))?.complete) continue;
      try {
        const p = await fetchProfile(handle);
        if (p) remember(p);
      } catch (e) {
        graphqlBroken = true; // stop trying this page view; hover cards still work
        console.debug("[zic] profile fetch disabled:", e.message);
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    fetching = false;
    // Whatever is still unresolved goes with what we have (affiliation/name only).
    for (const [key, p] of profiles) if (!results.has(key) && waiting.has(key)) size(p);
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
          if (p) profiles.set(h, { ...profiles.get(h), ...p });
        } catch {
          // Lookups unavailable; use what we have.
        }
      }
      if (p) linked[h] = { name: p.name, website: p.website, verifiedType: p.verifiedType, bio: (p.bio || "").slice(0, 160) };
    }
    return Object.keys(linked).length ? { ...profile, linked } : profile;
  }

  async function size(profile, opts = {}) {
    const key = lower(profile.handle);
    if (!opts.force && results.get(key)?.status === "pending") return;
    results.set(key, { status: "pending" });
    paint(key);
    profile = await withLinked(profile);
    if (dead) return;
    const r = await send({ type: "size", profile, force: opts.force });
    if (dead) return;
    results.set(key, r || { status: "error", error: "no response" });
    paint(key);
  }

  function badgeText(r) {
    switch (r?.status) {
      case "sized": {
        const b = r.badge;
        const kind = b.kind !== "Operator" ? ` · ${b.kind}` : "";
        return `${b.tierLabel} · ${b.employeesLabel}${kind}`;
      }
      case "pending": return "sizing…";
      case "anonymous": return "no company";
      case "unmatched": return "not found";
      case "needs-approval": return "approve lookups";
      case "error": return "error";
      default: return "·";
    }
  }

  // "Functional Software, Inc." -> "Functional Software"; CSS truncates the rest.
  function shortName(n) {
    return String(n).replace(/,?\s+(inc|llc|ltd|limited|corp|corporation|gmbh|plc|co|s\.?a|ag|bv|pty)\.?$/i, "").trim();
  }

  function paint(key) {
    const r = results.get(key);
    for (const el of waiting.get(key) || []) {
      if (!el.isConnected) continue;
      el.textContent = "";
      if (r?.status === "sized" && r.company?.name) {
        // Company name first, then size: "Raindrop · Startup · 20".
        const name = document.createElement("span");
        name.className = "zic-name";
        name.textContent = shortName(r.company.name);
        el.append(name, document.createTextNode(` · ${badgeText(r)}`));
      } else {
        el.textContent = badgeText(r);
      }
      el.className = "zic-badge";
      el.classList.add(`zic-${r?.status || "idle"}`);
      if (r?.status === "sized") {
        el.classList.add(`zic-tier-${r.badge.tier || "unknown"}`, `zic-rel-${r.badge.relevance}`);
        if (r.badge.pastEmployer) el.classList.add("zic-past");
        el.title = `${r.company.name}${r.company.industry ? " · " + r.company.industry : ""}\n` +
          (r.person?.title ? `${r.person.name || ""}: ${r.person.title}\n` : "") +
          `Source: ${r.company.provenance.source}${r.company.provenance.tool ? " (" + r.company.provenance.tool + ")" : ""}\n` +
          `Matched via: ${r.candidate.source}\nClick for details`;
      } else {
        el.title = r?.error || "Click for details";
      }
      const article = el.closest("article");
      // A data attribute, not a class: X re-renders the article on hover and
      // resets its className, which wiped a class and un-faded the post.
      if (article) article.toggleAttribute("data-zic-faded", !!settings.fadeFar && r?.status === "sized" && r.badge.relevance === "far");
    }
  }

  function attach(userNameEl) {
    if (userNameEl.hasAttribute(BADGE_ATTR)) return;
    userNameEl.setAttribute(BADGE_ATTR, "1");
    const head = readTweetHeader(userNameEl);
    if (!head) return;
    const key = lower(head.handle);
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "zic-badge zic-idle";
    badge.textContent = "·";
    badge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      send({ type: "focus", handle: head.handle });
    });
    userNameEl.appendChild(badge);
    if (!waiting.has(key)) waiting.set(key, new Set());
    waiting.get(key).add(badge);
    remember(head);
    if (results.has(key)) return paint(key);
    viewport.observe(badge);
  }

  // Only look up authors that scroll into view.
  const viewport = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      viewport.unobserve(e.target);
      const key = [...waiting].find(([, set]) => set.has(e.target))?.[0];
      if (!key || results.has(key)) continue;
      const p = profiles.get(key);
      if (p?.complete) size(p);
      else {
        // Timeline data usually arrives before the post renders; if not, wait
        // briefly for the page hook, then fetch, then go with what we have.
        setTimeout(() => {
          const q = profiles.get(key);
          if (results.has(key)) return;
          if (q?.complete) size(q);
          else if (!graphqlBroken) {
            fetchQueue.push(q.handle);
            drainQueue();
          } else size(q);
        }, 1200);
      }
    }
  }, { rootMargin: "200px" });

  function scan(root = document) {
    root.querySelectorAll('article [data-testid="User-Name"]').forEach(attach);
    const header = document.querySelector('[data-testid="primaryColumn"] [data-testid="UserName"]')?.closest('[data-testid="primaryColumn"]');
    if (header) remember(readProfileBlock(header));
    document.querySelectorAll('[data-testid="HoverCard"]').forEach((card) => remember(readProfileBlock(card)));
  }

  // Demo page: profiles shipped as JSON stand in for X's API.
  const demo = document.getElementById("zic-demo-profiles");
  if (demo) {
    graphqlBroken = true;
    for (const p of JSON.parse(demo.textContent)) profiles.set(lower(p.handle), { ...p, complete: true });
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
  mutations.observe(document.body, { childList: true, subtree: true });
  observers.push(mutations, viewport);

  chrome.storage.onChanged.addListener((changes) => {
    if (dead) return;
    if (changes.settings) {
      const prev = settings;
      settings = changes.settings.newValue || settings;
      const meChanged = JSON.stringify(prev.me) !== JSON.stringify(settings.me) || prev.mode !== settings.mode;
      // Relevance (and in a mode switch, the data) changed: refresh every badge.
      for (const key of results.keys()) {
        if (meChanged) {
          const p = profiles.get(key);
          if (p) size(p);
        } else paint(key);
      }
    }
  });

  send({ type: "settings:get" }).then((s) => {
    if (s && !s.error) settings = s;
    scan();
  });
})();
