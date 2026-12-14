// Fictional records shared by the installable extension and offline walkthrough.
import { SAMPLE_COMPANIES, SAMPLE_PEOPLE } from "../data/sample.js";
import { badgeFor } from "./classify.js";
import { companyCandidates } from "./resolve.js";
import { personName } from "./people.js";

export function sampleClient() {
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

// A localhost fixture must never invoke the live client, touch real lookup
// caches or replace the reader's data source, even while ZoomInfo is connected.
export async function demoProfile(profile, settings) {
  const zi = sampleClient();
  const out = { handle: profile.handle, mode: "sample", profile, at: Date.now() };
  for (const candidate of companyCandidates(profile)) {
    const company = await zi.lookupCompany(candidate);
    if (!company) continue;
    const name = personName(profile);
    const person = name ? await zi.lookupPerson(name, company) : null;
    return { ...out, status: "sized", candidate, company, badge: badgeFor(company, settings.me),
      person, personStatus: person ? "found" : "not-found" };
  }
  return { ...out, status: "unmatched" };
}
