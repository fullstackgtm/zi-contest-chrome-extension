// Fictional companies and people for sample mode and the offline demo page.
// None of this is ZoomInfo data; the UI labels it "Sample data (not ZoomInfo)".

export const SAMPLE_COMPANIES = [
  { id: "s-1", name: "Northwind Analytics", domain: "northwind.io", aliases: ["northwindhq"], employees: 38,
    revenueUsd: 6_500_000, industry: "Software", subIndustries: ["Business Intelligence (BI) Software"], hq: "Austin, TX, US",
    description: "Product analytics for B2B SaaS teams." },
  { id: "s-2", name: "Globex Corporation", domain: "globex.com", aliases: ["globexcorp"], employees: 48_000,
    revenueUsd: 21_400_000_000, industry: "Software", subIndustries: ["Enterprise Software"], hq: "Seattle, WA, US",
    description: "Enterprise cloud and data platform." },
  { id: "s-3", name: "Brightline Growth", domain: "brightline.agency", aliases: ["brightlinegrowth"], employees: 24,
    revenueUsd: 3_100_000, industry: "Business Services", subIndustries: ["Advertising & Marketing Services"], hq: "Brooklyn, NY, US",
    description: "Demand-gen agency for seed to Series B startups." },
  { id: "s-4", name: "Pinecrest Capital", domain: "pinecrest.vc", aliases: ["pinecrestvc"], employees: 14,
    revenueUsd: null, industry: "Finance", subIndustries: ["Venture Capital & Private Equity"], hq: "Menlo Park, CA, US",
    description: "Seed and Series A venture capital." },
  { id: "s-5", name: "Tessera Health", domain: "tesserahealth.com", aliases: ["tessera"], employees: 640,
    revenueUsd: 112_000_000, industry: "Hospitals & Physicians Clinics", subIndustries: ["Healthcare Software"], hq: "Boston, MA, US",
    description: "Care coordination software for health systems." },
  { id: "s-6", name: "Initech", domain: "initech.com", aliases: [], employees: 2_300,
    revenueUsd: 540_000_000, industry: "Software", subIndustries: ["Financial Software"], hq: "Dallas, TX, US",
    description: "Payments and reconciliation software." },
];

export const SAMPLE_PEOPLE = [
  { name: "Maya Okafor", domain: "northwind.io", title: "Co-founder & CEO", seniority: "C-Level", department: "C-Suite" },
  { name: "Daniel Reyes", domain: "globex.com", title: "VP, Revenue Operations", seniority: "VP-Level", department: "Operations" },
  { name: "Priya Natarajan", domain: "brightline.agency", title: "Founder", seniority: "C-Level", department: "C-Suite" },
  { name: "Sam Whitfield", domain: "pinecrest.vc", title: "General Partner", seniority: "C-Level", department: "Finance" },
  { name: "Lena Brandt", domain: "tesserahealth.com", title: "Director of Demand Generation", seniority: "Director", department: "Marketing" },
];
