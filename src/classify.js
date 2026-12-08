// Firmographics -> the badge: a size tier, a business kind, and how close the
// author's company is to the reader's own. Pure.

export const TIERS = [
  { id: "solo", label: "Solo", max: 9 },
  { id: "startup", label: "Startup", max: 199 },
  { id: "midmarket", label: "Mid-market", max: 1999 },
  { id: "enterprise", label: "Enterprise", max: Infinity },
];

export function tierFor(employees) {
  if (employees == null || Number.isNaN(Number(employees))) return null;
  return TIERS.find((t) => Number(employees) <= t.max);
}

const KIND_RULES = [
  { kind: "Agency", re: /\b(agency|agencies|advertising|marketing services|public relations|consulting|consultancy|staffing|recruit|outsourc|creative services|lead generation services)\b/i },
  { kind: "Investor", re: /\b(venture capital|private equity|investment (firm|management)|angel)\b/i },
  { kind: "Media", re: /\b(media|publishing|newspaper|podcast|broadcast)\b/i },
];

export function kindFor(company) {
  if (company.kind) return company.kind; // from ZoomInfo's own industry filter
  const text = [company.industry, ...(company.subIndustries || []), company.description].filter(Boolean).join(" ");
  for (const r of KIND_RULES) if (r.re.test(text)) return r.kind;
  return "Operator";
}

export function compactCount(n) {
  if (n == null) return "?";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function compactMoney(usd) {
  if (usd == null) return null;
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(1)}B`;
  if (usd >= 1e6) return `$${Math.round(usd / 1e6)}M`;
  if (usd >= 1e3) return `$${Math.round(usd / 1e3)}k`;
  return `$${usd}`;
}

/**
 * Distance between the author's tier/kind and the reader's.
 * 'match' = same tier and kind, 'near' = one tier off, 'far' = otherwise.
 */
export function relevance(tierId, kind, me) {
  if (!tierId || !me?.tier) return "unknown";
  const a = TIERS.findIndex((t) => t.id === tierId);
  const b = TIERS.findIndex((t) => t.id === me.tier);
  const gap = Math.abs(a - b);
  const kindOk = !me.kind || me.kind === kind;
  if (gap === 0 && kindOk) return "match";
  if (gap <= 1) return "near";
  return "far";
}

export function badgeFor(company, me) {
  const tier = tierFor(company.employees);
  const kind = kindFor(company);
  return {
    tier: tier?.id ?? null,
    tierLabel: tier?.label ?? "Unknown size",
    kind,
    employeesLabel: compactCount(company.employees),
    revenueLabel: compactMoney(company.revenueUsd),
    relevance: relevance(tier?.id, kind, me),
    pastEmployer: (me?.pastEmployers || []).some((p) => sameCompany(p, company)),
  };
}

function norm(s) {
  return String(s || "").toLowerCase().replace(/\b(inc|llc|ltd|corp|corporation|co|gmbh)\b\.?/g, "").replace(/[^a-z0-9]/g, "");
}

export function sameCompany(entry, company) {
  const e = norm(entry);
  if (!e) return false;
  return e === norm(company.name) || e === norm(company.domain) || e === norm(String(company.domain || "").split(".")[0]);
}
