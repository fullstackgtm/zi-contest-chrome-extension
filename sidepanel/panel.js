import { freshProfile, freshReport } from "../src/cache.js";
import { TIERS, rangeText, badgeFor } from "../src/classify.js";
import "../src/icp.js";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const model = globalThis.LinkedXModel;
const fit = globalThis.LinkedXFit;
const send = msg => chrome.runtime.sendMessage(msg);
const feedback = (id, text) => {
  $(id).textContent = text;
  $(id).hidden = !text;
};
let settings, auth, access, focusHandle;
let detailSequence = 0, recentSequence = 0, authSequence = 0;
const connected = () => !!(auth?.signedIn || auth?.pastedToken);
const live = () => connected() && settings.mode === "live";
const labels = { icp: "ICP matches", stage: "My stage", saved: "Saved people", past: "Past employers", titles: "Known titles" };
const recentView = { filter: "all", expanded: false };

async function save(patch) {
  const next = await send({ type: "settings:set", patch });
  if (next?.error || !next) throw new Error("Couldn’t save changes. Try again.");
  settings = next;
  renderPreferences();
  return next;
}

// Auto-saving controls must revert on failure. Put the message beside the
// changed control even when the account section has scrolled out of view.
const saveError = document.createElement("p");
saveError.setAttribute("role", "alert");
async function changePreference(control, patch) {
  saveError.remove();
  try {
    await save(patch);
  } catch {
    renderPreferences();
    const row = control.closest("label, .row, .tiers") || control;
    row.after(saveError);
    saveError.textContent = "Couldn’t save this change. Try again.";
  }
}
function renderPreferences() {
  $("skin").checked = settings.skin;
  $("fade-label").hidden = settings.skin;
  $("fade-far").checked = !!settings.fadeFar;
  $("ai-match").checked = settings.aiMatch !== false;
  $("me-kind").value = settings.me.kind || "";
  const me = TIERS.find(t => t.id === settings.me.tier);
  $("stage-state").textContent = me?.label || "Unset";
  $("clear-stage").hidden = !me;
  for (const button of $("tier-buttons").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.tier === me?.id));
  }
  const profiles = settings.icps || [];
  const active = profiles.filter(p => p.enabled);
  $("icp-count").textContent = profiles.length ? active.length + " active" : "";
  const summary = active.length ? active.map(p => p.name).join(", ")
    : profiles.length ? "No active profiles. Enable one to see matches."
    : "Choose your ideal customer profile to highlight people by role, industry, size or location.";
  const filter = settings.skin && live() && access?.companies && labels[settings.feedFilter];
  $("icp-state").textContent = summary + (filter ? " · Showing " + filter : "");
  $("reset-filter").hidden = !filter;
  $("open-icp").classList.toggle("secondary", !live());
  $("open-icp").textContent = !settings.skin ? "Turn on LinkedX and open My ICP" : profiles.length ? "Edit my ICP on X" : "Set up my ICP on X";
  $("allowance").hidden = !connected();
  const { approved, used } = settings.budget;
  $("allowance-state").textContent = Math.max(0, approved - used) + " left";
  $("approval-text").textContent = used + " of " + approved + " requests used.";
  $("approval").hidden = used < approved;
  if (used >= approved && live()) $("allowance").open = true;
  renderAccount();
}

function renderAccount() {
  if (!auth) return;
  const user = auth.user || {};
  const name = user.login || user.email || user.name;
  const state = live() ? model.searchAccess(access) : null;
  $("mode-pill").textContent = state?.label || (connected() ? "Paused" : "Signed out");
  $("mode-pill").classList.toggle("live", state?.label === "Connected");
  feedback("access-state", state?.retry ? state.detail : "");
  $("recheck").hidden = !state?.retry;
  $("auth-state").textContent = live() ? auth.signedIn ? "Signed in" + (name ? " as " + name : "") + "." : "Using a saved access token."
    : connected() ? "Lookups are paused. Resume to see job titles and companies on X."
    : "Connect your account to see job titles and companies on X.";
  $("redirect-uri").value = auth.redirectUri || "";
  $("client-id").placeholder = auth.clientSource === "config.local.json" ? "Configured on this device" : "";
  $("signin").hidden = connected();
  $("signout").hidden = !connected();
  $("signout").textContent = auth.signedIn ? "Sign out" : "Disconnect";
  $("pause").hidden = !connected();
  $("pause").textContent = live() ? "Pause lookups" : "Resume lookups";
  $("discover").disabled = !connected();
}

