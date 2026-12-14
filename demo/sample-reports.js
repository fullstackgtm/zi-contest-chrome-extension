// Fictional, in-memory reports for the standalone file only. The installable
// extension and its service worker never import this adapter.
import { SAMPLE_COMPANIES, SAMPLE_PEOPLE } from "../data/sample.js";

const examples = new Map([
  ["s-1", {
    description: "Northwind helps B2B software teams measure which product features lead to renewals. Its Austin team sells directly to product and revenue leaders.",
    leaders: [{ name: "Jordan Ellis", title: "Co-founder & CTO" }],
    news: [{ title: "First sales leadership hire", detail: "The founders are moving from founder-led selling to a dedicated sales team in Austin." }],
    growth: [{ title: "38 employees", detail: "Up from 31 six months ago. Most new roles are in customer success and engineering." }],
  }],
  ["s-2", {
    description: "Globex builds cloud infrastructure and tools for managing data across distributed enterprise teams.",
    news: [{ title: "Revenue operations reorganization", detail: "A regional sales pilot gives account owners responsibility for renewals." }],
  }],
  ["s-3", {
    description: "Brightline runs demand generation and customer events for early-stage software companies. The agency recently opened a Brooklyn office.",
    leaders: [{ name: "Avery Martin", title: "Director of Client Services" }],
    news: [{ title: "Brooklyn office opens", detail: "The new team is seeking partners for its first customer event." }],
  }],
  ["s-4", { description: "Pinecrest backs seed and Series A companies. Its partners work directly with founders on early sales hiring and distribution." }],
  ["s-5", { description: "Tessera provides care coordination software for hospital systems. Its commercial team works with regional networks across the US." }],
  ["s-6", { description: "Initech provides businesses with software for payment reconciliation and financial reporting." }],
]);

export function createSampleReports() {
  const reports = new Map();
  return request => {
    const { type, companyId, kind, approvedCost } = request;
    const company = SAMPLE_COMPANIES.find(c => c.id === companyId);
    const sample = examples.get(companyId);
    if (!company || !sample) return { unavailable: true };
    const leaders = SAMPLE_PEOPLE.filter(p => p.domain === company.domain)
      .map(({ name, title }) => ({ name, title })).concat(sample.leaders ?? []);
    const options = { overview: { credits: 1 } };
    if (leaders.length) options.leaders = { credits: 0 };
    if (sample.news) options.news = { credits: null };
    if (sample.growth) options.growth = { credits: 1 };
    if (!reports.has(companyId)) reports.set(companyId, {});
    const cached = reports.get(companyId);
    if (type === "company:options") return { options, cached: structuredClone(cached) };
    if (!Object.hasOwn(options, kind)) return { unavailable: true };
    if (cached[kind]) return cached[kind];
    const { credits } = options[kind];
    if (credits !== 0 && approvedCost !== credits) return { review: true };
    const at = Date.now();
    cached[kind] = kind === "overview"
      ? { at, company: { id: companyId, description: sample.description } }
      : { at, rows: kind === "leaders" ? leaders : sample[kind] };
    return cached[kind];
  };
}
