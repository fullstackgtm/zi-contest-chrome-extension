// An ICP is an AND of fields. Comma-separated alternatives within a field are OR.
(() => {
  const { TIERS, normalize, includesPhrase, statedRole, currentTitle, seniorities, uncertainty, identified } = globalThis.LinkedXModel;
  const templates = [
    { id: "founder", name: "Founders", titles: "Founder" },
    ...TIERS.slice(1).map(t => ({
      id: t.id, name: t.label, min: String(t.min), ...(Number.isFinite(t.max) ? { max: String(t.max) } : {}),
    })),
    { id: "sales", name: "Sales leaders", titles: "Sales, Revenue", level: "Executive, VP, Director" },
  ];
  const terms = s => String(s ?? "").split(",").map(t => t.trim()).filter(t => normalize(t));
  const provided = x => x != null && String(x).trim() !== "";
  const states = new Map(
    ("AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|" +
     "FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|" +
     "ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|" +
     "NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|" +
     "OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|" +
     "UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming").toLowerCase()
      .split("|").map(s => [s.slice(0, 2), s.slice(3)]),
  );
  function place(value) {
    const key = normalize(value);
    if (/^(?:us|u s|usa|u s a|united states of america)$/.test(key)) return "united states";
    if (/^(?:uk|u k|gb|gbr|great britain)$/.test(key)) return "united kingdom";
    return key;
  }
  function headquarters(c) {
    const structured = [c.city, c.state, c.country].some(Boolean);
    const parts = structured ? [c.city, c.state, c.country] : terms(c.hq);
    const country = structured ? c.country : parts.length >= 3 ? parts.at(-1) : "";
    // "CA" is California as a state and Canada in a structured country field.
    return parts.map((part, i) => {
      const key = place(part);
      if (part && part === country && key === "ca") return "canada";
      if (structured && i !== 1) return key;
      if (country && place(country) !== "united states") return key;
      return states.get(key) ?? key;
    }).filter(Boolean);
  }
  const placeQuery = value => states.get(place(value)) ?? place(value);

  const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  const numberText = n => amount.format(n);
  function describeRange(min, max, unit) {
    const value = n => unit === "M" ? "$" + numberText(n) + "M" : numberText(n);
    const range = !provided(min) ? "Up to " + value(max)
      : !provided(max) ? value(min) + "+"
      : +min === +max ? value(min) : value(min) + "–" + value(max);
    return unit === "M" ? range : range + (+max === 1 ? " employee" : " employees");
  }
  function criteria(p) {
    return [
      (provided(p.min) || provided(p.max)) && describeRange(p.min, p.max),
      (provided(p.revMin) || provided(p.revMax)) && describeRange(p.revMin, p.revMax, "M") + " revenue",
      p.industries, p.places, p.titles, p.level,
    ].filter(Boolean).join(" · ");
  }
  function validate(p) {
    if (!p.name?.trim()) return ["name", "Give this profile a name."];
    for (const [a, b, whole] of [["min", "max", true], ["revMin", "revMax", false]]) {
      for (const key of [a, b]) {
        if (!provided(p[key])) continue;
        const n = Number(p[key]);
        if (whole && (!Number.isSafeInteger(n) || n < 1)) return [key, "Use a whole number of employees, starting at 1."];
        if (!Number.isFinite(n * 1e6) || n < 0) return [key, "Enter a revenue of zero or more."];
      }
      if (provided(p[a]) && provided(p[b]) && +p[a] > +p[b]) return [b, "Maximum must be at least the minimum."];
    }
    if (![p.min, p.max, p.revMin, p.revMax].some(provided) &&
        ![p.industries, p.places, p.titles, p.level].some(s => terms(s).length)) {
      return ["titles", "Add at least one criterion to match authors."];
    }
    return null;
  }
  function evaluate(profile, r) {
    const c = r?.company ?? {};
    const title = r?.person?.title || "";
    const checks = [];
    function range(label, value, min, max, factor = 1) {
      if (!provided(min) && !provided(max)) return;
      const known = provided(value) && Number.isFinite(+value) && (factor !== 1 || value >= 1);
      const pass = (!provided(min) || value >= min * factor) && (!provided(max) || value <= max * factor);
      const actual = known ? (factor === 1 ? numberText(value) : "$" + numberText(value)) : "";
      checks.push([label, known ? pass : null, actual, describeRange(min, max, factor === 1 ? "" : "M")]);
    }
    function text(label, query, actual, match) {
      const alternatives = terms(query);
      if (alternatives.length) checks.push([label, actual ? alternatives.some(match) : null, actual, query]);
    }
    range("Employees", c.employees, profile.min, profile.max);
    range("Revenue", c.revenueUsd, profile.revMin, profile.revMax, 1e6);
    const industries = [...new Set([c.industry, ...(c.subIndustries || []), r?.badge?.kind !== "Operator" && r?.badge?.kind].filter(Boolean))];
    text("Industry", profile.industries, industries.join(", "), q => industries.some(x => includesPhrase(normalize(x), normalize(q))));
    const hq = headquarters(c);
    text("HQ", profile.places, c.hq || [c.city, c.state, c.country].filter(Boolean).join(", "), q => hq.includes(placeQuery(q)));
    const role = currentTitle(title);
    text("Role", profile.titles, title, q => {
      const term = currentTitle(q);
      if (!term) return false;
      if (term !== "president" && includesPhrase(statedRole(title), normalize(q))) return true;
      if (term === "revenue" && /\bcro\b/.test(role)) return true;
      return includesPhrase(role, term) || includesPhrase(role.replace(/\bvp of\b/g, "vp"), term.replace(/\bvp of\b/g, "vp"));
    });
    const levels = seniorities(title);
    text("Seniority", profile.level, levels.join(", "), q => levels.some(l => normalize(l) === normalize(q)));
    const hits = checks.filter(([, pass]) => pass).length;
    const missing = checks.filter(([, pass]) => pass == null).length;
    const reason = uncertainty(r);
    const score = checks.length && !reason && !missing && identified(r) ? Math.round(100 * hits / checks.length) : null;
    const fits = score === 100;
    return { checks, hits, missing, score, fits, reason, profile };
  }

  // The editor and saved profile must reach the same decision. For a miss,
  // distinguish a known conflict from an author we can't yet evaluate.
  function preview(results, profile) {
    const groups = { matched: [], checking: [], unknown: [], missed: [] };
    for (const [key, r] of results) {
      const row = evaluate(profile, r);
      const miss = identified(r) && row.checks.some(([, pass]) => pass === false);
      const lookingUp = r?.status === "pending" || (identified(r) && !r.personStatus && !r.person &&
        row.checks.some(([field, pass]) => pass == null && ["Role", "Seniority"].includes(field)));
      const group = row.fits ? "matched" : miss ? "missed" : lookingUp ? "checking" : "unknown";
      groups[group].push({ key, r, checks: row.checks });
    }
    return groups;
  }

  // Rerendering a tab with hundreds of authors should cost one evaluation per
  // changed result, not an evaluation of every profile on every scroll.
  const previous = new WeakMap();
  function evaluations(r, profiles) {
    if (!r) return profiles.map(p => evaluate(p, r));
    const last = previous.get(r);
    if (last?.profiles === profiles && last.company === r.company && last.person === r.person &&
        last.kind === r.badge?.kind && last.status === r.status) return last.checks;
    const checks = profiles.map(p => evaluate(p, r));
    previous.set(r, { profiles, checks, company: r.company, person: r.person, kind: r.badge?.kind, status: r.status });
    return checks;
  }

  function snapshot(results, profiles) {
    const groups = new Map(profiles.map(p => [p.id, []]));
    const matches = new Set(), resolved = new Set(), pending = new Set(), failed = new Set();
    const details = new Map();
    for (const [key, r] of results) {
      if (identified(r)) resolved.add(key);
      if (r?.status === "error" || r?.personStatus === "error") failed.add(key);
      if (!r || r.status === "pending" || (identified(r) && !r.person && !r.personStatus)) pending.add(key);
      const checks = evaluations(r, profiles);
      for (const { profile, fits } of checks) {
        if (!fits) continue;
        groups.get(profile.id).push(key);
        if (profile.enabled) matches.add(key);
      }
      details.set(key, checks.filter(x => x.profile.enabled));
    }
    return { groups, matches, details, resolved, pending, failed };
  }
  globalThis.LinkedXFit = Object.freeze({ templates, evaluate, criteria, validate, snapshot, preview });
})();
