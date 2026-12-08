// Runs in x.com's own page (MAIN world) at document_start. X's web app
// already downloads every author's profile with each timeline page: bio,
// website, affiliation badge, verified-business flag. This hook reads those
// responses as they arrive and hands compact profiles to the content script,
// so the extension needs no extra X requests and no X query ids.
//
// It never changes requests or responses, only reads a clone.

(() => {
  if (window.__zicHook) return;
  window.__zicHook = true;
  const GRAPHQL = /\/i\/api\/graphql\/([\w-]+)\/(\w+)/;

  function post(data) {
    window.postMessage({ source: "zic-page", ...data }, location.origin);
  }

  function expand(text, urls) {
    let out = text || "";
    for (const u of urls || []) if (u.url && u.expanded_url) out = out.split(u.url).join(u.display_url || u.expanded_url);
    return out;
  }

  // Every {url: "https://t.co/…", expanded_url} pair anywhere in the user
  // object. X moves these around (legacy.entities, profile_bio.entities, …).
  function urlPairs(node, out = [], depth = 0) {
    if (!node || typeof node !== "object" || depth > 8) return out;
    if (Array.isArray(node)) {
      for (const n of node) urlPairs(n, out, depth + 1);
      return out;
    }
    if (typeof node.url === "string" && typeof node.expanded_url === "string") out.push(node);
    for (const k in node) {
      if (k === "user_results" || k === "tweet_results") continue; // other users
      const v = node[k];
      if (v && typeof v === "object") urlPairs(v, out, depth + 1);
    }
    return out;
  }

  // One X user object -> the profile shape resolve.js reads.
  function toProfile(u) {
    const legacy = u.legacy || {};
    const pairs = urlPairs(u);
    const unshort = (s) => {
      if (!s) return "";
      const hit = pairs.find((p) => p.url === s);
      return hit ? hit.expanded_url : s;
    };
    const handle = u.core?.screen_name || legacy.screen_name;
    if (!handle) return null;
    const label = u.affiliates_highlighted_label?.label;
    const affHandle = /(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})/.exec(label?.url?.url || "")?.[1];
    return {
      handle,
      name: u.core?.name || legacy.name || "",
      bio: expand(u.profile_bio?.description ?? legacy.description, pairs),
      website: legacy.entities?.url?.urls?.[0]?.expanded_url || unshort(u.website?.url) || unshort(legacy.url) || "",
      location: u.location?.location || legacy.location || "",
      verifiedType: u.verification?.verified_type || legacy.verified_type || u.verified_type || "",
      affiliation: label?.description ? { name: label.description, handle: affHandle } : undefined,
      complete: true,
    };
  }

  function collect(node, out, depth = 0) {
    if (!node || typeof node !== "object" || depth > 40 || out.size > 400) return;
    if (Array.isArray(node)) {
      for (const n of node) collect(n, out, depth + 1);
      return;
    }
    if (node.__typename === "User" && (node.legacy || node.core)) {
      const p = toProfile(node);
      if (p) out.set(p.handle.toLowerCase(), p);
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === "object") collect(v, out, depth + 1);
    }
  }

  function handle(url, text) {
    const m = GRAPHQL.exec(url);
    if (!m) return;
    // Remember how X calls UserByScreenName (query id + feature flags) so the
    // content script can look up accounts that weren't in any timeline.
    if (m[2] === "UserByScreenName") {
      try {
        const features = new URL(url, location.origin).searchParams.get("features");
        post({ kind: "query", op: m[2], queryId: m[1], features });
      } catch { /* ignore */ }
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    const users = new Map();
    collect(json, users);
    if (users.size) post({ kind: "users", users: [...users.values()] });
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url || String(args[0]);
      if (GRAPHQL.test(url)) res.clone().text().then((t) => handle(url, t), () => {});
    } catch { /* never break X */ }
    return res;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__zicUrl = String(url);
    return origOpen.call(this, method, url, ...rest);
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__zicUrl && GRAPHQL.test(this.__zicUrl)) {
      this.addEventListener("load", () => {
        try {
          if (this.responseType === "" || this.responseType === "text") handle(this.__zicUrl, this.responseText);
          else if (this.responseType === "json") handle(this.__zicUrl, JSON.stringify(this.response));
        } catch { /* never break X */ }
      });
    }
    return origSend.apply(this, args);
  };
})();
