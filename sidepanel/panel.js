import { TIERS } from "../src/classify.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let settings;

async function loadSettings() {
  settings = await send({ type: "settings:get" });
  $("mode").value = settings.mode;
  $("mcp-url").value = settings.mcpUrl || "";
  $("token").value = settings.token || "";
  $("past").value = (settings.me.pastEmployers || []).join("\n");
  $("me-kind").value = settings.me.kind || "Operator";
  $("fade-far").checked = !!settings.fadeFar;
  $("live-fields").hidden = settings.mode !== "live";
  renderTiers();
  renderPill();
}

function renderPill() {
  const pill = $("mode-pill");
  if (settings.mode === "live") {
    pill.textContent = `ZoomInfo live · ${settings.budget.used}/${settings.budget.approved} lookups`;
    pill.className = "pill live";
  } else {
    pill.textContent = "Sample data";
    pill.className = "pill sample";
  }
  const out = settings.mode === "live" && settings.budget.used >= settings.budget.approved;
  $("approval").hidden = !out;
  $("approval-text").textContent = `${settings.budget.used} live ZoomInfo calls made. Approve more to keep sizing authors.`;
}

function renderTiers() {
  $("tier-buttons").innerHTML = TIERS.map((t) => {
    const range = t.max === Infinity ? "2,000+" : t.id === "solo" ? "1–9" : t.id === "startup" ? "10–199" : "200–1,999";
    return `<button class="tier tier-${t.id} ${settings.me.tier === t.id ? "on" : ""}" data-tier="${t.id}">
      <span>${t.label}</span><small>${range}</small></button>`;
  }).join("");
}

$("tier-buttons").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tier]");
  if (!b) return;
  settings = await send({ type: "settings:set", patch: { me: { ...settings.me, tier: b.dataset.tier } } });
  renderTiers();
  renderRecent();
});
$("me-kind").addEventListener("change", async () => {
  settings = await send({ type: "settings:set", patch: { me: { ...settings.me, kind: $("me-kind").value } } });
  renderRecent();
});
$("fade-far").addEventListener("change", async () => {
  settings = await send({ type: "settings:set", patch: { fadeFar: $("fade-far").checked } });
});
$("mode").addEventListener("change", () => ($("live-fields").hidden = $("mode").value !== "live"));

$("approval").addEventListener("click", async (e) => {
  const extra = Number(e.target.dataset?.extra);
  if (!extra) return;
  settings = await send({ type: "budget:approve", extra });
  renderPill();
});

$("save").addEventListener("click", async () => {
  settings = await send({
    type: "settings:set",
    patch: {
      mode: $("mode").value,
      mcpUrl: $("mcp-url").value.trim(),
      token: $("token").value.trim(),
      tools: { company: $("tool-company").value || "", person: $("tool-person").value || "" },
      me: { ...settings.me, pastEmployers: $("past").value.split("\n").map((s) => s.trim()).filter(Boolean) },
    },
  });
  renderPill();
  $("saved").hidden = false;
  setTimeout(() => ($("saved").hidden = true), 1500);
});
$("clear").addEventListener("click", async () => {
  await send({ type: "cache:clear" });
  renderRecent();
  $("detail").hidden = true;
});

$("discover").addEventListener("click", async () => {
  // Save first so the worker uses the token just typed.
  settings = await send({ type: "settings:set", patch: { mode: "live", mcpUrl: $("mcp-url").value.trim(), token: $("token").value.trim() } });
  $("tool-list").innerHTML = `<li class="hint">Connecting…</li>`;
  const tools = await send({ type: "tools:list" });
  if (!Array.isArray(tools)) {
    $("tool-list").innerHTML = `<li class="err">${esc(tools?.error || "Could not list tools")}</li>`;
    return;
  }
  $("tool-list").innerHTML = tools.map((t) => `<li><code>${esc(t.name)}</code> ${esc((t.description || "").slice(0, 120))}</li>`).join("");
  const opts = (sel) => `<option value="">Auto-pick</option>` + tools.map((t) => `<option ${sel === t.name ? "selected" : ""}>${esc(t.name)}</option>`).join("");
  $("tool-company").innerHTML = opts(settings.tools.company);
  $("tool-person").innerHTML = opts(settings.tools.person);
  $("tool-pickers").hidden = false;
});

