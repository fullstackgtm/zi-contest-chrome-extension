// Drawer views are projections of the same snapshot used for feed filters.
// Keep navigation and async work in drawer.js so these templates stay pure.
globalThis.LinkedXViews = function (ctx) {
  const { zic, saved } = ctx;
  const model = globalThis.LinkedXModel;
  const fit = globalThis.LinkedXFit;
  const { esc, plural, search, icon, heading, action, avatar, small, join, companySummary, displayRole, status } = globalThis.LinkedXUI;
  const names = { people: "People", companies: "Companies", matches: "ICP matches", saved: "Saved" };
  const sources = { sample: "Sample data", live: "ZoomInfo" };
  const dates = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const date = at => at && Number.isFinite(+new Date(at)) ? dates.format(new Date(at)) : "";
  const outside = (href, title, primary = false) => `<a class="${primary ? "primary" : "lx-link"}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(title)}${icon("external", 14)}</a>`;
  const quiet = text => `<p class="zic-muted">${esc(text)}</p>`;
  const counts = n => plural(n, "match", "matches");
  const intro = text => `<p class="lx-intro">${esc(text)}</p>`;
  const button = (attr, text, primary = false) => `<button type="button" class="${primary ? "primary" : "lx-button"}" ${attr}>${esc(text)}</button>`;
  const empty = (title, desc, cta = "") => `<div class="lx-empty"><strong>${esc(title)}</strong>${quiet(desc)}${cta}</div>`;

  function personRow(key) {
    const s = ctx.state;
    const r = s.result(key);
    const label = displayRole(r) || (r ? status(r) : "");
    const name = s.name(key);
    const sub = [name !== "@" + key && "@" + key, label].filter(Boolean).join(" · ");
    return `<button type="button" class="zic-result" data-person="${esc(key)}">
      ${avatar(name, s.photos.get(key))}<span><strong>${esc(name)}</strong>${small(sub)}</span>${icon("next", 16)}</button>`;
  }
  function companyRow(key, r) {
    const c = r.company;
    return `<button type="button" class="zic-result" data-company="${esc(key)}">
      <span><strong>${esc(c.name)}</strong>${small(companySummary(c) || c.domain)}</span>${icon("next", 16)}</button>`;
  }
  function directory(page) {
    const s = ctx.state;
    const tab = page.tab;
    const query = page.queries[tab] || "";
    const totals = { people: zic.results.size, companies: s.entries.length, matches: s.matches.size, saved: saved.size };
    const tabs = Object.entries(names).map(([id, title]) => `<button data-view="${id}" aria-pressed="${tab === id}">${title} <span>${totals[id]}</span></button>`);
    const desc = tab === "saved" ? (zic.offline ? "Saved until you reload this sample." : "Stored in this browser. Company details only appear with the same data source.")
      : tab === "matches" ? "Authors in this tab who match an active profile. Each person appears once."
      : tab === "companies" ? "Confirmed employers found in this tab."
      : "Authors checked as you browse this tab, including those without a confirmed employer.";
    return `<div class="lx-tabs" role="group" aria-label="Browse">${tabs.join("")}</div>
      <section><label class="lx-search">${icon("search", 18)}<input type="search" data-query value="${esc(query)}" aria-label="Search ${names[tab]}" placeholder="Name, title, company or industry"></label>
      <p class="lx-caption">${esc(desc)}</p>
      <div class="zic-results">${directoryResults(page)}</div>
      ${tab === "people" && !zic.offline ? outside("/i/connect_people", "Discover people on X") : ""}</section>`;
  }
  function directoryResults(page) {
    const s = ctx.state;
    const { tab, queries } = page;
    const words = model.normalize(queries[tab]).split(" ").filter(Boolean);
    function matches(key) {
      const r = s.result(key);
      const c = r?.company;
      const haystack = model.normalize([s.name(key), key, displayRole(r), c?.industry, ...(c?.subIndustries || []),
        c?.domain, c?.hq, c?.name, r?.badge?.tierLabel, ...(s.details.get(key) || []).filter(x => x.fits).map(x => x.profile.name)].join(" "));
      return words.every(word => haystack.includes(word));
    }
    const people = tab === "saved" ? [...saved.keys()] : tab === "matches" ? [...s.matches] : [...zic.results.keys()];
    const rows = tab === "companies" ? s.entries.filter(e => e.people.some(matches)).map(e => companyRow(e.key, e.r))
      : people.filter(matches).map(personRow);
    if (rows.length) return (words.length ? `<p class="lx-caption" role="status">${plural(rows.length, "result")}</p>` : "") + rows.join("");
    if (words.length) return empty("No matches for “" + queries[tab].trim() + "”", "Try another name or a shorter term.", action("data-clear-search", "Clear search"));
    if (tab === "saved") return empty("No saved people", "Open a person’s profile and select Save person to find them here.", action('data-view="people"', "Browse people"));
    if (!zic.canLookUp()) {
      const state = zic.connected && zic.settings.mode === "live" && model.searchAccess(zic.access);
      return empty(state?.title || (zic.connected ? "Lookups paused" : "Connect ZoomInfo"),
        state?.detail || "Start matching employers as you browse X.", action('data-view="account"', "ZoomInfo account"));
    }
    if (tab === "matches") return empty(s.active.length ? "No matches yet" : "No active profiles",
      s.active.length ? "Scroll to check more authors or change your criteria." : "Choose an ideal customer profile to see who matches.",
      action('data-view="icp"', s.profiles.length ? "Edit ICP" : "Set up ICP"));
    return empty(s.pending.size ? "Checking authors…" : "No " + names[tab].toLowerCase() + " yet", "Scroll through your feed to check more authors.", action("data-close", "Back to feed"));
  }

  function icp(page) {
    const s = ctx.state;
    if (!s.profiles.length || page.type === "templates") {
      return `<section class="lx-panel"><h3>Who do you want to find?</h3>
        ${intro("Choose a starting point for your ideal customer profile (ICP). You can change every field before saving.")}
        <div class="lx-templates">${fit.templates.map(p => `<button class="zic-result" data-template="${p.id}">
          <span><strong>${esc(p.name)}</strong>${small(fit.criteria(p))}</span>${icon("next", 16)}</button>`).join("")}</div>
        ${button('data-edit=""', "Create a custom profile", true)}
        ${quiet("Your criteria stay in this browser. LinkedX matches authors only when every field is confirmed.")}</section>`;
    }
    const groups = s.profiles.map(p => {
      const keys = s.groups.get(p.id);
      return `<div class="lx-profile">
        <div class="lx-line">
          <label><input type="checkbox" data-enable="${esc(p.id)}" ${p.enabled ? "checked" : ""}><strong>${esc(p.name)}</strong></label>
          <span>${counts(keys.length)}</span>${action('data-edit="' + esc(p.id) + '"', "Edit")}</div>
        ${small(fit.criteria(p))}
        ${p.enabled && keys.length ? `<div class="lx-groups">${keys.slice(0, page.expanded?.has(p.id) ? keys.length : 3).map(personRow).join("")}
          ${keys.length > 3 ? action('data-expand="' + esc(p.id) + '"', page.expanded?.has(p.id) ? "Show fewer" : "Show all " + keys.length) : ""}</div>` : ""}
      </div>`;
    }).join("");
    const guidance = !s.active.length ? (page.filterAfter ? "Enable a profile to show its matches in your feed." : "Enable a profile to highlight matching authors.") : !s.matches.size
      ? "No confirmed matches yet. Check more authors or adjust your criteria." : "Each author counts once, even if they match several profiles.";
    const filtering = s.filter === "icp";
    const toolbar = zic.isFeed() && zic.canLookUp() && (s.active.length || filtering)
      ? button('data-filter="' + (filtering ? "all" : "icp") + '"', filtering ? "Show all posts" : "Show matching posts", true) : "";
    return `<section class="lx-panel">
      ${heading(plural(s.matches.size, "matching author"), action('data-view="matches"', "View matches"))}
      ${quiet(guidance)}<div class="zic-options">${toolbar}${button('data-view="templates"', "New profile", !toolbar)}</div>
      <p class="lx-caption">Active profiles highlight authors who meet every criterion. Feed filters only affect timelines, searches and lists.</p>
      ${groups}</section>`;
  }

  function editor(page) {
    const p = page.draft;
    function input(key, label, hint, type = "text") {
      const numeric = type === "number";
      const attributes = numeric ? (key.startsWith("rev") ? 'min="0" step="any"' : 'min="1" step="1"') : 'maxlength="' + (key === "name" ? 52 : 160) + '"';
      return `<label>${label}<input name="${key}" type="${type}" ${attributes} ${key === "name" ? "required" : ""} placeholder="${hint}" value="${esc(p[key])}"></label>`;
    }
    const levels = String(p.level || "").split(",").map(v => v.trim()).filter(Boolean);
    const levelOptions = [...new Set([...model.LEVELS, ...levels])];
    const cta = page.filterAfter ? "Save and filter feed" : page.id ? "Save changes" : "Save profile";
    return `<form class="lx-editor" novalidate autocomplete="off">
      <section>
        ${input("name", "Profile name", "SaaS founders")}
        ${quiet("Use commas for alternatives. Leave other fields blank.")}
        ${input("titles", "Job titles or functions", "Founder, sales, marketing")}
        <fieldset><legend>Seniority</legend><div class="lx-levels">
          ${levelOptions.map(l => `<label><input type="checkbox" name="level" value="${esc(l)}" ${levels.includes(l) ? "checked" : ""}>${esc(l)}</label>`).join("")}
        </div></fieldset>
        ${input("industries", "Industry or business type", "Software, agency")}
        ${input("places", "Headquarters", "California, Seattle, Canada")}
        ${small("Use a city, US state or country. CA means California.")}
        <fieldset><legend>Employees</legend>
          <div class="lx-pair">${input("min", "Minimum", "1", "number")}${input("max", "Maximum", "Any", "number")}</div>
        </fieldset>
        <details class="lx-revenue" ${[p.revMin, p.revMax].some(x => x != null && x !== "") ? "open" : ""}>
          <summary>Annual revenue (millions of USD)</summary>
          <div class="lx-pair">${input("revMin", "Minimum", "0", "number")}${input("revMax", "Maximum", "Any", "number")}</div>
        </details>
        ${page.id ? action("data-remove", "Delete profile") : ""}
        <div class="lx-remove-confirm" hidden>${quiet("Delete this profile and its rules? Other profiles and saved people won’t change.")}
          ${button("data-delete", "Delete profile")}${action("data-keep", "Keep profile")}</div>
      </section>
      <div class="lx-draft" id="lx-draft" hidden></div>
      <footer><div class="lx-preview-line"><div role="status"><p data-preview></p><small data-preview-note></small></div>
        <button class="lx-link" data-preview-toggle type="button" aria-controls="lx-draft" hidden>Preview</button></div>
        <p role="alert" id="lx-editor-error"></p>
        <div class="zic-options"><button type="submit" class="primary">${cta}</button>${button("data-back", "Cancel")}</div>
      </footer></form>`;
  }

  function preview(p, expanded) {
    if (!fit.criteria(p)) return { text: "Add a criterion to preview matches." };
    if (!zic.results.size) return { text: "Matches will appear as you check authors." };
    const { matched, checking, unknown, missed } = fit.preview(zic.results, p);
    const total = counts(matched.length) + " among " + plural(zic.results.size, "author") + " in this tab";
    const note = join(checking.length && "Still checking " + checking.length, unknown.length && "Missing data for " + unknown.length);
    if (!expanded) return { text: total, note, available: true };
    const values = (checks, outcome) => checks.filter(([, pass]) => pass === outcome)
      .map(([field, , value]) => field === "Employees" ? value + (+value === 1 ? " employee" : " employees")
        : value || field).join(" · ");
    function group(label, rows, explain) {
      if (!rows.length) return "";
      const items = rows.map(({ key, r, checks }) => `<li><strong>${esc(ctx.state.name(key))}</strong>${small(explain(r, checks))}</li>`);
      return `<section>${heading(label + " (" + rows.length + ")")}<ul>${items.join("")}</ul></section>`;
    }
    const rules = [fit.criteria({ min: p.min, max: p.max, revMin: p.revMin, revMax: p.revMax }),
      p.titles && "Role · " + p.titles, p.level && "Seniority · " + p.level,
      p.industries && "Industry · " + p.industries, p.places && "Headquarters · " + p.places];
    const content = `<section><h3>${esc(p.name || "Draft profile")}</h3>${rules.filter(Boolean).map(small).join("")}</section>` +
      group("Matches", matched, (r, checks) => values(checks, true)) +
      group("Still checking", checking, r => model.identified(r) ? "Looking up job title…" : "Looking up employer…") +
      group("Not enough information", unknown, (r, checks) => {
        if (!model.identified(r)) return model.uncertainty(r) || status(r);
        const fields = checks.filter(([, pass]) => pass == null).map(([field]) =>
          ({ Employees: "employee count", Role: "job title", Seniority: "job title", HQ: "headquarters" })[field] || field.toLowerCase());
        return "Missing " + [...new Set(fields)].join(", ");
      }) +
      group("Doesn’t match", missed, (r, checks) => values(checks, false));
    return { text: total, note, content, available: true };
  }
  function stage(page) {
    const me = zic.settings.me;
    const choices = model.TIERS.map(t => {
      const label = t.label === model.rangeText(t) ? t.label : t.label + " · " + model.rangeText(t);
      return `<label><input type="radio" name="tier" value="${t.id}" ${t.id === me.tier ? "checked" : ""}>${label}</label>`;
    }).join("");
    const stageFields = `${intro("My stage finds people whose companies are about the same size as yours. It works independently of your ICP.")}
        <fieldset><legend>Your company size</legend>${choices}
          <label><input name="tier" type="radio" value="" ${!me.tier ? "checked" : ""}>Leave unset</label></fieldset>
        <label>Also match business type<select name="kind">
          <option value="">Any business type</option>
          ${["Operator", "Agency", "Investor", "Media"].map(k => `<option ${k === me.kind ? "selected" : ""}>${k}</option>`).join("")}</select></label>`;
    const pastFields = `<label>Past employers<textarea rows="3" name="past" placeholder="Acme, example.com">${esc((me.pastEmployers || []).join("\n"))}</textarea></label>
        ${small("Enter a company name or domain per line, or separate them with commas.")}`;
    return `<form class="lx-stage">
      <section>${page.filterAfter === "past" ? intro("See posts by people who work at companies you used to work for.") : stageFields}
        ${page.filterAfter === "stage" ? "" : pastFields}
        <p role="alert"></p></section>
      <footer><div class="zic-options"><button class="primary" type="submit">${page.filterAfter ? "Save and filter feed" : "Save changes"}</button>
        ${button("data-back", "Cancel")}</div></footer></form>`;
  }

  function evidence(r) {
    const s = ctx.state;
    const checks = s.active.map(p => fit.evaluate(p, r));
    const uncertain = model.uncertainty(r);
    if (!checks.length) return `<section>${heading("My ICP", action('data-view="icp"', "Set up ICP"))}${quiet("Choose the roles and companies you want to find.")}</section>`;
    const rows = checks.map(({ profile, checks, hits, fits, missing }) => {
      const outcome = uncertain ? "Employer uncertain" : fits ? "Matches" : missing && hits + missing === checks.length ?
        "Missing data" : "Doesn’t match";
      return `<div class="lx-proof"><div class="lx-proof-title"><strong>${esc(profile.name)}</strong>
        <span data-fits="${fits}">${outcome}</span></div>
        <ul>${checks.map(([field, pass, value, wanted]) => {
          const state = pass == null ? "Unknown" : pass ? "Met" : "Missed";
          return `<li><span><b>${field}</b> · ${esc(wanted)}${small(value ? "Found " + value : "No data available")}</span>
            <span data-pass="${pass}">${state}</span></li>`;
        }).join("")}</ul></div>`;
    }).join("");
    return `<section>${heading("How they match", action('data-view="icp"', "Edit ICP"))}
      ${uncertain ? quiet("These criteria describe a possible employer. This author doesn’t count as a match.") : ""}${rows}</section>`;
  }

  function currentPosts(key) {
    const found = new Map();
    for (const row of ctx.state.posts) {
      if (row.key !== key || found.size >= 3) continue;
      const text = row.post.querySelector('[data-testid="tweetText"]')?.textContent?.trim();
      const href = row.header.querySelector('a[href*="/status/"]')?.getAttribute("href");
      if (!text || !/^\/[a-z0-9_]{1,15}\/status\/\d+\/?$/i.test(href || "") || href.split("/")[1].toLowerCase() !== key) continue;
      const time = row.header.querySelector("time")?.textContent;
      found.set(href, `<a class="lx-post" href="${esc(href)}" target="_blank" rel="noopener noreferrer">
        ${time ? small(time) : ""}<span>${esc(text.slice(0, 260) + (text.length > 260 ? "…" : ""))}</span></a>`);
    }
    return found.size ? `<section>${heading("Posts in this feed")}${[...found.values()].join("")}</section>` : "";
  }
  function person(page) {
    const { key } = page;
    const s = ctx.state;
    const p = zic.profiles.get(key);
    const r = s.result(key);
    const c = r?.company;
    const reason = model.uncertainty(r);
    const snapshot = !zic.results.has(key);
    const caption = snapshot ? join("Saved in this browser", sources[r?.mode], date(r?.at)) :
      join(sources[r?.mode], r?.candidate?.source && "Matched via " + r.candidate.source, date(r?.at));
    const title = displayRole(r);
    const name = s.name(key);
    const fail = r?.status === "error" || r?.personStatus === "error";
    const source = snapshot ? "" : join(p?.location);
    const retry = !zic.offline && !snapshot && r?.status !== "pending" && zic.canLookUp()
      ? action('data-retry="' + esc(key) + '"', fail ? "Retry lookup" : "Check again") : "";
    const profileActions = `<div class="zic-options">${zic.offline ? button('data-show-post="' + esc(key) + '"', "Find in feed", true) : outside("/" + key, "View on X", true)}
        ${button('data-save="' + esc(key) + '"', saved.has(key) ? "Remove from saved" : "Save person")}</div>`;
    return `<section class="lx-identity">
      <div class="lx-identity-head">${avatar(name, s.photos.get(key), 64)}<div><h3 class="lx-name">${esc(name)}</h3>
        ${name !== "@" + key ? small(join("@" + key, source)) : ""}</div></div>
      ${title ? `<p class="lx-role">${esc(title)}</p>` : ""}
      ${profileActions}
      ${p?.bio ? `<p class="lx-bio">${esc(p.bio)}</p>` : ""}
      ${snapshot && !r ? quiet("Only the saved name is available with this data source.") : ""}
    </section>
    ${!snapshot || c ? `<section>${heading(reason ? "Possible employer" : "Company")}
      ${reason ? quiet(reason + ". This company is excluded from matching.") : ""}
      ${c ? companyRow(key, r) : quiet(status(r))}
      ${c && !reason && zic.access?.titles === false && !r.person?.title ? quiet("Free contact search isn’t available on this account.") : ""}
      ${c && !reason && zic.access?.titles !== false && !fail && !r.person?.title && r.personStatus === "not-found" ? quiet("No confirmed job title for this author.") : ""}
      ${fail ? quiet(r.retryAt > Date.now() ? "ZoomInfo is busy. " + model.retryAdvice(r.retryAt)
        : r?.personStatus === "error" ? "ZoomInfo couldn’t load the job title." : "ZoomInfo couldn’t complete this lookup.") : ""}
      ${caption ? small(caption) : ""}
      <div class="zic-options">${retry}${!snapshot && !zic.demo && r?.status !== "pending" ? action('data-detail="' + esc(key) + '"', "Lookup details") : ""}</div>
    </section>` : ""}
    ${c ? evidence(r) : ""}
    ${currentPosts(key)}
    ${zic.offline ? "" : `<section>${outside(search("from:" + key), "Recent posts on X")}</section>`}`;
  }

  const reports = {
    overview: ["Company details", "Industry, headquarters and company description"],
    leaders: ["Leadership", "Executives, VPs and directors"],
    news: ["Company news", "Recent announcements and scoops"],
    intent: ["Buying intent", "Topics showing buyer interest"],
    growth: ["Growth signals", "Hiring, revenue and employee trends"],
  };
  function costText(n) {
    return n == null ? "Cost unknown" : n === 0 ? "Free" : "Up to " + plural(n, "credit");
  }
  function research(page, r) {
    if (!zic.canResearch(r) || !zic.results.has(page.key)) return "";
    const state = page.research;
    const title = heading("Research with ZoomInfo") + (zic.offline ? quiet("Simulated reports and prices. This sample uses no credits.") : "");
    if (!state || state.pending) return `<section class="lx-research">${title}<p role="status">Checking available reports…</p></section>`;
    const items = Object.entries(reports).map(([kind, [name, summary]]) => {
      const option = state.options?.[kind];
      const data = state.results?.[kind];
      if (!option && !data) return "";
      const price = costText(option?.credits);
      const verb = data?.error ? "Retry" : option?.credits === 0 ? "View" : "Review";
      const uiLabel = esc(join(verb + " " + name, price));
      const rows = data?.rows || [];
      if (data?.pending) return `<div class="lx-report" role="status" data-loading="${kind}" tabindex="-1">${esc(name)} · Checking ZoomInfo…</div>`;
      if (data?.at) {
        const stamp = join(zic.offline ? "Sample report" : "ZoomInfo", date(data.at));
        const source = kind === "leaders" ? join(stamp, option?.pageSize ? "First page of up to " + option.pageSize + " contacts" : "First page of contacts") : stamp;
        const caption = data.company ? "Company details updated" : rows.length ? name : name + " · No results";
        return `<div class="lx-report" data-result="${kind}" tabindex="-1"><strong>${esc(caption)}</strong>${small(source)}
          ${rows.map(x => `<div class="lx-report-row"><b>${esc(x.name || x.title)}</b>${small(x.name ? x.title : x.detail)}</div>`).join("")}
          ${kind === "leaders" && !rows.length ? quiet("No matching leaders on this page. Other contacts may be available in ZoomInfo.") : ""}</div>`;
      }
      if (data?.unavailable) return "";
      const confirm = page.confirm === kind;
      const billing = zic.offline
        ? "This is a simulation. No request goes to ZoomInfo and no credits will be used."
        : option?.credits == null ? "ZoomInfo didn’t provide a price. This report may use data or AI credits. Check your plan before you run it."
          : "This lookup may use up to " + plural(option.credits, "ZoomInfo credit") + ".";
      const remaining = Math.max(0, (zic.settings.budget?.approved || 0) - (zic.settings.budget?.used || 0));
      const limit = !zic.offline && option?.credits !== 0 && (zic.settings.budget ? !remaining : data?.limit);
      return `<div class="lx-report">
        <div class="lx-report-heading"><span><strong>${name}</strong>${small(summary)}${small(price)}</span>
          ${!confirm && !limit ? button('data-report="' + kind + '" aria-label="' + uiLabel + '"', verb) : ""}
        </div>
        ${limit ? quiet("Research limit reached.") + action('data-panel="allowance"', "Review allowance") :
          confirm ? `<p id="lx-cost" tabindex="-1">${esc(billing)}${zic.offline ? "" : " " + plural(remaining, "request") + " left in your local allowance."}</p>
          <div class="zic-options">${button('data-run="' + kind + '" aria-describedby="lx-cost"', zic.offline ? "Run sample report" : "Run report", true)}${button("data-cancel-report", "Cancel")}</div>`
          : data?.error ? `<p role="alert">${esc(data.error)}</p>` : ""}</div>`;
    }).join("");
    const failure = state.error ? quiet(state.error) + action("data-check-tools", "Retry") : "";
    return `<section class="lx-research">${title}${items}${failure || (!items ? quiet("No company reports are available on this ZoomInfo account.") + action("data-check-tools", "Check again") : "")}</section>`;
  }

  function company(page) {
    const { key } = page;
    const s = ctx.state;
    const r = s.result(key);
    if (!r?.company || model.companyKey(r.company) !== page.companyId) {
      return `<section>${empty("Company changed", "Reopen the author’s profile to see their current employer.", action('data-person="' + esc(key) + '"', "View person"))}</section>`;
    }
    const c = r.company;
    const uncertain = model.uncertainty(r);
    const entry = s.companies.get(model.companyKey(c));
    const domain = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(c.domain) ? (zic.offline ? small(c.domain) : outside("https://" + c.domain, c.domain)) : "";
    const metrics = [
      ["Employees", c.employees > 0 ? Number(c.employees).toLocaleString("en-US") : "Unknown"],
      ["Revenue (USD)", r.badge?.revenueLabel || "Unknown"],
      ["Stage", r.badge?.tierLabel || "Unknown"],
      ["Headquarters", c.hq || "Unknown"],
    ];
    const people = entry?.people ?? [key];
    const headingText = entry ? "People in your feed" : zic.results.has(key) ? "Mentioned by" : "Saved person";
    return `<section class="lx-company"><h3 class="lx-name">${esc(c.name)}</h3>
      ${small(join(sources[r.mode], date(c.provenance?.at || r.at)))}
      ${uncertain ? quiet(uncertain + ". This employer is unconfirmed.") : ""}
      ${c.industry ? `<p>${esc(c.industry)}</p>` : ""}${domain}
      ${c.description ? `<p>${esc(String(c.description).slice(0, 900))}</p>` : ""}
      <dl class="lx-facts">${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>
      ${zic.offline ? "" : `<div class="zic-options">${outside(search('"' + c.name + '"'), "Mentions on X")}
        ${outside(search('"' + c.name + '" (hiring OR openings)'), "Hiring posts")}</div>`}
    </section>
    ${research(page, r)}
    <section>${heading(headingText)}${people.map(personRow).join("")}
      ${action('data-view="companies"', "All companies")}</section>`;
  }
  function hiring() {
    if (zic.offline) {
      const posts = ctx.state.posts.flatMap(({ key, post }) => {
        const text = post.querySelector('[data-testid="tweetText"]')?.textContent;
        if (!/\b(hiring|openings)\b/i.test(text || "")) return [];
        return [`<button class="zic-result" data-show-post="${esc(key)}">
          <span><strong>${esc(ctx.state.name(key))}</strong>${small(text)}</span>${icon("next", 16)}</button>`];
      });
      return `<section>${intro("Hiring posts from this sample feed. On X, you can search by role, location or company.")}
        ${posts.join("") || quiet("No hiring posts in the sample.")}</section>`;
    }
    const companies = ctx.state.entries.map(({ r }) =>
      `<a class="zic-result" href="${esc(search('"' + r.company.name + '" (hiring OR openings)'))}" target="_blank" rel="noopener noreferrer"><span><strong>${esc(r.company.name)}</strong></span>${icon("external", 15)}</a>`);
    return `<section>${intro("Search recent X posts for hiring announcements.")}
      <form class="zic-jobs">
        <label>Role or keyword<input name="role" placeholder="Product designer" required></label>
        <label>Location (optional)<input name="where" placeholder="Remote or city"></label>
        <button type="submit" class="primary">Search hiring posts on X</button>
      </form>
      ${outside("/i/jobs", "Open X Jobs")}</section>
      <section>${heading("Hiring posts by company")}${companies.join("") || quiet("Companies appear as you browse the feed.")}</section>`;
  }
  function account(page) {
    const { budget } = zic.settings;
    const connected = zic.canLookUp();
    const state = !zic.demo && zic.connected && zic.settings.mode === "live" && model.searchAccess(zic.access);
    const headline = zic.demo ? "Sample data" : state ? state.title : zic.connected ? "Lookups paused" : "Connect ZoomInfo";
    const body = zic.offline ? "This sample uses fictional profiles. No data leaves this page. Reload to reset your filters and saved people." :
      zic.demo ? "This demo uses fictional profiles and companies. It makes no ZoomInfo requests." :
      state ? state.detail : zic.connected ? "Resume lookups to see job titles and companies in your feed."
      : "Sign in with ZoomInfo to see real company details and job titles on X.";
    const login = state?.retry ? button("data-recheck", "Check again", true) : zic.demo || state ? "" : button("data-signin", ctx.signingIn ? "Connecting…" : zic.connected ? "Resume lookups" : "Sign in with ZoomInfo", true);
    const profile = zic.settings.icps.length ? "Manage my ICP" : "Set up my ICP";
    const example = zic.offline && ctx.state.entries[0];
    return `<section>${heading(headline)}<p>${esc(body)}</p>
      ${page.error ? `<p role="alert">${esc(page.error)}</p>` : ""}
      <div class="zic-options">${login}${!zic.demo ? button("data-panel", "Account settings") : ""}</div></section>
      ${!zic.demo && connected && budget ? `<section>${heading("Research allowance")}
        <p>${budget.used} of ${budget.approved} requests used.</p>
        ${quiet("This browser limit covers reports that can cost credits. It isn’t your ZoomInfo balance. You’ll review the cost before each request.")}
        ${action('data-panel="allowance"', "Review allowance")}</section>` : ""}
      ${example ? `<section>${heading("Try company research")}
        ${quiet("Open a company and choose Review to see the credit check. All reports here are fictional.")}
        ${companyRow(example.key, example.r)}</section>` : ""}
      <section>${heading("Your feed")}<div class="zic-options">${button('data-view="icp"', profile)}${button('data-view="stage"', "My stage")}</div></section>`;
  }
  function me() {
    const m = ctx.state.me;
    return `<section><div class="lx-identity-head">${avatar(m.name, m.avatar, 48)}<h3>${esc(m.name)}</h3></div>
      <div class="lx-menu">
        ${m.href && !zic.offline ? `<a href="${esc(m.href)}">My X profile</a><a href="${esc(m.href)}/following">Following</a><a href="${esc(m.href)}/followers">Followers</a>` : ""}
        <button data-view="stage">Edit my stage</button><button data-view="icp">My ICP</button>
        <button data-view="companies">Companies</button>
        <button data-view="saved">Saved people</button><button data-view="hiring">Hiring posts</button>
        <button data-view="account">${zic.offline ? "About this sample" : "ZoomInfo account"}</button></div></section>
      ${zic.offline ? "" : `<section>${heading("On X")}<div class="lx-menu">
        <a href="/explore">Explore and search</a><a href="${esc(document.querySelector(".zic-nav [data-messages]")?.getAttribute("href") || "/messages")}">Messages</a>
        <a href="/notifications">Notifications</a><a href="/i/bookmarks">Bookmarks</a>
        <a href="/i/lists">Lists</a><a href="/i/communities">Communities</a>
        <a href="/settings">X settings</a></div></section>`}
      <section>${button("data-off", "Turn off LinkedX")}
        ${quiet(zic.offline ? "Preview compact badges. Select LinkedX Off to restore the feed." :
          "Keep compact company badges on X. Select LinkedX Off or use the extension panel to turn the feed back on.")}</section>`;
  }
  const views = { directory, icp, templates: icp, editor, person, company, stage, hiring, me, account };
  const titles = { directory: "People and companies", icp: "My ICP", templates: "Choose a starting point", person: "Professional profile", company: "Company profile",
    stage: "My stage", hiring: "Hiring on X", me: "Me and more", account: "ZoomInfo" };
  return {
    directoryResults, preview, names, research,
    title: page => page.type === "editor" ? (page.id ? "Edit profile" : "New profile")
      : page.type === "stage" && page.filterAfter === "past" ? "Past employers" : titles[page.type],
    body: page => views[page.type](page),
  };
};
