// Turn what an X profile shows (bio, website, affiliation badge) into ranked
// guesses about the company the person works for. Pure: no network, no ZoomInfo.
//
// Each candidate records where it came from, so the side panel can show the
// chain "website field -> acme.com -> ZoomInfo company".

// Hosts that say nothing about an employer: link hubs, newsletters, code hosts.
const PERSONAL_HOSTS = new Set([
  "linktr.ee", "bio.link", "beacons.ai", "carrd.co", "substack.com", "medium.com",
  "github.com", "github.io", "gitlab.com", "youtube.com", "youtu.be", "instagram.com",
  "tiktok.com", "linkedin.com", "x.com", "twitter.com", "t.co", "calendly.com",
  "notion.site", "gumroad.com", "patreon.com", "buymeacoffee.com", "ko-fi.com",
  "about.me", "wordpress.com", "blogspot.com", "threads.net", "bsky.app",
  "google.com", "docs.google.com", "vercel.app", "netlify.app", "lu.ma", "beehiiv.com",
]);

const ROLE_WORDS =
  "founder|co-?founder|ceo|cto|cfo|coo|cmo|cro|vp|svp|evp|head|director|lead|manager|" +
  "engineer|partner|principal|president|chief|gm|growth|marketing|sales|product|design|" +
  "investor|gp|advisor|building|building at|working at|working on|prev|ex|formerly";

