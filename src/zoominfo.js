// Every ZoomInfo call in the extension goes through this module.
//
// Two backends with one interface:
//   sample: fixtures in data/sample.js. No network, no credits.
//   live:   the ZoomInfo MCP server (https://mcp.zoominfo.com/mcp) spoken to
//           directly as MCP over streamable HTTP (JSON-RPC 2.0).
//
// Each result carries `provenance` so the UI can say which tool returned which
// fact and when.

import { SAMPLE_COMPANIES, SAMPLE_PEOPLE } from "../data/sample.js";

export const ZI_MCP_URL = "https://mcp.zoominfo.com/mcp";
const PROTOCOL_VERSION = "2025-06-18";
const MIN_GAP_MS = 220; // under ZoomInfo's 5 requests a second
const MAX_429_RETRIES = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ZoomInfo industry IDs (from its `lookup` tool) behind each business kind.
export const KIND_INDUSTRIES = [
  { kind: "Agency", industries: ["bizservice.marketing", "bizservice.consulting", "bizservice.hr"] },
  { kind: "Investor", industries: ["finance.venturecapital"] },
  { kind: "Media", industries: ["media.news", "media.publishing"] },
];

/**
 * @typedef {{id?:string, name:string, domain?:string, employees?:number, revenueUsd?:number,
 *   industry?:string, subIndustries?:string[], hq?:string, description?:string,
 *   provenance:{source:string, tool?:string, args?:object, at:string}}} Company
 */

export function createZoomInfo(config) {
  return config.mode === "live" ? liveClient(config) : sampleClient();
}

// ---------------------------------------------------------------- sample

function sampleClient() {
  const prov = (tool, args) => ({ source: "Sample data (not ZoomInfo)", tool, args, at: new Date().toISOString() });
  return {
    mode: "sample",
    costsCredits: false,
    async listTools() {
      return [
        { name: "sample.company_lookup", description: "Fixture lookup by domain or name" },
        { name: "sample.person_lookup", description: "Fixture lookup by name and company" },
      ];
    },
    async lookupCompany(candidate) {
      const v = candidate.value.toLowerCase();
      const hit = SAMPLE_COMPANIES.find((c) =>
        candidate.kind === "domain"
          ? c.domain === v
          : c.name.toLowerCase() === v || c.aliases?.includes(v) || c.domain.split(".")[0] === v,
      );
      return hit ? { ...hit, provenance: prov("sample.company_lookup", { [candidate.kind]: candidate.value }) } : null;
    },
    async enrichCompany(company) {
      return company; // fixtures already carry industry
    },
    async searchPeople({ fullName, companyId }) {
      const people = SAMPLE_PEOPLE.filter((p) => p.name.toLowerCase() === fullName.toLowerCase())
        .map((p) => {
          const c = SAMPLE_COMPANIES.find((x) => x.domain === p.domain);
          return { id: p.name, name: p.name, title: p.title, companyId: c?.id || p.domain, companyName: c?.name || "",
            provenance: prov("sample.person_search", { fullName }) };
        })
        .filter((p) => !companyId || p.companyId === companyId);
      return { people, total: people.length };
    },
    async companyById(id) {
      const hit = SAMPLE_COMPANIES.find((c) => (c.id || c.domain) === id);
      return hit ? { ...hit, provenance: prov("sample.company_lookup", { id }) } : null;
    },
    async lookupPerson(fullName, company) {
      const hit = SAMPLE_PEOPLE.find((p) => p.name.toLowerCase() === fullName.toLowerCase() && p.domain === company.domain);
      return hit ? { ...hit, provenance: prov("sample.person_lookup", { name: fullName, domain: company.domain }) } : null;
    },
  };
}

// ---------------------------------------------------------------- live MCP