// ------------------------------------------------------------ author detail

async function getResult(handle) {
  const key = `p:${handle.toLowerCase()}`;
  return (await chrome.storage.local.get(key))[key];
}

function badgeHtml(r) {
  if (r?.status !== "sized") return `<span class="badge muted">${esc({ anonymous: "no company", unmatched: "not found", "needs-approval": "approve lookups", error: "error" }[r?.status] || "…")}</span>`;
  const b = r.badge;
  return `<span class="badge tier-${b.tier} rel-${b.relevance}">${esc(b.tierLabel)} · ${esc(b.employeesLabel)}${b.kind !== "Operator" ? " · " + esc(b.kind) : ""}${b.pastEmployer ? " ★" : ""}</span>`;
}

const REL_TEXT = {
  match: "Same stage as you. Their playbook probably transfers.",
  near: "One stage away. Read with some translation.",
  far: "Very different scale from you. Their constraints aren't yours.",
  unknown: "",
};

async function renderDetail(handle) {
  const r = await getResult(handle);
  const el = $("detail");
  el.hidden = false;
  if (!r) {
    el.innerHTML = `<h2>@${esc(handle)}</h2><p class="hint">Sizing…</p>`;
    return;
  }
  const c = r.company;
  const prov = c?.provenance;
  const srcCell = prov ? `<span class="src ${prov.source.startsWith("ZoomInfo") ? "zi" : "sample"}" title="${esc(JSON.stringify(prov.args))}">${esc(prov.source)}${prov.tool ? `<code>${esc(prov.tool)}</code>` : ""}</span>` : "";
  const xSrc = `<span class="src x">X profile</span>`;
  const rows = [];
  rows.push(["Name", esc(r.profile.name || "—"), xSrc]);
  if (r.profile.bio) rows.push(["Bio", esc(r.profile.bio), xSrc]);
  if (r.profile.website) rows.push(["Website", esc(r.profile.website), xSrc]);
  if (c) {
    rows.push(["Company", `<strong>${esc(c.name)}</strong>${c.domain ? ` <span class="hint">${esc(c.domain)}</span>` : ""}`, srcCell]);
    rows.push(["Employees", esc(c.employees?.toLocaleString() ?? "—"), srcCell]);
    if (c.revenueUsd) rows.push(["Revenue", esc(r.badge.revenueLabel), srcCell]);
    if (c.industry) rows.push(["Industry", esc([c.industry, ...(c.subIndustries || [])].filter(Boolean).join(" › ")), srcCell]);
    if (c.hq) rows.push(["HQ", esc(c.hq), srcCell]);
    rows.push(["Size tier", esc(r.badge.tierLabel), `<span class="src calc">Computed from employees</span>`]);
    rows.push(["Kind", esc(r.badge.kind), `<span class="src calc">Computed from industry</span>`]);
  }
  if (r.person) {
    const pp = r.person.provenance;
    const ps = `<span class="src ${pp.source.startsWith("ZoomInfo") ? "zi" : "sample"}">${esc(pp.source)}${pp.tool ? `<code>${esc(pp.tool)}</code>` : ""}</span>`;
    rows.push(["Title", esc(r.person.title || "—"), ps]);
    if (r.person.seniority) rows.push(["Seniority", esc(r.person.seniority), ps]);
  }

  const chain = [
    ...(r.candidate ? [`<li><strong>Matched on:</strong> ${esc(r.candidate.evidence)} <span class="hint">(${esc(r.candidate.source)}, ${Math.round(r.candidate.confidence * 100)}%)</span></li>`] : []),
    ...r.steps.map((s) => `<li>${esc(s.text)}</li>`),
  ].join("");

  const personBtn = c && !r.person
    ? `<button id="person-btn">${r.personStatus === "not-found" ? "No contact match" : `Look up their role${settings.mode === "live" ? " (1 ZoomInfo call)" : ""}`}</button>`
    : "";

  el.innerHTML = `
    <div class="detail-head">
      <div><h2>${esc(r.profile.name || "@" + r.handle)}</h2><a class="hint" href="https://x.com/${esc(r.handle)}" target="_blank">@${esc(r.handle)}</a></div>
      ${badgeHtml(r)}
    </div>
    ${r.badge?.relevance && REL_TEXT[r.badge.relevance] ? `<p class="rel rel-${r.badge.relevance}">${REL_TEXT[r.badge.relevance]}</p>` : ""}
    ${r.status === "anonymous" ? `<p class="hint">This profile names no company: no website, affiliation badge or employer in the bio.</p>` : ""}
    <table class="facts"><thead><tr><th>Fact</th><th>Value</th><th>Source</th></tr></thead><tbody>
      ${rows.map(([k, v, s]) => `<tr><td>${k}</td><td>${v}</td><td>${s}</td></tr>`).join("")}
    </tbody></table>
    <details class="why"><summary>How we got here</summary><ol>${chain}</ol></details>
    <div class="row">${personBtn}<button class="ghost" id="rerun">Re-run</button></div>`;

  $("person-btn")?.addEventListener("click", async () => {
    $("person-btn").textContent = "Looking up…";
    await send({ type: "person", handle: r.handle });
    renderDetail(r.handle);
    settings = await send({ type: "settings:get" });
    renderPill();
  });
  $("rerun").addEventListener("click", async () => {
    await send({ type: "size", profile: r.profile, force: true });
    renderDetail(r.handle);
  });
}

