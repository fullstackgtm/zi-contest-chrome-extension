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

  async function rpc(method, params, { notify = false } = {}) {
    const body = { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
    const id = notify ? undefined : nextId++;
    if (!notify) body.id = id;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      },
      body: JSON.stringify(body),
    });
    const sid = res.headers.get("Mcp-Session-Id");
    if (sid) sessionId = sid;
    if (res.status === 401 || res.status === 403) throw new ZiError("auth", `ZoomInfo MCP rejected the token (${res.status})`);
    if (!res.ok && res.status !== 202) throw new ZiError("http", `ZoomInfo MCP HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    if (notify) return null;
    const type = res.headers.get("Content-Type") || "";
    const msg = type.includes("text/event-stream") ? parseSse(await res.text(), id) : await res.json();
    if (msg?.error) throw new ZiError("rpc", `${method}: ${msg.error.message || JSON.stringify(msg.error)}`);
    return msg?.result;
  }

  async function ensureSession() {
    if (sessionId) return;
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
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
    async lookupCompany(candidate) {
      const tool = config.tools?.company || "search_companies";
      const args = candidate.kind === "domain"
        ? { companyWebsite: `https://www.${candidate.value}`, pageSize: 1 }
        : { companyName: candidate.value, pageSize: 1 };
      args.userIntent = "Size an X.com author's employer for a company-context badge";
      const r = await call(tool, args);
      const c = normalizeCompany(payloadOf(r));
      return c ? { ...c, provenance: { source: "ZoomInfo MCP", tool, args, at: new Date().toISOString(), credits: 0 } } : null;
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
      return p ? { ...p, provenance: { source: "ZoomInfo MCP", tool: tool.name, args, at: new Date().toISOString() } } : null;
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