function liveClient(config) {
  const url = config.mcpUrl || ZI_MCP_URL;
  let sessionId = null;
  let nextId = 1;
  let toolsCache = null;

  // `config.getToken({ forceRefresh })` comes from the service worker's OAuth
  // session; a plain `config.token` still works for tests and pasted tokens.
  const getToken = config.getToken || (async () => config.token);

  // ZoomInfo allows 5 requests a second per user and answers a burst with 429.
  // A timeline sizes many authors at once, so every request waits its turn,
  // spaced out, and a 429 waits as long as the server asks and tries again.
  let queue = Promise.resolve();
  let lastAt = 0;
  function throttled(fn) {
    const run = queue.then(async () => {
      const wait = lastAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastAt = Date.now();
      return fn();
    });
    queue = run.catch(() => {});
    return run;
  }

  async function post(body, forceRefresh) {
    for (let attempt = 0; ; attempt++) {
      const res = await throttled(() => postOnce(body, forceRefresh));
      if (res.status !== 429 || attempt >= MAX_429_RETRIES) return res;
      const after = Number(res.headers.get("Retry-After"));
      await sleep((after > 0 ? after * 1000 : 1000) * (attempt + 1));
    }
  }

  async function postOnce(body, forceRefresh) {
    const token = await getToken({ forceRefresh });
    if (!token) throw new ZiError("auth", "Not signed in to ZoomInfo. Use \"Sign in with ZoomInfo\" in the side panel.");
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        ...(sessionId ? { "Mcp-Session-Id": sessionId, "MCP-Protocol-Version": PROTOCOL_VERSION } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  async function rpc(method, params, { notify = false } = {}) {
    const body = { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
    const id = notify ? undefined : nextId++;
    if (!notify) body.id = id;
    let res = await post(body, false);
    // Expired access token: refresh once and retry.
    if (res.status === 401) res = await post(body, true);
    const sid = res.headers.get("Mcp-Session-Id");
    if (sid) sessionId = sid;
    if (res.status === 401 || res.status === 403) throw new ZiError("auth", `ZoomInfo MCP rejected the token (${res.status}). Sign in again.`);
    // Session ended on the server: start a new one and retry this request.
    if (res.status === 404 && sessionId && method !== "initialize") {
      sessionId = null;
      await ensureSession();
      return rpc(method, params, { notify });
    }
    if (!res.ok && res.status !== 202) throw new ZiError("http", `ZoomInfo MCP HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    if (notify) return null;
    const type = res.headers.get("Content-Type") || "";
    const msg = type.includes("text/event-stream") ? parseSse(await res.text(), id) : await res.json();
    if (msg?.error) throw new ZiError("rpc", `${method}: ${msg.error.message || JSON.stringify(msg.error)}`);
    return msg?.result;
  }

  // Lookups run concurrently; they must share one session, not each start one.
  let starting = null;
  function ensureSession() {
    if (sessionId) return Promise.resolve();
    starting ||= startSession().finally(() => { starting = null; });
    return starting;
  }

  async function startSession() {
    await rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "x-company-context", version: "0.1.0" },
    });
    await rpc("notifications/initialized", undefined, { notify: true });
  }

  async function listTools() {
    if (toolsCache) return toolsCache;
    await ensureSession();
    const tools = [];
    let cursor;
    do {
      const r = await rpc("tools/list", cursor ? { cursor } : {});
      tools.push(...(r?.tools || []));
      cursor = r?.nextCursor;
    } while (cursor);
    toolsCache = tools;
    return tools;
  }

  async function call(toolName, args) {
    await ensureSession();
    const r = await rpc("tools/call", { name: toolName, arguments: args });
    if (r?.isError) throw new ZiError("tool", `${toolName}: ${textOf(r).slice(0, 200)}`);
    return r;
  }

  async function pickTool(role) {
    const override = config.tools?.[role];
    const tools = await listTools();
    if (override) return tools.find((t) => t.name === override) || { name: override, inputSchema: {} };
    const pattern = role === "company"
      ? [/compan.*(enrich|lookup|get|search)|(enrich|lookup|search).*compan/i]
      : [/(contact|person|people).*(enrich|lookup|search)|(enrich|lookup|search).*(contact|person|people)/i];
    // Prefer enrich/lookup (exact match) over search.
    const ranked = tools.filter((t) => pattern.some((p) => p.test(t.name)))
      .sort((a, b) => score(b.name) - score(a.name));
    if (!ranked.length) throw new ZiError("config", `No ZoomInfo ${role} tool found. Pick one in Settings.`);
    return ranked[0];
  }

  return {
    mode: "live",
    costsCredits: true,
    listTools,
    // search_companies is free: name, headcount, revenue, HQ. No industry.
    // Free search, 5 results, then pick the one that really matches: same
    // domain for a domain candidate, a close name for a name candidate.
    async lookupCompany(candidate) {
      const tool = config.tools?.company || "search_companies";
      const args = candidate.kind === "domain"
        ? { companyWebsite: `https://www.${candidate.value}`, pageSize: 5 }
        : { companyName: candidate.value, pageSize: 5 };
      args.userIntent = "Size an X.com author's employer for a company-context badge";
      const r = await call(tool, args);
      const best = bestMatch(candidate, normalizeCompanies(payloadOf(r)));
      return best ? { ...best.company, matchScore: best.score, ...(best.ambiguous ? { matchAmbiguous: true } : {}), provenance: { source: "ZoomInfo MCP", tool, args, at: new Date().toISOString(), credits: 0 } } : null;
    },
    // The business kind (agency, investor, media) for free: search_companies is
    // free and filters by industry, so ask whether this one company ID comes
    // back under those industries. One call for most companies, a second or
    // third only to tell the kinds apart. enrich_companies would cost a credit.
    async classifyCompany(company) {
      const id = Number(company.id);
      if (!id) return null;
      const inIndustries = async (industryList) => {
        const r = await call("search_companies", { companyIdList: [id], industryList, pageSize: 1,
          userIntent: "Business kind of an X.com author's employer, for a context badge" });
        return normalizeCompanies(payloadOf(r)).some((c) => Number(c.id) === id);
      };
      const all = KIND_INDUSTRIES.flatMap((k) => k.industries);
      let kind = "Operator";
      if (await inIndustries(all)) {
        kind = KIND_INDUSTRIES.at(-1).kind;
        for (const k of KIND_INDUSTRIES.slice(0, -1)) if (await inIndustries(k.industries)) { kind = k.kind; break; }
      }
      return { kind, provenance: { source: "ZoomInfo MCP", tool: "search_companies", args: { companyIdList: [id], industryList: all }, at: new Date().toISOString(), credits: 0 } };
    },
    // Free contact search: people by full name (optionally at one company),
    // with job title and current employer. No emails or phones, so no credit.
    async searchPeople({ fullName, companyId }) {
      const args = { fullName, pageSize: 5, userIntent: "Find the employer and role of an X.com author for a context badge" };
      if (companyId) args.companyId = String(companyId);
      const payload = payloadOf(await call("search_contacts", args));
      const prov = { source: "ZoomInfo MCP", tool: "search_contacts", args, at: new Date().toISOString(), credits: 0 };
      return { people: normalizePeople(payload).map((p) => ({ ...p, provenance: prov })), total: totalOf(payload) };
    },
    // A company by its ZoomInfo ID, from the free search.
    async companyById(id) {
      const args = { companyId: String(id), pageSize: 1, userIntent: "Size an X.com author's employer for a company-context badge" };
      const c = normalizeCompanies(payloadOf(await call("search_companies", args)))[0];
      return c ? { ...c, provenance: { source: "ZoomInfo MCP", tool: "search_companies", args, at: new Date().toISOString(), credits: 0 } } : null;
    },
    // enrich_companies costs one credit per record not already under management.
    async enrichCompany(company) {
      const tool = "enrich_companies";
      const args = { companies: [{ companyId: company.id }],
        requiredFields: ["name", "website", "employeeCount", "revenue", "industries", "primaryIndustry", "city", "state", "country", "description"],
        userIntent: "Industry for an X.com author's employer (agency/investor detection)" };
      const c = normalizeCompany(payloadOf(await call(tool, args)));
      return c ? { ...c, provenance: { source: "ZoomInfo MCP", tool, args, at: new Date().toISOString(), credits: 1 } } : null;
    },
    async lookupPerson(fullName, company) {
      const tool = config.tools?.person || "enrich_contacts";
      const args = { contacts: [company.id ? { fullName, companyId: company.id } : { fullName, companyName: company.name }],
        requiredFields: ["firstName", "lastName", "jobTitle", "managementLevel", "jobFunction", "companyName"],
        userIntent: "Role of an X.com author at their employer, for a context badge" };
      const r = await call(tool, args);
      const p = normalizePerson(payloadOf(r));
      return p ? { ...p, provenance: { source: "ZoomInfo MCP", tool, args, at: new Date().toISOString() } } : null;
    },
  };
}

export class ZiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

function score(name) {
  return /enrich|lookup|get/i.test(name) ? 2 : 1;
}

// Fill a tool's declared input schema from the values we have, by property name.
// Unknown schemas get the values as given.
export function argsFor(tool, values) {
  const props = tool.inputSchema?.properties;
  if (!props || !Object.keys(props).length) return Object.fromEntries(Object.entries(values).filter(([, v]) => v));
  const out = {};
  for (const [key, spec] of Object.entries(props)) {
    const k = key.toLowerCase();
    let v;
    if (/website|domain|url/.test(k)) v = values.domain;
    else if (/first/.test(k)) v = values.firstName;
    else if (/last/.test(k)) v = values.lastName;
    else if (/full.?name|person|contact/.test(k)) v = values.fullName;
    else if (/compan.*id/.test(k)) v = values.companyId;
    else if (/compan|name|query|keyword/.test(k)) v = /compan/.test(k) && values.fullName ? values.name : (values.name ?? values.fullName);
    else if (/limit|page.?size|max/.test(k)) v = 1; // one record: keeps the credit cost to one match
    if (v == null || v === "") continue;
    out[key] = spec?.type === "array" ? [v] : v;
  }
  return out;
}

function parseSse(text, id) {
  let last = null;
  for (const block of text.split(/\n\n/)) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data);
      if (msg.id === id) return msg;
      last = msg;
    } catch { /* keep scanning */ }
  }
  return last;
}

