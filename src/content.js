// Content script for x.com: puts a small company badge next to each post's
// author and reads profile details for the service worker to resolve.
// It never calls ZoomInfo itself; that goes through background.js -> zoominfo.js.

(() => {
  const BADGE_ATTR = "data-zic";
  const profiles = new Map(); // handle(lower) -> partial profile collected from the page
  const results = new Map(); // handle(lower) -> result from the service worker
  const waiting = new Map(); // handle(lower) -> Set<badge element>
  let settings = { fadeFar: false };

  const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r)));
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
    if (p.complete && (!r || (!prev.complete && r.status !== "sized"))) size(merged, { force: !!r });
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
    const srcs = [...document.querySelectorAll("script[src]")].map((s) => s.src).filter((s) => /\/main\.[\w]+\.js/.test(s));
    for (const src of srcs) {
      const js = await (await fetch(src)).text();
      const m = /queryId:"([^"]+)",operationName:"UserByScreenName"/.exec(js);
      if (m) return (queryId = m[1]);
    }
    throw new Error("UserByScreenName query id not found");
  }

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
      return {
        handle,
        name: u.core?.name || legacy.name,
        bio: u.profile_bio?.description || legacy.description || "",
        website: legacy.entities?.url?.urls?.[0]?.expanded_url || u.website?.url || "",
        affiliation: u.affiliates_highlighted_label?.label?.description
          ? { name: u.affiliates_highlighted_label.label.description } : undefined,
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

  async function size(profile, opts = {}) {
    const key = lower(profile.handle);
    if (!opts.force && results.get(key)?.status === "pending") return;
    results.set(key, { status: "pending" });
    paint(key);
    const r = await send({ type: "size", profile, force: opts.force });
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

  function paint(key) {
    const r = results.get(key);
    for (const el of waiting.get(key) || []) {
      if (!el.isConnected) continue;
      el.textContent = badgeText(r);
      el.className = "zic-badge";
      el.classList.add(`zic-${r?.status || "idle"}`);
      if (r?.status === "sized") {
        el.classList.add(`zic-tier-${r.badge.tier || "unknown"}`, `zic-rel-${r.badge.relevance}`);
        if (r.badge.pastEmployer) el.classList.add("zic-past");
        el.title = `${r.company.name}${r.company.industry ? " · " + r.company.industry : ""}\n` +
          `Source: ${r.company.provenance.source}${r.company.provenance.tool ? " (" + r.company.provenance.tool + ")" : ""}\n` +
          `Matched via: ${r.candidate.source}\nClick for details`;
      } else {
        el.title = r?.error || "Click for details";
      }
      const article = el.closest("article");
      if (article) article.classList.toggle("zic-faded", !!settings.fadeFar && r?.status === "sized" && r.badge.relevance === "far");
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
      else if (!graphqlBroken) {
        fetchQueue.push(p.handle);
        drainQueue();
      } else size(p);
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
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  }).observe(document.body, { childList: true, subtree: true });

  chrome.storage.onChanged.addListener((changes) => {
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
