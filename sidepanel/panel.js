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
  $("client-name").value = settings.oauthClient?.name || "";
  $("client-id").value = settings.oauthClient?.id || "";
  $("client-secret").value = settings.oauthClient?.secret || "";
  $("past").value = (settings.me.pastEmployers || []).join("\n");
  $("me-kind").value = settings.me.kind || "Operator";
  $("fade-far").checked = !!settings.fadeFar;
  $("live-fields").hidden = settings.mode !== "live";
  renderTiers();
  renderPill();
  await renderAuth();
  await renderAi();
}

// ------------------------------------------------------------ on-device AI

const AI_TEXT = {
  available: "Ready. Reads bios the rules can't parse, on this device (Gemini Nano). Nothing leaves your machine.",
  downloadable: "Chrome's on-device model isn't downloaded yet (a one-time download of a few GB).",
  downloading: "Chrome is downloading the on-device model…",
  unavailable: "Chrome says its on-device model isn't available here. chrome://on-device-internals shows why. Rule-based matching still works.",
  unsupported: "This Chrome has no built-in AI (needs Chrome 138+). Rule-based matching still works.",
};

async function renderAi() {
  const a = await send({ type: "ai:status" });
  $("ai-match").checked = a.enabled !== false;
  $("ai-state").textContent = AI_TEXT[a.availability] || a.availability;
  $("ai-download").hidden = a.availability !== "downloadable";
}

$("ai-match").addEventListener("change", async () => {
  settings = await send({ type: "settings:set", patch: { aiMatch: $("ai-match").checked } });
});

// The model download has to start from a click, so it happens here, not in the worker.
$("ai-download").addEventListener("click", async () => {
  const btn = $("ai-download");
  btn.disabled = true;
  try {
    const lm = await LanguageModel.create({
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
      monitor(m) {
        m.addEventListener("downloadprogress", (e) => {
          $("ai-state").textContent = `Downloading Chrome's on-device model… ${Math.round(e.loaded * 100)}%`;
        });
      },
    });
    lm.destroy();
  } catch (e) {
    $("ai-state").textContent = `Download failed: ${e.message}`;
  }
  btn.disabled = false;
  await renderAi();
});

// ------------------------------------------------------------ ZoomInfo account

async function renderAuth() {
  const a = await send({ type: "auth:status" });
  $("redirect-uri").value = a.redirectUri || "";
  $("client-id").placeholder = a.clientSource === "config.local.json" ? "Using config.local.json" : "";
  $("signin").hidden = a.signedIn;
  $("signout").hidden = !a.signedIn;
  const u = a.user || {};
  const who = u.login || u.email || u.name;
  $("auth-state").textContent = a.signedIn
    ? `Signed in${who ? ` as ${who}` : ""}. Company sizing uses free ZoomInfo searches; only role lookups use credits.`
    : a.pastedToken
      ? "Not signed in. Using the access token pasted in Settings."
      : settings.mode === "live"
        ? "Not signed in. Live lookups need your ZoomInfo sign-in."
        : "Not signed in. Badges use sample data until you sign in.";
}

$("signin").addEventListener("click", async () => {
  // Save client overrides first so the worker registers with them.
  settings = await send({ type: "settings:set", patch: { mcpUrl: $("mcp-url").value.trim(), oauthClient: readClientFields() } });
  $("signin").disabled = true;
  $("signin").textContent = "Waiting for ZoomInfo…";
  $("auth-error").hidden = true;
  const r = await send({ type: "auth:signin" });
  $("signin").disabled = false;
  $("signin").textContent = "Sign in with ZoomInfo";
  if (r?.error) {
    $("auth-error").textContent = r.error;
    $("auth-error").hidden = r.kind === "cancelled";
    if (r.kind === "vendor") {
      $("settings").open = true;
      document.querySelector("details.adv").open = true;
      $("client-id").focus();
    }
  }
  settings = await send({ type: "settings:get" });
  await loadSettings();
});

$("signout").addEventListener("click", async () => {
  await send({ type: "auth:signout" });
  $("auth-error").hidden = true;
  await renderAuth();
});

function readClientFields() {
  return { name: $("client-name").value.trim(), id: $("client-id").value.trim(), secret: $("client-secret").value.trim() };
}

