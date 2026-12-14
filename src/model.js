// Shared by the isolated-world scripts, service worker and side panel.
// MV3 manifest content scripts are classic scripts, so expose one frozen API.
(() => {
  const TIERS = Object.freeze([
    { id: "solo", label: "1–9 employees", min: 1, max: 9 },
    { id: "startup", label: "Startup", min: 10, max: 199 },
    { id: "midmarket", label: "Mid-market", min: 200, max: 1999 },
    { id: "enterprise", label: "Enterprise", min: 2000, max: Infinity },
  ].map(Object.freeze));

  function tierFor(employees) {
    const n = Number(employees);
    return Number.isSafeInteger(n) ? TIERS.find(t => n >= t.min && n <= t.max) ?? null : null;
  }
  function rangeText(tier) {
    const min = tier.min.toLocaleString("en-US");
    return (tier.max === Infinity ? min + "+" : min + "–" + tier.max.toLocaleString("en-US")) + " employees";
  }

  const KIND_RULES = [
    { kind: "Agency", re: /\b(agency|agencies|advertising|marketing services|public relations|consulting|consultancy|staffing|recruit|outsourc|creative services|lead generation services)\b/i },
    { kind: "Investor", re: /\b(venture capital|private equity|investment (firm|management)|angel)\b/i },
    { kind: "Media", re: /\b(media|publishing|newspaper|podcast|broadcast)\b/i },
  ];

  function kindFor(company) {
    if (company.kind) return company.kind; // from ZoomInfo's own industry filter
    const text = [company.industry, ...(company.subIndustries || []), company.description].filter(Boolean).join(" ");
    for (const r of KIND_RULES) if (r.re.test(text)) return r.kind;
    return "Operator";
  }

  function compactCount(n) {
    if (n == null || n < 1) return "?";
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
    return String(n);
  }

  function compactMoney(usd) {
    if (usd == null) return null;
    if (usd >= 1e9) return `$${(usd / 1e9).toFixed(1)}B`;
    if (usd >= 1e6) return `$${+(usd / 1e6).toFixed(1)}M`;
    if (usd >= 1e3) return `$${Math.round(usd / 1e3)}k`;
    return `$${usd}`;
  }

  /**
   * Distance between the author's tier/kind and the reader's.
   * 'match' = same tier and kind, 'near' = one tier off, 'far' = otherwise.
   */
  function relevance(tierId, kind, me) {
    if (!tierId || !me?.tier) return "unknown";
    const a = TIERS.findIndex((t) => t.id === tierId);
    const b = TIERS.findIndex((t) => t.id === me.tier);
    if (a < 0 || b < 0) return "unknown";
    const gap = Math.abs(a - b);
    const kindOk = !me.kind || me.kind === kind;
    if (gap === 0 && kindOk) return "match";
    if (gap <= 1) return "near";
    return "far";
  }

  function badgeFor(company, me) {
    const tier = tierFor(company.employees);
    const kind = kindFor(company);
    return {
      tier: tier?.id ?? null,
      tierLabel: tier?.label ?? "Unknown size",
      kind,
      employeesLabel: compactCount(company.employees),
      revenueLabel: compactMoney(company.revenueUsd),
      relevance: relevance(tier?.id, kind, me),
      pastEmployer: (me?.pastEmployers || []).some((p) => sameCompany(p, company)),
    };
  }

  function norm(s) {
    return String(s || "").toLowerCase().replace(/\b(inc|llc|ltd|corp|corporation|co|gmbh)\b\.?/g, "").replace(/[^a-z0-9]/g, "");
  }

  function sameCompany(entry, company) {
    const e = norm(String(entry).replace(/^https?:\/\/(www\.)?/i, "").split("/")[0]);
    if (!e) return false;
    return e === norm(company.name) || e === norm(company.domain) || e === norm(String(company.domain || "").split(".")[0]);
  }

  // Keep guesses visible for inspection without counting them as employers.
  function uncertainty(r) {
    if (!r?.company) return "";
    if (r.company.matchAmbiguous) return "Several companies share this name";
    if (/\bpast\b/i.test(r.candidate?.source)) return "Only a former employer is mentioned";
    if (r.candidate?.kind === "person" && r.candidate.confidence < 0.8) return "Only the name and role agree";
    if (r.candidate?.confidence < 0.6) return "The profile mentions this company without a clear role";
    return "";
  }
  const identified = r => r?.status === "sized" && !!r.company && !uncertainty(r);
  function companyKey(c) {
    if (!c) return "";
    if (c.id) return "id:" + c.id;
    if (c.domain) return "domain:" + c.domain.toLowerCase();
    return "";
  }
  // Chrome can return the same saved profile with keys in a different order.
  // The user's profile order and individual form values still matter.
  function sameProfiles(a, b) {
    return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((profile, i) => {
      const other = b[i];
      if (!profile || !other) return false;
      const keys = Object.keys(profile);
      return keys.length === Object.keys(other).length && keys.every(key =>
        Object.hasOwn(other, key) && profile[key] === other[key]);
    }));
  }
  const normalize = s => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const includesPhrase = (value, query) => !!query && (" " + value + " ").includes(" " + query + " ");

  // Ignore post counts, avatars and other changes that don't affect resolution.
  // Preserve punctuation in bios (especially @mentions and domain names).
  function profileEvidence(p = {}) {
    const clean = value => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
    return JSON.stringify([!!p.complete, clean(p.name), clean(p.bio), clean(p.website),
      clean(p.verifiedType), clean(p.affiliation?.handle), clean(p.affiliation?.name)]);
  }

  function statedRole(value) {
    // Match actual roles, excluding prior roles and executives someone supports.
    const role = String(value ?? "")
      .replace(/\bC\.(\w)\.O\.?/gi, "C$1O")
      .replace(/\b(?:ex[-\s]+|former(?:ly)?\s+|previous(?:ly)?\s+|retired\s+|not\s+)[^|;/]*/gi, " ")
      .replace(/\b(assistant|advis[oe]r|consultant|aide|partner|chief of staff|secretary|support|coach|liaison|reporting)(?:\s+(?:to|of|for|supporting)\b|\s*[,:–—-])[^|;/]*/gi, "$1 ")
      .replace(/\b(?:office|team|assistant|advis[oe]r|staff)\s+of\b[^|;/&]*/gi, " ")
      .replace(/\b(?:co[- ]?)?(?:founder|c[a-z]{1,2}o|president|[es]?vp)(?:['’]?s)?\s+(assistant|associate|office|coach|advis[oe]r|support|secretary|recruiter|staff|community)\b/gi, "$1")
      .replace(/\b(?:aspiring|future|would-be)\s+(?:co[- ]?)?(?:founder|c[a-z]{1,2}o|president|[es]?vp)\b/gi, " ");
    return normalize(role);
  }
  function currentTitle(value) {
    return statedRole(value)
      .replace(/\bco ?founder\b/g, "founder")
      .replace(/\b(?:senior |executive )?vice president\b|\b[es]vp\b/g, "vp")
      .replace(/\bchief executive(?: officer)?\b/g, "ceo")
      .replace(/\bchief (technical|technology|financial|marketing|revenue|operating|information|product|people|security|sales) officer\b/g,
        (_, f) => "c" + f[0] + "o");
  }

  const LEVELS = ["Executive", "VP", "Director", "Manager", "Individual contributor"];
  const executiveRole = /\b(?:founder|partner|owner|president|ceo|cto|cfo|cmo|cro|coo|cio|cpo|cso|cdo|cao|clo|cco|cho|cbo|ciso|chro|chief [a-z ]+ officer)\b/;
  function seniorities(title) {
    const role = currentTitle(title);
    if (!role) return [];
    const levels = [];
    const lead = role.replace(/\b(?:business|hr|talent|sales|channel|marketing|client) partner\b|\bpartner (?:marketing|sales|success|manager|development)\b|\b(?:product|process|budget|service) owner\b|\b(?:assistant|associate|deputy) (?:director|manager|president|vp)\b/g, "");
    if (executiveRole.test(lead)) levels.push("Executive");
    if (/\b(vp|head of)\b/.test(lead)) levels.push("VP");
    if (/\bdirector\b/.test(lead)) levels.push("Director");
    if (/\bmanager\b/.test(lead)) levels.push("Manager");
    return levels.length ? levels : ["Individual contributor"];
  }
  const nativePage = path => /^\/(?:login|logout|signup|account|oauth|intent|i\/(?:flow|oauth2|authorize))(?:\/|$)/.test(path);
  const isFeed = path => /^\/(?:home|search|explore|i\/lists|demo)(?:\/|$)/.test(path) && !path.includes("/status/");
  // Connection and search permissions are independent. Use the same recovery
  // language in the feed, account drawer, and Chrome side panel.
  function retryAdvice(retryAt) {
    const date = new Date(retryAt);
    if (!(date.getTime() > Date.now())) return "Try again in a moment.";
    const time = { hour: "numeric", minute: "2-digit", second: "2-digit" };
    if (date.toDateString() !== new Date().toDateString()) Object.assign(time, { month:"short", day:"numeric" });
    return "Try again after " + date.toLocaleString(undefined, time) + ".";
  }
  function searchAccess(access) {
    if (!access) return { label: "Checking…", title: "Checking ZoomInfo access", detail: "All posts are visible while we check which searches are available." };
    if (access.error === "auth") return { label: "Sign-in issue", title: "ZoomInfo couldn’t verify this sign-in", detail: "Sign out and reconnect in the LinkedX side panel. All posts are visible.", retry: true };
    if (access.error === "rate") return { label: "Busy", title: "ZoomInfo is busy", detail: "All posts are visible. " + retryAdvice(access.retryAt), retry: true };
    if (access.error) return { label: "Retry", title: "Couldn’t reach ZoomInfo", detail: "All posts are visible. Check your connection and try again.", retry: true };
    if (!access.companies) return { label: "Limited", title: "Company search unavailable", detail: "Free company search is unavailable on this account. All posts are visible.", retry: true };
    if (!access.titles) return { label: "Limited", title: "Limited ZoomInfo access", detail: "You can see companies. Free contact search is unavailable, so some job titles may be missing.", retry: true };
    return { label: "Connected", title: "Connected to ZoomInfo", detail: "LinkedX checks company details and job titles as authors come into view. These searches use no data credits." };
  }
  globalThis.LinkedXModel = Object.freeze({
    TIERS, tierFor, rangeText, badgeFor, kindFor, compactCount, compactMoney, relevance, sameCompany, uncertainty, identified, companyKey, normalize, includesPhrase,
    statedRole, currentTitle, LEVELS, seniorities, isFeed, nativePage, profileEvidence, searchAccess, sameProfiles, retryAdvice,
  });
})();