export function hostOf(url) {
  if (!url) return null;
  let s = String(url).trim();
  if (!/^[a-z]+:\/\//i.test(s)) s = "https://" + s;
  try {
    return new URL(s).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

// Registrable-ish domain: keep the last two labels, or three for co.uk-style suffixes.
export function rootDomain(host) {
  if (!host) return null;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const twoLevel = /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2;
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

export function isPersonalHost(host) {
  if (!host) return true;
  const root = rootDomain(host);
  return PERSONAL_HOSTS.has(host) || PERSONAL_HOSTS.has(root);
}

const pastWord = /\b(?:prev(?:ious(?:ly)?)?|former(?:ly)?|ex|retired|alum(?:ni)?|used to work)\b/i;
const currentClause = /[|;\n•·]|[.!?,]\s+|\b(?:now|currently|today)\b/i;
function pastAt(bio, index) {
  return pastWord.test(bio.slice(Math.max(0, index - 90), index).split(currentClause).at(-1));
}
export function currentBio(bio) {
  return String(bio || "").split(currentClause).map(part => part.split(pastWord)[0]).join(" ");
}

// Domains written inline in the bio ("building acme.dev").
function bioDomains(bio) {
  const out = [];
  const re = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|io|ai|co|dev|app|so|xyz|net|org|tech|cloud|inc|vc|agency|studio|uk|de|fr)\b)(?:\/\S*)?/gi;
  for (const m of bio.matchAll(re)) out.push({ url: m[1], past: pastAt(bio, m.index) });
  return out;
}

// "@acme" mentions next to a role word ("CEO @acme", "prev @bigco").
function bioMentions(bio) {
  const out = [];
  const re = new RegExp(`(?:^|[\\s,(|/·•&])(${ROLE_WORDS})?\\s*(?:at\\s+|of\\s+(?=@)|@)\\s*@?([A-Za-z0-9_]{2,30})`, "gi");
  for (const m of bio.matchAll(re)) {
    const role = (m[1] || "").toLowerCase();
    const raw = m[0];
    if (!raw.includes("@") && !role) continue; // plain "at" needs a role word
    const past = pastWord.test(role) || pastAt(bio, m.index + 1);
    out.push({ handle: m[2], role, past });
  }
  return out;
}

// "Head of Growth at Acme Corp" -> "Acme Corp"
function bioAtNames(bio) {
  const out = [];
  const re = new RegExp(`\\b(${ROLE_WORDS})\\b[^.@|\\n]{0,30}?\\bat\\s+([\\w&.'-]+(?:\\s+[\\w&.'-]+){0,3})`, "gi");
  for (const m of bio.matchAll(re)) {
    const role = m[1].toLowerCase();
    // Keep capitalized words, stopping at sentence end: "Tessera Health. Opinions" -> "Tessera Health".
    const words = [];
    for (const w of m[2].split(/\s+/)) {
      if (!/^[A-Z0-9]/.test(w)) break;
      words.push(w.replace(/[.,;:!]+$/, ""));
      if (/[.,;:!]$/.test(w)) break;
    }
    if (words.length) out.push({ name: words.join(" "), role, past: pastWord.test(role) || pastAt(bio, m.index) });
  }
  return out;
}

// Brand handles wrap the name: getsentry, northwindhq, useattio, base44app.
const HANDLE_PREFIX = /^(get|use|try|join|meet|hey|hello|with|go|its|the)(?=[a-z0-9]{3,})/i;
const HANDLE_SUFFIX = /(_?(hq|app|inc|labs?|team|official|global|corp)|_)+$/i;
export function handleVariants(handle) {
  const h = String(handle || "").replace(/^@/, "");
  const out = new Set();
  const noPre = h.replace(HANDLE_PREFIX, "");
  for (const base of [h, noPre]) {
    const trimmed = base.replace(HANDLE_SUFFIX, "");
    if (trimmed.length >= 3) out.add(trimmed);
  }
  out.delete(h);
  return [...out];
}

export function cleanName(s) {
  return String(s || "")
    .replace(/\((?:yc|ycombinator|y combinator|techstars|a16z speedrun|sv angel)?\s*[ws]?\d{2,4}\)|\((?:hiring|we'?re hiring|backed by[^)]*)\)/gi, "")
    .replace(/\b(?:yc|y combinator)\s+[ws]\d{2,4}\b/gi, "")
    .replace(/[\s,|·—-]+$/, "").trim();
}

// "Jane Doe | Acme", "Jane @ Acme", "Jane (Acme)" in the display name.
function nameEmployer(displayName) {
  const m = /^[^|@(]{2,40}?\s*(?:\||@|\(|·|—|-\s)\s*([A-Z][\w&.' -]{1,40}?)\)?\s*$/.exec(displayName || "");
  return m ? m[1].trim() : null;
}

/**
 * @param {{handle:string, name?:string, bio?:string, website?:string, affiliation?:{name?:string, handle?:string}}} profile
 * @returns {Array<{kind:'domain'|'name', value:string, confidence:number, source:string, evidence:string}>}
 */
export function companyCandidates(profile) {
  const bio = profile.bio || "";
  const seen = new Map();
  const add = (c) => {
    // "Jog (YC W27)" -> "Jog"; ZoomInfo doesn't know accelerator batches.
    if (c.kind === "name") c = { ...c, value: cleanName(c.value) };
    if (!c.value || c.value.length < 2) return;
    const key = `${c.kind}:${c.value.toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev || prev.confidence < c.confidence) seen.set(key, c);
  };

  const linked = profile.linked || {};
  const linkedSite = (h) => {
    const host = hostOf(linked[String(h || "").toLowerCase()]?.website);
    return host && !isPersonalHost(host) ? rootDomain(host) : null;
  };

  // X's gold check: the account is itself a business (Attio, Supermicro, …).
  const isBusiness = /business/i.test(profile.verifiedType || "");
  if (isBusiness && profile.name) {
    add({ kind: "name", value: profile.name, confidence: 0.9, source: "Verified business account",
      evidence: `X marks @${profile.handle} as a verified organization` });
  }

  const affSite = linkedSite(profile.affiliation?.handle);
  if (affSite) {
    add({ kind: "domain", value: affSite, confidence: 0.97, source: "X affiliation badge → its website",
      evidence: `Affiliated with @${profile.affiliation.handle}, whose website is ${affSite}` });
  }

  if (profile.affiliation?.name) {
    // The badge proves the affiliation, but a bare name search can land on a
    // namesake ("Anomaly" → an ad agency, not anoma.ly). When we can see the
    // affiliate's account and it shows no website, rank the name below the
    // concrete website clues (the products they say they're building).
    const aff = linked[String(profile.affiliation.handle || "").toLowerCase()];
    const siteless = aff && !affSite;
    add({ kind: "name", value: profile.affiliation.name, confidence: siteless ? 0.78 : 0.95, source: "X affiliation badge",
      evidence: `Verified affiliation: ${profile.affiliation.name}${siteless ? " (its X account shows no website)" : ""}` });
  }

  const webHost = hostOf(profile.website);
  if (webHost && !isPersonalHost(webHost)) {
    // A personal site (janedoe.com) also lands here; ZoomInfo returning nothing
    // for it simply drops it, and the next candidate wins.
    add({ kind: "domain", value: rootDomain(webHost), confidence: isBusiness ? 0.95 : 0.8, source: "X profile website",
      evidence: `Website field: ${profile.website}` });
  }

  for (const m of bioMentions(bio)) {
    const conf = m.past ? 0.3 : m.role ? 0.75 : 0.55;
    const src = m.past ? "Bio mention (past role)" : "Bio mention";
    const ev = `Bio: "${snippet(bio, m.handle)}"`;
    const site = linkedSite(m.handle);
    if (site) add({ kind: "domain", value: site, confidence: Math.min(0.9, conf + 0.12), source: `${src} → @${m.handle}'s website`, evidence: ev });
    const lname = linked[m.handle.toLowerCase()]?.name;
    if (lname) add({ kind: "name", value: lname, confidence: conf, source: `${src} → @${m.handle}'s name`, evidence: ev });
    add({ kind: "name", value: m.handle, confidence: conf - 0.05, source: src, evidence: ev });
    for (const v of handleVariants(m.handle)) add({ kind: "name", value: v, confidence: conf - 0.1, source: `${src} (handle as brand)`, evidence: ev });
  }

  const fromName = nameEmployer(cleanName(profile.name));
  if (fromName) {
    add({ kind: "name", value: fromName, confidence: 0.6, source: "Display name", evidence: `Name: "${profile.name}"` });
  }
  for (const n of bioAtNames(bio)) {
    add({ kind: "name", value: n.name, confidence: n.past ? 0.3 : 0.7, source: n.past ? "Bio role (past)" : "Bio role",
      evidence: `Bio: "${snippet(bio, n.name)}"` });
  }
  for (const { url: d, past } of bioDomains(bio)) {
    const host = hostOf(d);
    if (host && !isPersonalHost(host)) {
      add({ kind: "domain", value: rootDomain(host), confidence: past ? 0.3 : 0.65, source: past ? "Domain in bio (past)" : "Domain in bio",
        evidence: `Bio: "${snippet(bio, d)}"` });
    }
  }

  // "@raindrop_ai" names its own domain. Only a guess: it counts only if
  // ZoomInfo has exactly raindrop.ai (strict).
  const guessFrom = (h, conf, source, evidence) => {
    const m = /^([a-z0-9]{3,})_(ai|io|dev|app|co|so|xyz|tech)$/i.exec(String(h || ""));
    if (m) add({ kind: "domain", value: `${m[1]}.${m[2]}`.toLowerCase(), confidence: conf, source: `${source} (handle as domain)`, evidence, strict: true });
  };
  if (profile.affiliation?.handle) guessFrom(profile.affiliation.handle, 0.9, "X affiliation badge", `Affiliated with @${profile.affiliation.handle}`);
  for (const m of bioMentions(bio)) {
    const conf = m.past ? 0.3 : m.role ? 0.75 : 0.55;
    guessFrom(m.handle, conf - 0.05, m.past ? "Bio mention (past role)" : "Bio mention", `Bio: "${snippet(bio, m.handle)}"`);
  }

  // A domain that spells a name we also found (atlan.com and "Atlan") is the
  // sharper clue: a name search can return any company called that.
  const all = [...seen.values()];
  for (const d of all.filter((c) => c.kind === "domain")) {
    const label = squash(d.value.split(".")[0]);
    const agree = all.filter((n) => n.kind === "name" && n.confidence > d.confidence &&
      [n.value, ...handleVariants(n.value)].some((v) => squash(v) === label));
    if (agree.length) {
      const top = agree.reduce((a, b) => (a.confidence >= b.confidence ? a : b));
      seen.set(`domain:${d.value.toLowerCase()}`, { ...d, confidence: Math.min(0.99, top.confidence + 0.02),
        source: `${d.source}, matching "${top.value}"` });
    }
  }

  return [...seen.values()].sort((a, b) => b.confidence - a.confidence);
}

const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function snippet(text, needle) {
  const i = text.toLowerCase().indexOf(String(needle).toLowerCase());
  if (i < 0) return text.slice(0, 80);
  const start = Math.max(0, i - 30);
  return (start > 0 ? "…" : "") + text.slice(start, i + needle.length + 30).trim() + (i + needle.length + 30 < text.length ? "…" : "");
}

/**
 * A name match that contradicts what we know. If the profile ties this name to
 * a domain (mailyard.ai for "Mailyard") and ZoomInfo had nothing on that
 * domain, then a "Mailyard" somewhere else (mailyard.com.cn) is a different
 * company. Returns the domain it conflicts with, or null.
 */
export function conflictingDomain(nameValue, company, missedDomains) {
  const name = squash(nameValue);
  const companyName = squash(company?.name);
  const have = rootDomain(hostOf(company?.domain) || "");
  for (const d of missedDomains || []) {
    const label = squash(String(d).split(".")[0]);
    if (label.length < 3) continue;
    const sameName = label === name || handleVariants(nameValue).some((v) => squash(v) === label) ||
      companyName.includes(label);
    if (sameName && rootDomain(d) !== have) return d;
  }
  return null;
}