// ------------------------------------------------------------ recent + mix

async function renderRecent() {
  const { recent = [] } = await chrome.storage.local.get("recent");
  const keys = recent.map((h) => `p:${h.toLowerCase()}`);
  const store = keys.length ? await chrome.storage.local.get(keys) : {};
  const items = keys.map((k) => store[k]).filter(Boolean);
  $("recent-empty").hidden = items.length > 0;
  $("recent-count").textContent = items.length ? `(${items.length})` : "";
  $("recent").innerHTML = items.map((r) => `<li data-handle="${esc(r.handle)}">
      <span class="who">${esc(r.profile.name || r.handle)} <span class="hint">@${esc(r.handle)}</span></span>
      <span class="co">${esc(r.company?.name || "")}</span>${badgeHtml(r)}</li>`).join("");

  // Mix bar: whose voices you've been reading, by stage.
  const counts = Object.fromEntries(TIERS.map((t) => [t.id, 0]));
  let unknown = 0;
  for (const r of items) r.badge?.tier ? counts[r.badge.tier]++ : unknown++;
  const total = items.length || 1;
  $("mix").innerHTML = items.length
    ? `<div class="bar">${TIERS.map((t) => counts[t.id] ? `<span class="seg tier-${t.id}" style="flex:${counts[t.id]}" title="${t.label}: ${counts[t.id]}"></span>` : "").join("")}${unknown ? `<span class="seg unk" style="flex:${unknown}" title="Unknown: ${unknown}"></span>` : ""}</div>
       <p class="hint">${TIERS.filter((t) => counts[t.id]).map((t) => `${Math.round((counts[t.id] / total) * 100)}% ${t.label.toLowerCase()}`).join(" · ")}${unknown ? ` · ${Math.round((unknown / total) * 100)}% unknown` : ""}</p>`
    : "";
}

$("recent").addEventListener("click", (e) => {
  const li = e.target.closest("[data-handle]");
  if (li) chrome.storage.session.set({ focus: li.dataset.handle });
});

chrome.storage.session.onChanged.addListener((ch) => {
  if (ch.focus?.newValue) renderDetail(ch.focus.newValue);
});
chrome.storage.local.onChanged.addListener(async (ch) => {
  if (ch.settings) {
    settings = ch.settings.newValue;
    renderPill();
  }
  if (ch.recent) renderRecent();
  const { focus } = await chrome.storage.session.get("focus");
  if (focus && ch[`p:${focus.toLowerCase()}`]) renderDetail(focus);
});

await loadSettings();
await renderRecent();
const { focus } = await chrome.storage.session.get("focus");
if (focus) renderDetail(focus);
