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

// Domains written inline in the bio ("building acme.dev").
function bioDomains(bio) {
  const out = [];
  const re = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|io|ai|co|dev|app|so|xyz|net|org|tech|cloud|inc|vc|agency|studio|uk|de|fr)\b)(?:\/\S*)?/gi;
  for (const m of bio.matchAll(re)) out.push(m[1]);
  return out;
}

// "@acme" mentions next to a role word ("CEO @acme", "prev @bigco").
function bioMentions(bio) {
  const out = [];
  const re = new RegExp(`(?:^|[\\s,(|/·•])(${ROLE_WORDS})?\\s*(?:at\\s+|@)\\s*@?([A-Za-z0-9_]{2,30})`, "gi");
  for (const m of bio.matchAll(re)) {
    const role = (m[1] || "").toLowerCase();
    const raw = m[0];
    if (!raw.includes("@") && !role) continue; // plain "at" needs a role word
    const past = /^(prev|ex|formerly)$/.test(role) || /\b(prev|ex|formerly)\b[^@]{0,12}$/i.test(bio.slice(0, m.index + 1));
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
    if (words.length) out.push({ name: words.join(" "), role, past: /^(prev|ex|formerly)$/.test(role) });
  }
  return out;
}

/**
 * @param {{handle:string, name?:string, bio?:string, website?:string, affiliation?:{name?:string, handle?:string}}} profile
 * @returns {Array<{kind:'domain'|'name', value:string, confidence:number, source:string, evidence:string}>}
 */
export function companyCandidates(profile) {
  const bio = profile.bio || "";
  const seen = new Map();
  const add = (c) => {
    const key = `${c.kind}:${c.value.toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev || prev.confidence < c.confidence) seen.set(key, c);
  };

  if (profile.affiliation?.name) {
    add({ kind: "name", value: profile.affiliation.name, confidence: 0.95, source: "X affiliation badge",
      evidence: `Verified affiliation: ${profile.affiliation.name}` });
  }

  const webHost = hostOf(profile.website);
  if (webHost && !isPersonalHost(webHost)) {
    // A personal site (janedoe.com) also lands here; ZoomInfo returning nothing
    // for it simply drops it, and the next candidate wins.
    add({ kind: "domain", value: rootDomain(webHost), confidence: 0.8, source: "X profile website",
      evidence: `Website field: ${profile.website}` });
  }

  for (const m of bioMentions(bio)) {
    add({ kind: "name", value: m.handle, confidence: m.past ? 0.3 : m.role ? 0.75 : 0.55,
      source: m.past ? "Bio mention (past role)" : "Bio mention", evidence: `Bio: "${snippet(bio, m.handle)}"` });
  }
  for (const n of bioAtNames(bio)) {
    add({ kind: "name", value: n.name, confidence: n.past ? 0.3 : 0.7, source: n.past ? "Bio role (past)" : "Bio role",
      evidence: `Bio: "${snippet(bio, n.name)}"` });
  }
  for (const d of bioDomains(bio)) {
    const host = hostOf(d);
    if (host && !isPersonalHost(host)) {
      add({ kind: "domain", value: rootDomain(host), confidence: 0.65, source: "Domain in bio",
        evidence: `Bio: "${snippet(bio, d)}"` });
    }
  }

  return [...seen.values()].sort((a, b) => b.confidence - a.confidence);
}

function snippet(text, needle) {
  const i = text.toLowerCase().indexOf(String(needle).toLowerCase());
  if (i < 0) return text.slice(0, 80);
  const start = Math.max(0, i - 30);
  return (start > 0 ? "…" : "") + text.slice(start, i + needle.length + 30).trim() + (i + needle.length + 30 < text.length ? "…" : "");
}