function renderPill() {
  const pill = $("mode-pill");
  if (settings.mode === "live") {
    pill.textContent = "ZoomInfo live · free lookups";
    pill.className = "pill live";
  } else {
    pill.textContent = "Sample data";
    pill.className = "pill sample";
  }
  const out = settings.mode === "live" && settings.budget.used >= settings.budget.approved;
  $("approval").hidden = !out;
  $("approval-text").textContent = `${settings.budget.used} paid role lookups made. Company badges keep working (they use free searches); approve more to look up roles.`;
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
      oauthClient: readClientFields(),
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
  settings = await send({ type: "settings:set", patch: { mcpUrl: $("mcp-url").value.trim(), token: $("token").value.trim() } });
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

function badgeHtml(r, { short = false } = {}) {
  if (r?.status !== "sized") return `<span class="badge muted">${esc({ anonymous: "no company", unmatched: "not found", "needs-approval": "approve lookups", error: "error" }[r?.status] || "…")}</span>`;
  const b = r.badge;
  // In the list the chip color already says the stage: show headcount and kind only.
  const text = short
    ? `${esc(b.employeesLabel)}${b.kind !== "Operator" ? " · " + esc(b.kind) : ""}`
    : `${esc(b.tierLabel)} · ${esc(b.employeesLabel)}${b.kind !== "Operator" ? " · " + esc(b.kind) : ""}`;
  return `<span class="badge tier-${b.tier} rel-${b.relevance}" title="${esc(b.tierLabel)}">${text}${b.pastEmployer ? " ★" : ""}</span>`;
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
    ? `<button id="person-btn">${r.personStatus === "not-found" ? "No contact match" : `Look up their role${settings.mode === "live" ? " (free)" : ""}`}</button>`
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

// Filter and expansion survive re-renders (new authors arrive while you read).
const recentView = { filter: "all", expanded: false };
const COLLAPSED_ROWS = 8;

async function renderRecent() {
  const { recent = [] } = await chrome.storage.local.get("recent");
  const keys = recent.map((h) => `p:${h.toLowerCase()}`);
  const store = keys.length ? await chrome.storage.local.get(keys) : {};
  const items = keys.map((k) => store[k]).filter(Boolean);
  $("recent-empty").hidden = items.length > 0;
  $("recent-count").textContent = items.length ? `(${items.length})` : "";

  // Mix bar: whose voices you've been reading, by stage.
  const groupOf = (r) => r.badge?.tier || "unknown";
  const counts = Object.fromEntries([...TIERS.map((t) => [t.id, 0]), ["unknown", 0]]);
  for (const r of items) counts[groupOf(r)]++;
  const total = items.length || 1;
  $("mix").innerHTML = items.length
    ? `<div class="bar">${TIERS.map((t) => counts[t.id] ? `<span class="seg tier-${t.id}" style="flex:${counts[t.id]}" title="${t.label}: ${counts[t.id]} (${Math.round((counts[t.id] / total) * 100)}%)"></span>` : "").join("")}${counts.unknown ? `<span class="seg unk" style="flex:${counts.unknown}" title="Unknown: ${counts.unknown}"></span>` : ""}</div>`
    : "";

  // Filter chips double as the legend: stage, count, share.
  if (recentView.filter !== "all" && !counts[recentView.filter]) recentView.filter = "all";
  const chip = (id, label, n, cls = "") =>
    `<button class="chip ${cls}${recentView.filter === id ? " on" : ""}" data-filter="${id}" aria-pressed="${recentView.filter === id}">` +
    `${cls ? '<i class="dot"></i>' : ""}${esc(label)} <b>${n}</b></button>`;
  $("filters").innerHTML = items.length
    ? chip("all", "All", items.length) +
      TIERS.filter((t) => counts[t.id]).map((t) => chip(t.id, t.label, counts[t.id], `tier-${t.id}`)).join("") +
      (counts.unknown ? chip("unknown", "Unknown", counts.unknown, "unk") : "")
    : "";

  const shown = items.filter((r) => recentView.filter === "all" || groupOf(r) === recentView.filter);
  const visible = recentView.expanded ? shown : shown.slice(0, COLLAPSED_ROWS);
  $("recent").classList.toggle("expanded", recentView.expanded);
  $("recent").innerHTML = visible.map((r) => `<li data-handle="${esc(r.handle)}" title="@${esc(r.handle)}">
      <span class="who">${esc(r.profile.name || r.handle)}</span>
      <span class="co">${esc(r.company?.name || "")}</span>${badgeHtml(r, { short: true })}</li>`).join("");
  const more = $("recent-more");
  more.hidden = shown.length <= COLLAPSED_ROWS;
  more.textContent = recentView.expanded ? "Show fewer" : `Show all ${shown.length}`;
}

$("filters").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  recentView.filter = b.dataset.filter;
  recentView.expanded = false;
  renderRecent();
});
$("recent-more").addEventListener("click", () => {
  recentView.expanded = !recentView.expanded;
  renderRecent();
});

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
  if (ch.auth) renderAuth();
  if (ch.recent) renderRecent();
  const { focus } = await chrome.storage.session.get("focus");
  if (focus && ch[`p:${focus.toLowerCase()}`]) renderDetail(focus);
});

await loadSettings();
await renderRecent();
const { focus } = await chrome.storage.session.get("focus");
if (focus) renderDetail(focus);