async function refreshAuth(refresh = false) {
  const sequence = ++authSequence;
  const next = await send({ type: "auth:status" });
  if (sequence !== authSequence) return;
  auth = next || {};
  if (!live()) access = null;
  renderPreferences();
  if (live()) {
    const result = await send({ type: "research:warm", refresh }).catch(() => null);
    if (sequence !== authSequence) return;
    access = result?.access || { error: true, companies: false, titles: false };
    renderPreferences();
  }
  await renderRecent();
  if (focusHandle && !live()) closeDetail();
  else if (focusHandle) renderDetail(focusHandle);
}
$("recheck").addEventListener("click", e => busy(e.currentTarget, "Checking…", async () => {
  await refreshAuth(true);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id != null) {
    try { await chrome.tabs.sendMessage(tab.id, { type: "access:checked" }); } catch { /* No LinkedX feed here. */ }
  }
  if ($("recheck").hidden) $("pause").focus({ preventScroll: true });
}, "auth-error"));
async function busy(button, label, task, errorId) {
  if (button.disabled) return;
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  feedback(errorId, "");
  try {
    await task();
  } catch (error) {
    feedback(errorId, error.message || "Couldn’t complete this action. Try again.");
  } finally {
    button.disabled = false;
    if (button.textContent === label) button.textContent = before;
  }
}
$("signin").addEventListener("click", e => busy(e.currentTarget, "Waiting for ZoomInfo…", async () => {
  const r = await send({ type: "auth:signin" });
  if (r?.error) {
    if (r.kind !== "cancelled") feedback("auth-error", r.error);
    if (r.kind === "vendor") {
      $("settings").open = true;
      document.querySelector(".adv").open = true;
      feedback("saved", "Enter your approved ZoomInfo client ID, save the connection and sign in again.");
      $("client-id").focus();
    }
    return;
  }
  settings = await send({ type: "settings:get" });
  await refreshAuth();
}, "auth-error"));
$("signout").addEventListener("click", e => busy(e.currentTarget, "Disconnecting…", async () => {
  const result = await send({ type: "auth:signout" });
  if (result?.error) throw new Error(result.error);
  $("token").value = "";
  $("tool-list").replaceChildren();
  closeDetail();
  await refreshAuth();
}, "auth-error"));
$("pause").addEventListener("click", e => busy(e.currentTarget, live() ? "Pausing…" : "Resuming…", async () => {
  await save({ mode: live() ? "sample" : "live" });
  if (!live()) closeDetail();
  await refreshAuth();
}, "auth-error"));
$("skin").addEventListener("change", e => changePreference(e.currentTarget, { skin: $("skin").checked }));
$("reset-filter").addEventListener("click", e => changePreference(e.currentTarget, { feedFilter: "all" }));
$("open-icp").addEventListener("click", e => busy(e.currentTarget, "Opening…", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!settings.skin) await save({ skin: true });
  let result;
  if (tab?.id != null) {
    try { result = await chrome.tabs.sendMessage(tab.id, { type: "icp:open" }); } catch { /* No content script on this tab. */ }
  }
  if (!result?.ok) throw new Error(result?.error || "Open X in this window and try again. If X is already open, refresh the tab.");
  feedback("icp-feedback", "My ICP is open in this tab.");
}, "icp-feedback"));

$("tier-buttons").innerHTML = TIERS.map(t => `<button class="option" data-tier="${t.id}">
  ${t.label}${rangeText(t) !== t.label ? `<small>${rangeText(t)}</small>` : ""}</button>`).join("");