function textOf(result) {
  return (result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
}

function payloadOf(result) {
  if (result?.structuredContent) return result.structuredContent;
  const t = textOf(result);
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

// Walk an arbitrary JSON payload for the first object that looks like a record.
function findRecord(node, looksRight, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecord(n, looksRight, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof node !== "object") return null;
  if (looksRight(node)) return node;
  for (const v of Object.values(node)) {
    const r = findRecord(v, looksRight, depth + 1);
    if (r) return r;
  }
  return null;
}

function pick(obj, re) {
  for (const [k, v] of Object.entries(obj)) if (re.test(k) && v != null && v !== "") return v;
  return undefined;
}

function num(v) {
  if (v == null) return undefined;
  if (typeof v === "number") return v;
  const n = Number(String(v).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function findRecords(node, looksRight, out = [], depth = 0) {
  if (!node || depth > 6 || out.length > 20) return out;
  if (Array.isArray(node)) {
    for (const n of node) findRecords(n, looksRight, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;
  if (looksRight(node)) {
    out.push(node);
    return out;
  }
  for (const v of Object.values(node)) findRecords(v, looksRight, out, depth + 1);
  return out;
}

const looksLikeCompany = (o) => {
  const keys = Object.keys({ ...o, ...(o.attributes || {}) });
  return keys.some((k) => /employee/i.test(k)) && keys.some((k) => /name/i.test(k));
};

export function normalizeCompanies(payload) {
  return findRecords(payload, looksLikeCompany).map((rec) => normalizeCompany(rec)).filter(Boolean);
}

export function normalizeCompany(payload) {
  const looks = (o) => {
    const keys = Object.keys({ ...o, ...(o.attributes || {}) });
    return keys.some((k) => /employee/i.test(k)) && keys.some((k) => /name/i.test(k));
  };
  const rec = findRecord(payload, looks);
  if (!rec) return null;
  const flat = { ...rec, ...(rec.attributes || {}) };
  const revenue = num(pick(flat, /^revenue$|revenue(in)?(usd|amount)?$/i));
  const industry = pick(flat, /^(primary)?industry$|industries/i);
  return {
    id: pick(flat, /^id$|companyid/i)?.toString(),
    name: pick(flat, /^(company)?name$/i),
    domain: (pick(flat, /website|domain/i) || "").toString().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] || undefined,
    employees: num(pick(flat, /employee(count)?$|employees/i)),
    // search_companies and enrich_companies both return revenue in plain USD.
    revenueUsd: revenue,
    industry: Array.isArray(industry) ? industry[0]?.name ?? industry[0] : industry?.name ?? industry,
    subIndustries: [].concat(flat.industries || pick(flat, /subindustr/i) || []).map((x) => x?.name ?? x),
    hq: [pick(flat, /^city$/i), pick(flat, /^state$/i), pick(flat, /^country$/i)].filter(Boolean).join(", ") || undefined,
    description: pick(flat, /description/i),
  };
}

// ------------------------------------------------------------ fuzzy matching

const LEGAL = /\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|sa|plc|pty|bv|oy|ab|holdings?|group|technologies|technology|tech|labs?|software|systems|hq|the|app|ai|io)\b/g;

export function normName(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(LEGAL, " ").replace(/\s+/g, " ").trim();
}

function bigrams(s) {
  const t = s.replace(/ /g, "");
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) || 0) + 1);
  return out;
}

/** 0..1: how alike two company names are, ignoring case, punctuation and legal suffixes. */
export function nameSimilarity(a, b) {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return 0;
  if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return 1;
  // "sentry" vs "functional software sentry": one name wholly inside the other.
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 4 && new RegExp(`\\b${short.replace(/ /g, "\\s?")}\\b`).test(long)) return 0.85;
  // "supermicro" = "super micro computer": the leading words joined up.
  const words = long.split(" ");
  for (let k = 2; k <= words.length; k++) if (words.slice(0, k).join("") === short.replace(/ /g, "")) return 0.85;
  // "demand" inside "demandbase", "newco" inside "newcomb": a different word.
  if (words.some((w) => w !== short && w.startsWith(short.replace(/ /g, "")))) return 0.4;
  const A = bigrams(x);
  const B = bigrams(y);
  let inter = 0;
  for (const [k, n] of A) inter += Math.min(n, B.get(k) || 0);
  const total = [...A.values()].reduce((p, n) => p + n, 0) + [...B.values()].reduce((p, n) => p + n, 0);
  return total ? (2 * inter) / total : 0;
}

