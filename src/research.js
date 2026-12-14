import "./model.js";

const names = {
  overview: "enrich_companies", leaders: "search_contacts", news: "search_scoops",
  intent: "search_intent", growth: "enrich_company_signals",
};
const fields = ["name", "website", "employeeCount", "revenue", "industries", "primaryIndustry", "city", "state", "country", "description"];
const hasAll = (schema, args) => (schema.required ?? []).every(key => Object.hasOwn(args, key));

function idFor(field, id) {
  if (!field || (field.type && !["string", "number", "integer"].includes(field.type))) return null;
  const numeric = ["integer", "number"].includes(field.type);
  const value = numeric ? Number(id) : String(id);
  return numeric && !Number.isSafeInteger(value) ? null : value;
}

// Bind scope and validate required inputs against the account's actual schema.
// Never offer a tool that could fall back to a global search.
export function requestFor(tool, company, kind) {
  if (!tool || tool.name !== names[kind] || !company?.id) return null;
  const schema = tool.inputSchema || {};
  const args = {};
  let scoped = false;
  for (const [key, spec] of Object.entries(schema.properties || {})) {
    if (/^company_?id(s|list)?$/i.test(key)) {
      const array = spec.type === "array" || !!spec.items;
      const value = idFor(array ? spec.items : spec, company.id);
      if (value == null) return null;
      args[key] = array ? [value] : value;
      scoped = true;
    } else if (key === "companies" && spec.type === "array") {
      const item = spec.items || {};
      const field = ["companyId", "id"].find(f => item.properties?.[f]);
      if (!field) continue;
      const id = idFor(item.properties[field], company.id);
      if (id == null || !hasAll(item, { [field]: id })) return null;
      args[key] = [{ [field]: id }];
      scoped = true;
    } else if (key === "userIntent") args[key] = "Research this employer for a LinkedX company profile";
    else if (key === "pageSize") {
      const size = Math.min(spec.maximum ?? 25, kind === "leaders" ? 25 : 5);
      if (size < (spec.minimum ?? 1)) return null;
      args[key] = size;
    } else if (key === "requiredFields" && kind === "overview" && spec.type === "array") {
      const allowed = fields.filter(f => !spec.items?.enum || spec.items.enum.includes(f));
      if (allowed.length) args[key] = allowed;
    } else if (key === "managementLevel" && kind === "leaders" && spec.items?.enum) {
      const levels = spec.items.enum.filter(x => /c.level|executive|vp|vice president|director|owner/i.test(x));
      if (levels.length) args[key] = levels;
    }
  }
  return scoped && hasAll(schema, args) ? args : null;
}

// A declared price always takes precedence. Unrecognized prices require
// explicit review, including when a previously free tool changes its terms.
export function toolCredits(tool) {
  if (!tool) return null;
  if (Object.hasOwn(tool._meta || {}, "creditsPerRequest")) {
    const price = tool._meta.creditsPerRequest;
    return Number.isFinite(price) && price >= 0 ? price : null;
  }
  if (["search_companies", "search_contacts"].includes(tool.name)) return 0;
  return tool.name === "enrich_companies" ? 1 : null;
}

export function reportOptions(tools, company) {
  const options = {};
  for (const [kind, name] of Object.entries(names)) {
    const tool = tools.find(t => t.name === name);
    const args = requestFor(tool, company, kind);
    if (!args) continue;
    const credits = toolCredits(tool);
    options[kind] = { credits, source: name, ...(kind === "leaders" ? { pageSize: args.pageSize } : {}) };
  }
  return options;
}

export function leaders(people, company) {
  const seen = new Set();
  return people.filter(p => {
    if (String(p.companyId) !== String(company.id) || !p.name ||
        !globalThis.LinkedXModel.seniorities(p.title).some(x => ["Executive", "VP", "Director"].includes(x))) return false;
    const key = p.name + "|" + p.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 6).map(({ name, title }) => ({ name, title }));
}

export function signalRows(payload, companyId, kind) {
  const results = new Map();
  const fields = {
    news:["scoopTitle","headline","title","scoopDescription","scoopText","description","summary"],
    intent:["topicName","topic","intentTopic","intentTopicName","topicDisplayName"],
    growth:["signalName","signalType","signal","title","description","signalDescription","summary"],
  }[kind] || [];
  function visit(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > 8 || results.size >= 6) return;
    const id = obj.companyId ?? obj.company?.id ?? obj.attributes?.companyId ?? obj.attributes?.company?.id;
    if (id != null && String(id) !== String(companyId)) return;
    const text = keys => keys.map(k => obj[k]?.name ?? obj[k]).filter(x=>typeof x==="string" || typeof x==="number").map(String).filter(Boolean);
    const [title, ...extra] = text(fields);
    const date = text(["publishedDate","date","publishDate","scoopDate","lastUpdated"])[0];
    const score = text(["intentScore","signalScore","score","strength"])[0];
    if (title) results.set(title,{title:title.slice(0,240),detail:[date?.slice(0,10),score && "Score " + score,extra.find(x=>x!==title)?.slice(0,280)].filter(Boolean).join(" · ")});
    for (const [key,value] of Object.entries(obj)) {
      if (["company","links","meta","pagination","provenance"].includes(key)) continue;
      if (kind==="growth" && /^(employee|headcount|revenue|hiring).*growth/i.test(key) && typeof value === "number") {
        results.set(key,{title:key.replace(/([a-z])([A-Z])/g,"$1 $2"), detail:String(value)});
      }
      visit(value,depth+1);
    }
  }
  visit(payload,0);
  return [...results.values()].slice(0,5);
}

export async function research(zi, company, kind, reviewedTool) {
  const tool = reviewedTool ?? (await zi.listTools()).find(t=>t.name===names[kind]);
  const args = requestFor(tool, company, kind);
  if (!args) return { unavailable:true };
  const rows = await zi.queryCompany(tool.name, args, company, kind);
  return { rows, source:tool.name };
}
