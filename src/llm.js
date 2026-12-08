// On-device employer extraction with Chrome's built-in model (Gemini Nano,
// Prompt API). Used when the rules in resolve.js find nothing solid: bios like
// "building the future of payments over at stripe" or "eng @ the bird app".
//
// Runs locally: no API key, no cost, and the profile never leaves the machine.
// The Prompt API needs a document: extension service workers can see
// `LanguageModel` but get "unavailable" from it. So this module runs in the
// offscreen page (offscreen/ai.html), and the service worker asks it by
// message. The first model download needs a click, so the side panel starts it.
//
// Its answer is only a guess. ZoomInfo still has to return a company that
// fuzzy-matches it (zoominfo.js bestMatch), and the panel labels it as AI.

const LANG = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };

export const LLM_SCHEMA = {
  type: "object",
  properties: {
    employer: { type: ["string", "null"], description: "Current employer or own company, official name" },
    domain: { type: ["string", "null"], description: "Employer's website domain if known, like acme.com" },
    isCompanyAccount: { type: "boolean", description: "The account itself is a company, product or brand" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["employer", "domain", "isCompanyAccount", "confidence"],
};

const SYSTEM = `You read public X (Twitter) profiles and name the organization the person currently works for or runs.
Rules:
- If the account itself is a company, product or brand, return that company and set isCompanyAccount true.
- "@handle" mentions after a role (CEO @acme, eng at @acme) usually name the employer. Linked accounts give the real company name and website.
- Ignore past roles (ex-, prev, formerly), investors' portfolio companies, schools, and communities.
- A personal website or link hub (linktr.ee, substack, github) is not an employer.
- If nothing points to an employer, return employer null and confidence 0. Never guess from the person's name alone.
- domain: only when the website or a linked account shows it, else null.`;

export function profileText(p) {
  const lines = [
    `Display name: ${p.name || ""}`,
    `Handle: @${p.handle}`,
    `Bio: ${p.bio || "(empty)"}`,
    `Website: ${p.website || "(none)"}`,
    p.location ? `Location: ${p.location}` : "",
    p.verifiedType ? `X verification: ${p.verifiedType}` : "",
    p.affiliation?.name ? `X affiliation badge: ${p.affiliation.name}` : "",
  ];
  for (const [h, l] of Object.entries(p.linked || {})) {
    lines.push(`Linked account @${h}: name "${l.name || ""}", website ${l.website || "(none)"}${l.bio ? `, bio "${l.bio}"` : ""}`);
  }
  return lines.filter(Boolean).join("\n");
}

/** "available" | "downloadable" | "downloading" | "unavailable" | "unsupported" */
export async function llmAvailability() {
  if (typeof LanguageModel === "undefined") return "unsupported";
  try {
    return await LanguageModel.availability(LANG);
  } catch {
    return "unavailable";
  }
}

let base = null;
async function session() {
  if (!base) base = await LanguageModel.create({ ...LANG, initialPrompts: [{ role: "system", content: SYSTEM }] });
  return base.clone();
}

/** Asks the on-device model. Returns null when it isn't available or finds nothing. */
export async function extractEmployer(profile, { timeoutMs = 15000 } = {}) {
  if ((await llmAvailability()) !== "available") return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let s;
  try {
    s = await session();
    const raw = await s.prompt(profileText(profile), { responseConstraint: LLM_SCHEMA, signal: ctrl.signal });
    return parseAnswer(raw);
  } catch {
    base = null; // a broken session shouldn't stick around
    return null;
  } finally {
    clearTimeout(timer);
    s?.destroy?.();
  }
}

export function parseAnswer(raw) {
  let j;
  try {
    j = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  const employer = typeof j?.employer === "string" ? j.employer.trim() : "";
  if (!employer || /^(none|null|unknown|n\/a|self.?employed|freelance)$/i.test(employer)) return null;
  const domain = typeof j.domain === "string" ? j.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] : "";
  const confidence = Math.max(0, Math.min(1, Number(j.confidence) || 0));
  if (confidence < 0.35) return null;
  return { employer, domain: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : "", isCompanyAccount: !!j.isCompanyAccount, confidence };
}

/** Candidates in resolve.js's shape. Ranked below the explicit signals. */
export function llmCandidates(answer) {
  if (!answer) return [];
  const conf = 0.35 + 0.3 * answer.confidence; // 0.35..0.65
  const evidence = `On-device AI read the profile: ${answer.employer}${answer.isCompanyAccount ? " (the account itself)" : ""}, ${Math.round(answer.confidence * 100)}% sure`;
  const out = [];
  if (answer.domain) out.push({ kind: "domain", value: answer.domain, confidence: conf + 0.02, source: "On-device AI (Gemini Nano)", evidence });
  out.push({ kind: "name", value: answer.employer, confidence: conf, source: "On-device AI (Gemini Nano)", evidence });
  return out;
}

// ------------------------------------------------ company name → its website

// Second job: a name search ("Sentry") can land on the wrong company
// (sentry.com instead of sentry.io). The model usually knows a well-known
// company's website. Its answer is checked strictly: ZoomInfo has to have a
// company on exactly that domain, so a made-up domain costs one free search.

export const DOMAIN_SCHEMA = {
  type: "object",
  properties: {
    domain: { type: ["string", "null"], description: "The company's official website domain, like stripe.com, or null if you don't know it" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["domain", "confidence"],
};

const DOMAIN_SYSTEM = `You know company websites. Given a company name and where it was mentioned, answer with that company's official website domain.
Rules:
- Use the mention to pick the right company: a developer tool, a payments company, a VC firm.
- Answer the main domain only (stripe.com, sentry.io, a16z.com), no paths or subdomains.
- If you don't know it, return domain null and confidence 0. Don't build a domain from the name.`;

export function domainPrompt(name, context) {
  return `Company name: ${name}\nMentioned in: ${String(context || "").slice(0, 600) || "(no context)"}`;
}

let domainBase = null;
export async function companyDomain(name, context, { timeoutMs = 10000 } = {}) {
  if (!name || (await llmAvailability()) !== "available") return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let s;
  try {
    if (!domainBase) domainBase = await LanguageModel.create({ ...LANG, initialPrompts: [{ role: "system", content: DOMAIN_SYSTEM }] });
    s = await domainBase.clone();
    return parseDomainAnswer(await s.prompt(domainPrompt(name, context), { responseConstraint: DOMAIN_SCHEMA, signal: ctrl.signal }));
  } catch {
    domainBase = null;
    return null;
  } finally {
    clearTimeout(timer);
    s?.destroy?.();
  }
}

export function parseDomainAnswer(raw) {
  let j;
  try {
    j = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  const domain = typeof j?.domain === "string"
    ? j.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0] : "";
  const confidence = Math.max(0, Math.min(1, Number(j?.confidence) || 0));
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || confidence < 0.5) return null;
  return { domain, confidence };
}