$("tier-buttons").addEventListener("click", e => {
  const button = e.target.closest("button");
  if (button) changePreference(button, { me: { tier: button.dataset.tier } });
});
$("clear-stage").addEventListener("click", e => changePreference(e.currentTarget, { me: { tier: "", kind: "" } }));
$("me-kind").addEventListener("change", e => changePreference(e.currentTarget, { me: { kind: $("me-kind").value } }));
$("save-past").addEventListener("click", e => busy(e.currentTarget, "Saving…", async () => {
  const pastEmployers = [...new Set($("past").value.split(/[,\n]+/).map(s => s.trim()).filter(Boolean))];
  await save({ me: { pastEmployers } });
  feedback("stage-confirm", "Past employers saved.");
}, "stage-confirm"));
$("past").addEventListener("input", () => feedback("stage-confirm", ""));
$("fade-far").addEventListener("change", e => changePreference(e.currentTarget, { fadeFar: $("fade-far").checked }));
$("approval").addEventListener("click", async e => {
  const extra = Number(e.target.dataset?.extra);
  if (!extra) return;
  await busy(e.target, "Saving…", async () => {
    const next = await send({ type: "budget:approve", extra });
    if (!next?.budget || next.error) throw new Error("Couldn’t increase the research allowance. Try again.");
    settings = next;
    renderPreferences();
    $("allowance").querySelector("summary").focus({ preventScroll: true });
  }, "allowance-error");
});
const aiText = {
  available: "Chrome can read unclear bios on this device. Company and role lookups still go to ZoomInfo.",
  downloadable: "Optional. Chrome needs a one-time model download of several gigabytes.",
  downloading: "Chrome is downloading the model…",
  unavailable: "On-device AI is unavailable. Standard matching still works.",
  unsupported: "This browser doesn’t support on-device AI. Standard matching still works.",
};
async function renderAi() {
  const a = await send({ type: "ai:status" });
  $("ai-state").textContent = aiText[a.availability] || aiText.unavailable;
  $("ai-download").hidden = a.availability !== "downloadable";
}
$("ai-match").addEventListener("change", e => changePreference(e.currentTarget, { aiMatch: $("ai-match").checked }));
$("ai-download").addEventListener("click", e => busy(e.currentTarget, "Downloading…", async () => {
  const lm = await LanguageModel.create({
    expectedInputs: [{ type: "text", languages: ["en"] }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
    monitor(m) {
      m.addEventListener("downloadprogress", event => feedback("ai-state", "Downloading… " + Math.round(event.loaded * 100) + "%"));
    },
  });
  lm.destroy();
  $("ai-state").hidden = false;
  await renderAi();
}, "ai-state"));

$("clear").addEventListener("click", e => busy(e.currentTarget, "Clearing…", async () => {
  const result = await send({ type: "cache:clear" });
  if (result?.error) throw new Error(result.error);
  closeDetail();
  await renderRecent();
  feedback("cache-status", "Cache cleared. Visible posts can be checked again.");
}, "cache-status"));
$("save").addEventListener("click", e => busy(e.currentTarget, "Saving…", async () => {
  const token = $("token").value.trim();
  if (!$("mcp-url").reportValidity()) return;
  await save({
    mcpUrl: $("mcp-url").value.trim(), token,
    oauthClient: { name: $("client-name").value.trim(), id: $("client-id").value.trim(), secret: $("client-secret").value.trim() },
    ...(!auth.signedIn && token !== settings.token ? { mode: token ? "live" : "sample" } : {}),
  });
  await refreshAuth();
  feedback("saved", "Connection settings saved.");
}, "saved"));
$("discover").addEventListener("click", e => busy(e.currentTarget, "Checking…", async () => {
  const tools = await send({ type: "tools:list" });
  if (!Array.isArray(tools)) throw new Error(tools?.error || "Couldn’t check tool access.");
  $("tool-list").innerHTML = tools.map(t => `<li><code>${esc(t.name)}</code></li>`).join("");
  feedback("saved", tools.length + " tools available to this account.");
}, "saved"));
// Read the same company enrichment as the feed. Never mix data sources or
// persist the enrichment into the longer-lived author cache.
async function loadPeople(handles) {
  if (!live()) return [];
  const keys = handles.map(h => "p:" + h.toLowerCase());
  const store = keys.length ? await chrome.storage.local.get(keys) : {};
  const people = keys.map(k => store[k]).filter(r => r?.mode === "live" && freshProfile(r));
  const reportKey = r => "report:" + r.company?.id + ":overview";
  const ids = [...new Set(people.filter(r => r.company?.id).map(reportKey))];
  const reports = ids.length ? await chrome.storage.local.get(ids) : {};
  const active = (settings.icps || []).filter(p => p.enabled);
  for (const r of people) {
    r.matches = [];
    if (!r.company) continue;
    const report = reports[reportKey(r)];
    if (report?.company && freshReport(report)) {
      r.company = { ...r.company, ...report.company, matchAmbiguous: r.company.matchAmbiguous };
    }
    r.badge = badgeFor(r.company, settings.me);
    r.matches = active.filter(p => fit.evaluate(p, r).fits).map(p => p.name);
  }
  return people;
}
function summary(r) {
  if (model.uncertainty(r)) return "Uncertain employer";
  if (!model.identified(r)) return { error: "Lookup failed", unmatched: "No match" }[r.status] || "No confirmed employer";
  return [r.person?.title, r.company.name].filter(Boolean).join(" at ");
}
function closeDetail() {
  focusHandle = null;
  ++detailSequence;
  $("detail").hidden = true;
  chrome.storage.session.remove("focus");
}
async function renderDetail(handle, move = false) {
  const seq = ++detailSequence;
  focusHandle = handle;
  const [r] = await loadPeople([handle]);
  if (seq !== detailSequence || !live()) return;
  const el = $("detail");
  const whyOpen = !move && el.querySelector(".why")?.open;
  el.hidden = false;
  const controls = '<button id="close-detail" class="linkish">Close details</button>';
  if (!r) {
    el.innerHTML = `<div class="line"><h2 tabindex="-1">@${esc(handle)}</h2>${controls}</div><p class="hint">No lookup available. Open this author on X to check again.</p>`;
    if (move) el.querySelector("h2").focus();
    return;
  }
  const c = r.company;
  const uncertain = model.uncertainty(r);
  const facts = [
    [uncertain ? "Possible employer" : "Company", c?.name], ["Website", c?.domain], ["Employees", c?.employees?.toLocaleString("en-US")],
    ["Revenue (USD)", r.badge?.revenueLabel], ["Industry", [...new Set([c?.industry, ...(c?.subIndustries || [])].filter(Boolean))].join(" · ")],
    ["Headquarters", c?.hq], ["Stage", r.badge?.tierLabel], ["Business type", r.badge?.kind],
  ];
  const chain = (r.steps || []).map(s => `<li>${esc(s.text)}</li>`).join("");
  const provenance = [r.candidate?.source, c?.provenance?.tool, !uncertain && r.person?.provenance?.tool].filter(Boolean).join(" · ");
  const lookup = access?.titles && model.identified(r) && !r.person && !["not-found", "unavailable"].includes(r.personStatus);
  el.innerHTML = `<div class="line"><h2 tabindex="-1">${esc(r.profile?.name || "@" + handle)}</h2>${controls}</div>
    <a href="https://x.com/${encodeURIComponent(handle)}" target="_blank" rel="noopener noreferrer">@${esc(handle)}</a>
    ${!uncertain && r.person?.title ? `<p><strong>${esc(r.person.title)}</strong></p>` : ""}
    ${r.profile?.bio ? `<p>${esc(r.profile.bio)}</p>` : ""}
    ${uncertain || !c ? `<p class="hint">${esc(uncertain || summary(r))}.${uncertain ? " Excluded from ICP matches." : ""}</p>` : ""}
    ${r.matches.length ? `<p class="live">Matches ${esc(r.matches.join(", "))}</p>` : ""}
    ${!uncertain && r.badge?.relevance === "match" ? '<p class="hint">Matches your stage.</p>' : ""}
    ${c ? `<dl>${facts.filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
    <details class="why" ${whyOpen ? "open" : ""}><summary>Lookup sources</summary>
      ${r.profile?.website ? `<p>X profile · ${esc(r.profile.website)}</p>` : ""}
      ${provenance ? `<p>${esc(provenance)}</p>` : ""}
      ${r.candidate?.evidence ? `<p>${esc(r.candidate.evidence)}</p>` : ""}<ol>${chain}</ol></details>
    <div class="row">${lookup ? '<button id="person-btn">Check title for free</button>' : ""}
      <button id="rerun" class="secondary" ${access?.companies ? "" : "disabled"}>Check again</button></div>
    <p id="detail-note" role="status" hidden></p>`;
  if (move) {
    el.scrollIntoView?.({ block: "start" });
    el.querySelector("h2").focus({ preventScroll: true });
  }
  async function lookupAgain(type) {
    const result = await send(type === "person" ? { type, handle } : { type, profile: r.profile, force: true });
    if (handle !== focusHandle) return;
    await renderDetail(handle);
    if (!result || result.error || result.personError) feedback("detail-note", "Couldn’t complete the lookup. Check ZoomInfo and try again.");
    else if (result.personStatus === "not-found" || result.personStatus === "unavailable") feedback("detail-note", "No confirmed job title was found.");
    else feedback("detail-note", "Lookup updated.");
  }
  $("person-btn")?.addEventListener("click", e => busy(e.currentTarget, "Checking…", () => lookupAgain("person"), "detail-note"));
  $("rerun").addEventListener("click", e => busy(e.currentTarget, "Checking…", () => lookupAgain("size"), "detail-note"));
}
$("detail").addEventListener("click", e => {
  if (e.target.id !== "close-detail") return;
  const item = [...$("recent").querySelectorAll("button")].find(b => b.dataset.handle === focusHandle);
  closeDetail();
  (item || $("open-icp")).focus();
});

async function renderRecent() {
  const seq = ++recentSequence;
  const { recent = [] } = await chrome.storage.local.get("recent");
  const people = await loadPeople(recent);
  if (seq !== recentSequence) return;
  $("recent-count").textContent = people.length ? people.length + " checked" : "";
  const group = r => model.identified(r) ? r.badge?.tier || "unknown" : "unknown";
  const counts = { all: people.length };
  if (people.length && settings.icps?.some(p => p.enabled)) counts.icp = people.filter(r => r.matches.length).length;
  for (const r of people) counts[group(r)] = (counts[group(r)] || 0) + 1;
  if (!Object.hasOwn(counts, recentView.filter)) recentView.filter = "all";
  const tabs = [{ id: "all", label: "All" }, { id: "icp", label: labels.icp }, ...TIERS, { id: "unknown", label: "Unknown" }];
  const active = document.activeElement?.dataset;
  $("filters").innerHTML = tabs.filter(t => people.length && Object.hasOwn(counts, t.id)).map(t =>
    `<button class="option" data-filter="${t.id}" aria-pressed="${recentView.filter === t.id}">${t.label} ${counts[t.id]}</button>`).join("");
  const shown = people.filter(r => recentView.filter === "icp" ? r.matches.length : recentView.filter === "all" || group(r) === recentView.filter);
  $("recent-empty").hidden = !!shown.length;
  $("recent-labels").hidden = !shown.length;
  $("recent-empty").textContent = people.length ? "No recent authors match an active profile. Edit your ICP or check more authors on X."
    : live() ? "Scroll through X to check authors." : "Recent authors appear when ZoomInfo lookups are on.";
  const visible = recentView.expanded ? shown : shown.slice(0, 8);
  $("recent").innerHTML = visible.map(r => `<li><button data-handle="${esc(r.handle)}">
    <span><strong>${esc(r.profile?.name || "@" + r.handle)}</strong><small>${esc(summary(r))}</small>
      ${r.matches.length ? `<small class="live">Matches ${esc(r.matches.join(", "))}</small>` : ""}</span>
    ${model.identified(r) && r.company.employees > 0 ? `<small title="Employees">${esc(r.badge.employeesLabel)}<span class="sr-only"> employees</span></small>` : ""}</button></li>`).join("");
  $("recent-more").hidden = shown.length <= 8;
  $("recent-more").textContent = recentView.expanded ? "Show fewer" : "Show all " + shown.length;
  if (active?.filter || active?.handle) [...document.querySelectorAll("#filters button, #recent button")]
    .find(b => active.filter ? b.dataset.filter === active.filter : b.dataset.handle === active.handle)?.focus({ preventScroll: true });
}
$("filters").addEventListener("click", e => {
  const id = e.target.closest("button")?.dataset.filter;
  if (!id) return;
  recentView.filter = id;
  recentView.expanded = false;
  renderRecent();
});
$("recent-more").addEventListener("click", () => {
  recentView.expanded = !recentView.expanded;
  renderRecent();
});
$("recent").addEventListener("click", e => {
  const handle = e.target.closest("button")?.dataset.handle;
  if (handle) renderDetail(handle, true);
});

settings = await send({ type: "settings:get" });
$("mcp-url").value = settings.mcpUrl || "";
$("token").value = settings.token || "";
$("client-name").value = settings.oauthClient?.name || "";
$("client-id").value = settings.oauthClient?.id || "";
$("client-secret").value = settings.oauthClient?.secret || "";
$("past").value = settings.me.pastEmployers.join("\n");
renderPreferences();
async function showPanelSection(section) {
  await chrome.storage.session.remove("panelSection");
  closeDetail();
  const node = section === "allowance" && !$("allowance").hidden ? $("allowance") : $("account");
  if (node.localName === "details") node.open = true;
  const title = node.querySelector("summary, h2");
  if (title.localName === "h2") title.tabIndex = -1;
  title.focus({ preventScroll: true });
  node.scrollIntoView?.({ block: "start" });
}
chrome.storage.session.onChanged.addListener(ch => {
  if (ch.focus?.newValue) renderDetail(ch.focus.newValue, true);
  if (ch.panelSection?.newValue) showPanelSection(ch.panelSection.newValue);
});
chrome.storage.local.onChanged.addListener(async ch => {
  if (ch.settings) {
    const prev = settings;
    settings = ch.settings.newValue;
    if (JSON.stringify(prev.me?.pastEmployers) !== JSON.stringify(settings.me.pastEmployers)) {
      $("past").value = settings.me.pastEmployers.join("\n");
    }
    renderPreferences();
    const changed = prev.lookupRevision !== settings.lookupRevision;
    if (!live() || changed) closeDetail();
    if (changed) {
      access = null;
      $("tool-list").replaceChildren();
      $("token").value = settings.token || "";
    }
    if (prev.token !== settings.token || prev.mode !== settings.mode || changed) await refreshAuth();
  }
  if (ch.auth) await refreshAuth();
  const lookup = Object.keys(ch).some(k => k.startsWith("p:") || k.startsWith("report:"));
  if (ch.recent || ch.settings || lookup) renderRecent();
  if (focusHandle && (ch.settings || ch["p:" + focusHandle.toLowerCase()] || Object.keys(ch).some(k => k.endsWith(":overview")))) renderDetail(focusHandle);
});
await refreshAuth();
renderAi();
const { focus, panelSection } = await chrome.storage.session.get(["focus", "panelSection"]);
if (panelSection) await showPanelSection(panelSection);
else if (focus && live()) renderDetail(focus, true);