const rootOf = (d) => String(d || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];

/** Picks the result that matches the candidate, or null if none is close enough. */
export function bestMatch(candidate, companies) {
  let best = null;
  const scores = [];
  for (const [i, c] of companies.entries()) {
    let score;
    if (candidate.kind === "domain") {
      const want = rootOf(candidate.value);
      const got = rootOf(c.domain);
      score = got && (got === want || got.endsWith(`.${want}`) || want.endsWith(`.${got}`)) ? 1
        : nameSimilarity(want.split(".")[0], c.name) >= 0.8 ? 0.75 : i === 0 ? 0.6 : 0;
    } else {
      score = Math.max(nameSimilarity(candidate.value, c.name), nameSimilarity(candidate.value, rootOf(c.domain).split(".")[0]));
    }
    // A guessed domain (raindrop.ai from @raindrop_ai) proves nothing unless
    // ZoomInfo has exactly that domain.
    if (candidate.strict && score < 1) score = 0;
    // Earlier results win ties: ZoomInfo ranks by relevance.
    score -= i * 0.01;
    scores.push({ company: c, score });
    if (!best || score > best.score) best = { company: c, score };
  }
  if (!best || best.score < (candidate.kind === "domain" ? 0.55 : 0.7)) return null;
  // By name alone, two different companies that both fit ("Atlan" the data
  // startup, "Atlan Holdings Berhad") mean we can't tell which one it is.
  if (candidate.kind === "name") {
    const rivals = scores.filter((s) => s !== scores.find((x) => x.company === best.company) &&
      s.score >= best.score - 0.1 && s.score >= 0.8 && rootOf(s.company.domain) !== rootOf(best.company.domain));
    if (rivals.length) best.ambiguous = true;
  }
  return best;
}

