// Rendering helpers shared by the feed frame and the detail drawer.
(() => {
  const model = globalThis.LinkedXModel;
  const fit = globalThis.LinkedXFit;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const plural = (n, single, many = single + "s") => n.toLocaleString("en-US") + " " + (n === 1 ? single : many);
  const search = q => "/search?f=live&q=" + encodeURIComponent(q);
  const icons = {
    home: '<path d="m3 10 9-8 9 8v11h-6v-7H9v7H3z"/>',
    people: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v2M16 3a4 4 0 0 1 0 8m2 3a6 6 0 0 1 4 6v1"/>',
    icp: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    hiring: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M8 7V3h8v4M2 12l9 2h2l9-2m-10 1v3"/>',
    messages: '<path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4v-5l-1-2V5a2 2 0 0 1 2-2ZM7 8h10M7 12h6"/>',
    bell: '<path d="M18 9a6 6 0 0 0-12 0c0 4-1 6-3 8h18c-2-2-3-4-3-8m-8 11a2.5 2.5 0 0 0 4 0"/>',
    search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    close: '<path d="M6 6l12 12M6 18 18 6"/>',
    back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
    external: '<path d="M9 4H4v16h16v-5M13 4h7v7m0-7-9 9"/>',
    edit: '<path d="m4 16 13-13 4 4L8 20l-5 1zM14 6l4 4"/>',
    add: '<path d="M12 4v16M4 12h16"/>',
    check: '<path d="m5 12 5 5L20 6"/>',
    saved: '<path d="M5 4q0-2 2-2h10q2 0 2 2v18l-7-5-7 5z"/>',
    company: '<path d="M3 21h18M5 21V3h10v18m0-13h4v13M9 7h2M9 11h2m-2 4h2"/>',
    person: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
    list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1"/>',
    more: '<path d="M5 12h.1M12 12h.1M19 12h.1" stroke-width="3.5"/>',
  };
  const icon = (name, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  const heading = (s, action = "") => `<div class="lx-heading"><h3>${esc(s)}</h3>${action}</div>`;
  const action = (attr, label) => `<button type="button" class="lx-link" ${attr}>${esc(label)}</button>`;
  const small = s => s ? `<small>${esc(s)}</small>` : "";
  const join = (...parts) => parts.filter(Boolean).join(" · ");
  const companySummary = c => join(c.industry, c.employees > 0 && plural(Number(c.employees), "employee"), c.hq);
  const displayRole = r => model.identified(r) ? [r.person?.title, r.company.name].filter(Boolean).join(" at ") : "";
  const status = r => {
    if (model.uncertainty(r)) return "Employer uncertain";
    if (r?.status === "error" || r?.personStatus === "error") return "Lookup failed";
    if (r?.status === "pending") return "Looking up company…";
    if (r?.status === "sized") return r.person?.title ? "" : "Title unavailable";
    return "No employer confirmed";
  };

  function myProfile() {
    const link = document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute("href");
    const account = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    return {
      href: /^\/[a-zA-Z0-9_]{1,15}$/.test(link || "") ? link : null,
      avatar: account?.querySelector("img")?.src,
      name: account?.querySelector("span")?.textContent.trim() || (link?.slice(1) || "You"),
    };
  }
  function avatar(name, url, size = 38) {
    const initials = String(name).split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
    return `<span aria-hidden="true" class="lx-avatar" style="--avatar:${size}px">${url ? `<img src="${esc(url)}" alt="">` : esc(initials)}</span>`;
  }

  function snapshot(zic, saved) {
    const profiles = zic.settings.icps;
    const state = fit.snapshot(zic.results, profiles);
    const active = profiles.filter(p => p.enabled);
    const companies = new Map();
    const stage = new Set();
    for (const key of state.resolved) {
      const r = zic.results.get(key);
      const id = model.companyKey(r.company) || "author:" + key;
      if (!companies.has(id)) companies.set(id, { key, r, people: [] });
      companies.get(id).people.push(key);
      if (r.badge?.relevance === "match") stage.add(key);
    }
    const entries = [...companies.values()];
    const posts = [];
    const photos = new Map();
    for (const post of document.querySelectorAll('article[data-zic-post]')) {
      if (post.parentElement.closest("article")) continue;
      const header = post.querySelector('[data-testid="User-Name"][data-zic]');
      const key = header?.dataset.zic;
      if (!key) continue;
      const photo = post.querySelector('[data-testid="Tweet-User-Avatar"] img')?.src;
      if (photo) photos.set(key, photo);
      posts.push({ key, post, header, r: zic.results.get(key) });
    }
    const result = key => {
      const r = zic.results.get(key);
      const prior = saved.get(key)?.result;
      if (r || !prior?.company || prior.mode !== zic.settings.mode ||
          (prior.lookupRevision || 0) !== zic.settings.lookupRevision || !zic.canLookUp()) return r;
      return { ...prior, status: "sized", badge: model.badgeFor(prior.company, zic.settings.me) };
    };
    const name = key => zic.profiles.get(key)?.name || saved.get(key)?.name || "@" + key;
    const filter = zic.settings.feedFilter;
    return { ...state, profiles, active, stage, entries, companies, posts, photos, filter, saved, name, result, me: myProfile() };
  }
  const focusables = "button, a[href], input, select, textarea, summary, [tabindex]";
  function bookmark(root) {
    const el = document.activeElement;
    if (!el || !root.contains(el)) return null;
    return { tag: el.localName, name: el.name, attrs: { ...el.dataset },
      choice: el.matches('input[type=radio], input[type=checkbox]') ? el.value : null,
      text: el.textContent, index: [...root.querySelectorAll(focusables)].indexOf(el),
      start: el.selectionStart, end: el.selectionEnd };
  }
  function restore(root, mark) {
    if (!mark) return false;
    const nodes = [...root.querySelectorAll(focusables)];
    const attributes = Object.entries(mark.attrs);
    const match = nodes.find(el => el.localName === mark.tag && (mark.choice == null || el.value === mark.choice) && (mark.name ? el.name === mark.name :
      attributes.length ? attributes.every(([k, v]) => el.dataset[k] === v) : el.textContent === mark.text));
    const target = match ?? nodes[mark.index];
    if (!target) return false;
    target.focus({ preventScroll: true });
    if (mark.start != null && target.setSelectionRange) target.setSelectionRange(mark.start, mark.end);
    return true;
  }
  const last = new WeakMap();
  // Do not replace focused controls (or reset scroll) when nothing changed.
  function render(root, html) {
    if (last.get(root) === html && (!html || root.childNodes.length)) return;
    const mark = bookmark(root);
    const top = root.scrollTop;
    last.set(root, html);
    root.innerHTML = html;
    restore(root, mark);
    root.scrollTop = top;
  }

  globalThis.LinkedXUI = Object.freeze({ esc, plural, search, icon, heading, action, small, join, companySummary,
    displayRole, status, myProfile, avatar, snapshot, bookmark, restore, render });
})();
