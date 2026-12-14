// Optional X-only fallback. Kept out of the standalone sample and panel.
(() => {
  if (!["x.com", "twitter.com"].includes(location.hostname)) return;
  // X's web client fetches profiles with UserByScreenName. Its query id rotates,
  // so read it from the loaded bundle; required feature flags are learned from
  // the 400 response. Failures fall back to hover cards and profile pages.
  const BEARER =
    "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
  let queryId = null;
  let features = { hidden_profile_subscriptions_enabled: true, responsive_web_graphql_exclude_directive_enabled: true,
    verified_phone_label_enabled: false, responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    responsive_web_graphql_timeline_navigation_enabled: true };
  function learn(data) {
    if (data.op !== "UserByScreenName" || !/^[\w-]+$/.test(data.queryId || "")) return false;
    queryId = data.queryId;
    try {
      if (data.features) features = { ...features, ...JSON.parse(data.features) };
    } catch { /* keep current flags */ }
    return true;
  }

  let discovery;
  function findQueryId() {
    if (queryId) return queryId;
    discovery ??= discover(AbortSignal.timeout(4000)).finally(() => { discovery = null; });
    return discovery;
  }
  async function discover(signal) {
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
      if (queryId) return queryId;
      const js = await (await fetch(src, { signal })).text().catch(() => "");
      const m = /queryId:\s*"([^"]+)",\s*operationName:\s*"UserByScreenName"/.exec(js) ||
        /"([\w-]{20,})",\s*"UserByScreenName"/.exec(js);
      if (m) return (queryId = m[1]);
    }
    throw new Error("UserByScreenName query id not found");
  }

  async function fetchProfile(handle) {
    const id = await findQueryId();
    const signal = AbortSignal.timeout(5000);
    const ct0 = /(?:^|; )ct0=([^;]+)/.exec(document.cookie)?.[1];
    for (let attempt = 0; attempt < 3; attempt++) {
      const params = new URLSearchParams({
        variables: JSON.stringify({ screen_name: handle, withSafetyModeUserFields: true }),
        features: JSON.stringify(features),
      });
      const res = await fetch(`/i/api/graphql/${id}/UserByScreenName?${params}`, {
        credentials: "include", signal,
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

  globalThis.LinkedXProfiles = Object.freeze({ learn, fetchProfile });
})();