// search_contacts rows: { id, attributes: { firstName, lastName, jobTitle, company: { id, name } } }
export function normalizePeople(payload) {
  const rows = findRecords(payload, (o) => o?.type === "Contact" || (o?.attributes && "jobTitle" in o.attributes));
  return rows.map((r) => {
    const a = { ...r, ...(r.attributes || {}) };
    return {
      id: String(r.id ?? a.personId ?? ""),
      name: [a.firstName, a.lastName].filter(Boolean).join(" "),
      title: a.jobTitle || "",
      companyId: a.company?.id != null ? String(a.company.id) : "",
      companyName: a.company?.name || "",
      accuracy: a.contactAccuracyScore ?? null,
    };
  }).filter((p) => p.name);
}

function totalOf(payload) {
  const rec = findRecord(payload, (o) => o?.meta && "totalResults" in o.meta);
  return rec ? Number(rec.meta.totalResults) : undefined;
}

export function normalizePerson(payload) {
  const rec = findRecord(payload, (o) => Object.keys(o).some((k) => /title/i.test(k)) && Object.keys(o).some((k) => /name/i.test(k)));
  if (!rec) return null;
  const flat = { ...rec, ...(rec.attributes || {}) };
  return {
    name: [pick(flat, /^firstname$/i), pick(flat, /^lastname$/i)].filter(Boolean).join(" ") || pick(flat, /^(full)?name$/i),
    title: pick(flat, /^(job)?title$/i),
    seniority: pick(flat, /management.?level|seniority/i),
    department: pick(flat, /department|jobfunction/i),
  };
}
