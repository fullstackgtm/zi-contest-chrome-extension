// One native modal provides focus containment. Each entry owns its search,
// selected tab, scroll position and return focus, independent of live lookups.
globalThis.LinkedXDrawer = function (ctx) {
  const { zic } = ctx;
  const ui = globalThis.LinkedXUI;
  const fit = globalThis.LinkedXFit;
  const model = globalThis.LinkedXModel;
  const views = globalThis.LinkedXViews(ctx);
  const dialog = document.createElement("dialog");
  dialog.className = "zic-dialog";
  dialog.setAttribute("aria-labelledby", "zic-heading");
  dialog.innerHTML = `<header>
    <button type="button" data-back class="lx-icon" aria-label="Back">${ui.icon("back")}</button>
    <h2 id="zic-heading" tabindex="-1"></h2>
    <button type="button" data-close class="lx-icon" aria-label="Close">${ui.icon("close", 22)}</button>
    </header>
    <div class="lx-guard" hidden><p>Discard unsaved changes?</p><button data-continue>Keep editing</button><button data-discard>Discard</button></div>
    <p class="lx-message" role="status"></p>
    <div class="lx-body"></div>`;
  const $ = selector => dialog.querySelector(selector);
  const body = $(".lx-body");
  const heading = $("#zic-heading");
  const message = $(".lx-message");
  const guard = $(".lx-guard");
  const stack = [];
  const access = new Map();
  let origin, originRoot, originMark, current, dirty, nextAction, draftFocus;
  const tell = text => { message.textContent = text; };

  function close() {
    if (!dialog.open) return;
    dialog.close();
    ui.render(body, "");
    tell("");
    current = null;
    dirty = false;
    stack.length = 0;
    guard.hidden = true;
    if (origin?.isConnected) origin.focus({ preventScroll: true });
    else if (originRoot?.isConnected) ui.restore(originRoot, originMark);
    origin = originRoot = originMark = null;
  }
  function reset({ keepDraft = false } = {}) {
    access.clear();
    if (keepDraft && (current?.type === "editor" || current?.type === "stage")) {
      // A cache clear in another tab shouldn't cost the reader their edits.
      // Remove open company pages that still refer to the previous account.
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].type === "company" || stack[i].type === "person") stack.splice(i, 1);
      }
      $("header [data-back]").hidden = !stack.length;
      return;
    }
    close();
  }
  function guardExit(fn) {
    if (!dirty) return fn();
    if (guard.hidden) draftFocus = ui.bookmark(body);
    nextAction = fn;
    guard.hidden = false;
    $("[data-continue]").focus();
  }
  function back() {
    if (!stack.length) return close();
    current = stack.pop();
    enter(true);
  }
  function rememberPage() {
    current.scroll = body.scrollTop;
    current.mark = ui.bookmark(body);
    stack.push(current);
    if (stack.length > 24) stack.shift();
  }
  function open(type, opts = {}) {
    if (type === "templates") opts = { filterAfter: current?.filterAfter };
    if (Object.hasOwn(views.names, type)) {
      if (current?.type === "directory") {
        current.tab = type;
        enter();
        return;
      }
      opts = { tab: type, queries: {}, ...opts };
      type = "directory";
    }
    if (current) rememberPage();
    else {
      origin = document.activeElement;
      originRoot = origin?.closest(".zic-nav, .zic-left, .zic-right, .zic-compose, .zic-intro, [data-zic]");
      originMark = originRoot ? ui.bookmark(originRoot) : null;
    }
    current = { type, ...opts };
    if (type === "company") {
      const r = ctx.state.result(opts.key);
      current.companyId = model.companyKey(r?.company);
      if (zic.canResearch(r) && zic.results.has(opts.key)) {
        checkAccess(current);
      }
    }
    if (type === "icp") current.expanded = new Set();
    enter();
  }
  function enter(returning = false) {
    dirty = false;
    guard.hidden = true;
    tell("");
    const title = views.title(current);
    heading.textContent = title;
    $("header [data-back]").hidden = !stack.length;
    dialog.dataset.view = current.type;
    if (!dialog.isConnected) document.body.append(dialog);
    ui.render(body, views.body(current));
    if (!dialog.open) dialog.showModal();
    body.scrollTop = returning ? current.scroll || 0 : 0;
    if (current.type === "editor") updatePreview();
    if (returning && ui.restore(body, current.mark)) return;
    const target = $("[data-query], input[name=name], input[name=role]") ||
      (current.filterAfter === "past" && $("textarea[name=past]")) || heading;
    target.focus({ preventScroll: true });
  }
  function refresh() {
    if (!current || !dialog.open) return;
    if (current.type === "editor") return updatePreview();
    if (current.type === "stage" || current.type === "hiring") return;
    ui.render(body, views.body(current));
  }
  dialog.addEventListener("keydown", e => e.stopPropagation());
  dialog.addEventListener("cancel", e => {
    e.preventDefault();
    if (!guard.hidden) return $("[data-continue]").click();
    if (current?.preview) return togglePreview();
    if (current?.confirm) return cancelReport();
    guardExit(close);
  });
  dialog.addEventListener("click", e => {
    if (e.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) guardExit(close);
  });

  function formValues(form) {
    const data = new FormData(form);
    const out = Object.fromEntries([...data].map(([k, v]) => [k, String(v).trim()]));
    out.level = data.getAll("level").join(", ");
    return out;
  }
  function editorConflict(page) {
    if (!page.id) return "";
    const latest = ctx.state.profiles.find(p => p.id === page.id);
    if (!latest) return "deleted";
    // A toggle in another tab is independent of an edit to the criteria.
    return Object.keys({ ...latest, ...page.draft }).some(key =>
      key !== "enabled" && latest[key] !== page.draft[key]) ? "updated" : "";
  }
  function updatePreview() {
    const form = $(".lx-editor");
    if (!form) return;
    const conflict = editorConflict(current);
    if (conflict !== (current.conflict || "")) {
      current.conflict = conflict;
      tell(conflict ? "This profile was " + conflict + " in another tab. Save a copy to keep your edits." : "");
      form.querySelector('[type="submit"]').textContent = conflict ? "Save a copy" : current.filterAfter ? "Save and filter feed" : "Save changes";
      form.querySelector("[data-remove]").hidden = !!conflict;
      form.querySelector(".lx-remove-confirm").hidden = true;
    }
    const el = $("[data-preview]");
    const p = formValues(form);
    const invalid = fit.validate({ ...p, name: p.name || "Draft" });
    const preview = invalid && invalid[0] !== "titles" ? { text: invalid[1] } : views.preview(p, current.preview);
    const toggle = $("[data-preview-toggle]");
    toggle.hidden = !preview.available && !current.preview;
    if (current.preview) ui.render($("#lx-draft"), preview.content || "<section>" + ui.esc(preview.text) + "</section>");
    const summary = form.querySelector(".lx-revenue summary");
    if (summary) {
      const caption = fit.criteria({ revMin: p.revMin, revMax: p.revMax });
      const title = caption && !summary.parentElement.open ? "Annual revenue · " + caption.replace(/ revenue$/, "") : "Annual revenue (millions of USD)";
      if (title !== summary.textContent) summary.textContent = title;
    }
    if (el.textContent !== preview.text) el.textContent = preview.text;
    const note = $("[data-preview-note]");
    if (note.textContent !== (preview.note || "")) note.textContent = preview.note || "";
  }
  function togglePreview() {
    const preview = current.preview = !current.preview;
    if (preview) current.formScroll = body.scrollTop;
    // Keep the form mounted so even unsaved checkboxes, validation and
    // collapsed revenue fields survive a trip to the match preview.
    $(".lx-editor > section").hidden = preview;
    $("#lx-draft").hidden = !preview;
    heading.textContent = preview ? "Match preview" : views.title(current);
    $("[data-preview-toggle]").textContent = preview ? "Edit criteria" : "Preview";
    updatePreview();
    body.scrollTop = preview ? 0 : current.formScroll;
    const toggle = $("[data-preview-toggle]");
    (preview || toggle.hidden ? heading : toggle).focus({ preventScroll: true });
  }
  function edit(id, template) {
    const original = ctx.state.profiles.find(p => p.id === id);
    const draft = { ...(original || fit.templates.find(p => p.id === template)) };
    if (template && draft.name) {
      const used = new Set(ctx.state.profiles.map(p => model.normalize(p.name)));
      const base = draft.name;
      for (let i = 2; used.has(model.normalize(draft.name)); i++) draft.name = base + " " + i;
    }
    open("editor", { draft, id: original?.id, filterAfter: current?.filterAfter });
  }
  function fieldError(form, field, error) {
    if (current.preview) togglePreview();
    form.querySelector("[role=alert]").textContent = error;
    const input = form.elements.namedItem(field);
    const section = input?.closest?.("details");
    if (section) section.open = true;
    input?.setAttribute?.("aria-invalid", "true");
    if (form.matches(".lx-editor")) input?.setAttribute?.("aria-describedby", "lx-editor-error");
    input?.focus?.();
  }
  async function writeProfile(patch, success) {
    const page = current;
    if (!await ctx.save(patch)) return false;
    if (page !== current) return false;
    dirty = false;
    if (current?.type === "editor") {
      if (stack.at(-1)?.type === "templates") stack.pop();
      back();
    }
    tell(success);
    return true;
  }
  async function saveProfile(form) {
    const page = current;
    if (editorConflict(page) !== (page.conflict || "")) return updatePreview();
    const p = formValues(form);
    const invalid = [...form.querySelectorAll("input[type=number]")].find(el => el.validity.badInput);
    if (invalid) return fieldError(form, invalid.name, "Enter a number or leave this field blank.");
    const error = fit.validate(p);
    if (error) return fieldError(form, ...error);
    const profiles = ctx.state.profiles;
    const original = !page.conflict && profiles.find(x => x.id === page.id);
    const taken = name => profiles.some(x => x.id !== original?.id && model.normalize(x.name) === model.normalize(name));
    if (page.conflict && taken(p.name)) {
      const base = p.name.slice(0, 42).trim() + " copy";
      p.name = base;
      for (let i = 2; taken(p.name); i++) p.name = base + " " + i;
    }
    if (taken(p.name)) {
      return fieldError(form, "name", "Another profile uses this name. Choose a different one.");
    }
    const profile = { ...p, id: original?.id || crypto.randomUUID(), enabled: page.filterAfter || !original || !!original.enabled };
    const icps = original ? profiles.map(x => x.id === original.id ? profile : x) : [...profiles, profile];
    const ok = await writeProfile({ icps, ...(page.filterAfter ? { feedFilter: "icp" } : {}) }, "Profile saved.");
    if (ok && page.filterAfter) { close(); ctx.announce("Showing ICP matches."); }
  }
  async function saveStage(form) {
    const data = new FormData(form);
    const filter = current.filterAfter;
    const me = { ...zic.settings.me };
    if (data.has("past")) me.pastEmployers = [...new Set(data.get("past").split(/[\n,]+/).map(s => s.trim()).filter(Boolean))];
    if (data.has("tier")) {
      me.tier = data.get("tier");
      me.kind = data.get("kind");
    }
    if (filter === "stage" && !me.tier) return fieldError(form, "tier", "Choose your company size first.");
    if (filter === "past" && !me.pastEmployers.length) return fieldError(form, "past", "Enter at least one past employer.");
    if (!await ctx.save({ me, ...(filter ? { feedFilter: filter } : {}) })) return tell("Couldn’t save your changes.");
    dirty = false;
    if (filter) close();
    else back();
    const feedback = filter === "past" ? "Showing posts from past employers." : "Stage updated.";
    if (dialog.open) tell(feedback);
    else ctx.announce(feedback);
  }

  dialog.addEventListener("toggle", e => {
    if (e.target.matches(".lx-revenue")) updatePreview();
    if (e.target.matches(".lx-revenue[open]") && e.target.contains(document.activeElement)) {
      e.target.scrollIntoView?.({ block: "nearest" });
    }
  }, true);
  dialog.addEventListener("input", e => {
    if (e.target.matches("[data-query]")) {
      current.queries[current.tab] = e.target.value;
      ui.render($(".zic-results"), views.directoryResults(current));
    }
    if (e.target.closest(".lx-editor, .lx-stage")) {
      dirty = true;
      e.target.removeAttribute("aria-invalid");
      const error = body.querySelector("[role=alert]");
      if (error) error.textContent = "";
      if (current.type === "editor") updatePreview();
    }
  });
  dialog.addEventListener("change", async e => {
    if (!e.target.matches("[data-enable]")) return;
    const enabled = e.target.checked;
    const id = e.target.dataset.enable;
    e.target.disabled = true;
    const icps = ctx.state.profiles.map(p => p.id === id ? { ...p, enabled } : p);
    const resetFeed = ctx.state.filter === "icp" && !icps.some(p => p.enabled);
    const filter = enabled && current.filterAfter;
    const ok = await writeProfile({ icps, ...(resetFeed ? { feedFilter: "all" } : filter ? { feedFilter: "icp" } : {}) },
      resetFeed ? "No active profiles. Showing all posts." : enabled ? "Profile enabled." : "Profile disabled.");
    e.target.disabled = false;
    if (!ok) e.target.checked = !enabled;
    else if (filter) { close(); ctx.announce("Showing ICP matches."); }
  });
  dialog.addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      if (form.matches(".lx-editor")) await saveProfile(form);
      else if (form.matches(".lx-stage")) await saveStage(form);
      else if (form.matches(".zic-jobs")) {
        const fields = form.elements;
        const q = [fields.role.value.trim(), fields.where.value.trim(), "(hiring OR openings)"].filter(Boolean).join(" ");
        ctx.go(ui.search(q));
      }
    } finally { submit.disabled = false; }
  });
  async function checkAccess(page, force = false) {
    const r = ctx.state.result(page.key);
    if (!zic.canResearch(r) || model.companyKey(r.company) !== page.companyId) return;
    const id = String(r.company.id);
    const prev = access.get(id);
    if (prev && !force && (prev.pending || Date.now() - prev.at < 5 * 60_000)) {
      page.research = prev;
      return;
    }
    const state = { pending: true, options: {}, results: {}, at: Date.now() };
    access.set(id, state);
    page.research = state;
    const response = await zic.send({ type: "company:options", companyId: id, refresh: force });
    if (access.get(id) !== state) return;
    state.pending = false;
    state.error = !response || response.error ? (response?.retryAt ? "ZoomInfo is busy. " + model.retryAdvice(response.retryAt)
      : "Couldn’t check report access for this account.") : "";
    state.options = response?.options || {};
    state.results = { ...(response?.cached || {}), ...state.results };
    if (state.results.overview?.company) zic.applyCompany(state.results.overview);
    if (current?.research === state) refresh();
  }

  function cancelReport() {
    const kind = current.confirm;
    current.confirm = null;
    refresh();
    ($('[data-report="' + kind + '"]') || heading).focus();
  }
  function focusReport(kind) {
    const next = $('[data-result="' + kind + '"], [data-report="' + kind + '"]') || $('[data-panel="allowance"]') || heading;
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: "nearest" });
  }
  function reportChanged(id, value) {
    const [, companyId, kind] = id.split(":");
    const state = access.get(companyId);
    if (!state) return;
    if (value) state.results[kind] = value;
    else delete state.results[kind];
    if (current?.research !== state) return;
    // A storage change can arrive before the worker's reply or from a second
    // tab. Never move focus if the reader has moved on to another control.
    const active = document.activeElement;
    const keepFocus = active?.dataset?.loading === kind || active?.dataset?.result === kind ||
      (current.confirm === kind && active?.closest(".lx-report")?.querySelector("#lx-cost"));
    if (current.confirm === kind) current.confirm = null;
    refresh();
    if (keepFocus) focusReport(kind);
  }

  async function runReport(page, kind, approved = false) {
    const r = ctx.state.result(page.key);
    const state = page.research;
    const option = state?.options[kind];
    if (!option || !zic.canResearch(r) || model.companyKey(r.company) !== page.companyId ||
        state.results[kind]?.pending || state.results[kind]?.at) return;
    if (option.credits !== 0 && !approved) {
      page.confirm = kind;
      refresh();
      // Do not turn a repeated Enter press on Review into an approval.
      $("#lx-cost")?.focus();
      return;
    }
    if (approved && page.confirm !== kind) return;
    page.confirm = null;
    const companyId = String(r.company.id);
    state.results[kind] = { pending: true };
    tell("");
    refresh();
    $('[data-loading="' + kind + '"]')?.focus({ preventScroll: true });
    const data = await zic.send({ type: "company:report", kind, handle: page.key, companyId,
      ...(approved ? { approvedCost: option.credits } : {}) });
    if (access.get(companyId) !== state || !zic.canResearch(r)) return;
    if (data?.review) {
      if (current === page) tell("The price changed. Check the updated cost before continuing.");
      checkAccess(page, true);
      return refresh();
    }
    if (!data || data.error) {
      state.results[kind] = { limit: data?.limit, error: data?.retryAt ? "ZoomInfo is busy. " + model.retryAdvice(data.retryAt)
        : "Couldn’t load this report. Check ZoomInfo access or try again." };
    } else {
      state.results[kind] = data;
      if (data.company) zic.applyCompany(data);
    }
    const keepFocus = current === page && document.activeElement?.dataset?.loading === kind;
    ctx.refresh();
    if (current?.research === state) {
      if (data?.unavailable) tell("That report is no longer available on this account.");
      else if (data?.at) tell(data.company ? "Company details updated." : "Report ready.");
      if (keepFocus) focusReport(kind);
    }
  }

  dialog.addEventListener("click", async e => {
    const el = e.target.closest("button");
    if (!el || !current || (el.type === "submit" && el.form)) return;
    const d = el.dataset;
    if ("close" in d) return guardExit(close);
    if ("previewToggle" in d || ("back" in d && current.preview && el.closest("header"))) return togglePreview();
    if ("back" in d) return guardExit(back);
    if ("continue" in d) {
      guard.hidden = true;
      if (!ui.restore(body, draftFocus)) body.querySelector("input, textarea, select")?.focus();
      return;
    }
    if ("discard" in d) {
      guard.hidden = true;
      dirty = false;
      return nextAction?.();
    }
    if (d.view) return open(d.view);
    if (d.person) return open("person", { key: d.person });
    if (d.company) return open("company", { key: d.company });
    if (d.filter) return ctx.setFilter(d.filter);
    if ("clearSearch" in d) {
      const input = $("[data-query]");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      return;
    }
    if (d.save) {
      el.disabled = true;
      try {
        await ctx.savePerson(d.save);
        tell(ctx.saved.has(d.save) ? (zic.offline ? "Saved until this sample reloads." : "Saved in this browser.") : "Removed from saved people.");
      } catch { tell("Couldn’t change saved people. Try again."); }
      finally { el.disabled = false; }
      return;
    }
    if (d.retry) {
      zic.retry(d.retry);
      ctx.refresh();
      return;
    }
    if ("edit" in d || d.template) return edit(d.edit, d.template);
    if (d.expand) {
      if (!current.expanded.delete(d.expand)) current.expanded.add(d.expand);
      return refresh();
    }
    if ("remove" in d || "keep" in d) {
      $(".lx-remove-confirm").hidden = !("remove" in d);
      $("[data-remove]").hidden = "remove" in d;
      $(("remove" in d) ? "[data-keep]" : "[data-remove]").focus();
      return;
    }
    if ("delete" in d) {
      if (editorConflict(current)) return updatePreview();
      const icps = ctx.state.profiles.filter(p => p.id !== current.id);
      return writeProfile({ icps, ...(!icps.some(p => p.enabled) && ctx.state.filter === "icp" ? { feedFilter: "all" } : {}) }, "Profile deleted.");
    }
    if (d.report || d.run) {
      if (e.isTrusted || zic.offline) await runReport(current, d.report || d.run, !!d.run);
      return;
    }
    if ("cancelReport" in d) return cancelReport();
    if ("checkTools" in d) {
      checkAccess(current, true);
      return refresh();
    }
    if ("recheck" in d) {
      const page = current;
      el.disabled = true;
      tell("Checking access…");
      const ok = await zic.refreshAuth(true);
      el.disabled = false;
      if (current === page) tell(ok ? "Access checked." : "Couldn’t check access. Try again.");
      return;
    }
    if (d.detail || "panel" in d) return ctx.panel(d.detail, d.panel);
    if ("signin" in d && e.isTrusted) return ctx.signIn();
    if ("off" in d) return ctx.save({ skin: false });
  });
  function showProfiles() {
    if (current?.type === "editor") {
      if (current.preview) togglePreview();
      return $(".lx-editor input")?.focus();
    }
    if (current?.type === "icp") return heading.focus();
    guardExit(() => open("icp"));
  }
  return { open, close, reset, refresh, reportChanged, tell, showProfiles };
};
