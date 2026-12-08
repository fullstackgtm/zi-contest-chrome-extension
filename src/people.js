// Last resort when the profile names no company ZoomInfo knows: look the
// author up as a person (ZoomInfo's free contact search) and take their
// employer from there. Pure: the decision only, no network.
//
// A name alone is weak evidence (several Emily Vinces work somewhere), so a
// person match counts only when something in the profile backs it up:
//   - the contact's company is named in the profile (bio, linked accounts,
//     website, handles): strong;
//   - or ZoomInfo has exactly one person by that name, their title fits the
//     bio's role words, and the profile names no other company: weak.
// A profile that points at another company (usejog.com) vetoes a match at a
// company it never mentions.

import { handleVariants, hostOf, cleanName } from "./resolve.js";

const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// "Emily Vince", "Prukalpa ✨", "dan hicks @gtmsh…" → a searchable full name, or null.
export function personName(profile) {
  let n = cleanName(profile?.name || "")
    .split(/\s[|@(·—]|\s-\s|,/)[0]
    .replace(/[^\p{L}\p{M}'.\- ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = n.split(" ").filter((w) => w.replace(/[.'-]/g, "").length >= 2);
  if (words.length < 2 || words.length > 4) return null;
  // All-lowercase single brand-like strings and company accounts aren't people.
  if (/business/i.test(profile?.verifiedType || "")) return null;
  n = words.join(" ");
  return n;
}

// Everything the profile says about where they work, squashed for comparison.
export function profileClues(profile, candidates = []) {
  const clues = new Set();
  const add = (s) => {
    const q = squash(s);
    if (q.length >= 3) clues.add(q);
  };
  for (const c of candidates) {
    if (c.kind === "domain") add(c.value.split(".")[0]);
    else {
      add(c.value);
      handleVariants(c.value).forEach(add);
    }
  }
  if (profile?.affiliation?.name) add(profile.affiliation.name);
  for (const [h, l] of Object.entries(profile?.linked || {})) {
    add(h);
    handleVariants(h).forEach(add);
    if (l?.name) add(l.name);
    const host = hostOf(l?.website);
    if (host) add(host.split(".")[0]);
  }
  const host = hostOf(profile?.website);
  if (host) add(host.split(".")[0]);
  return clues;
}

const ROLE_WORDS = ["founder", "ceo", "cto", "cfo", "coo", "cmo", "cro", "president", "partner", "investor",
  "engineer", "engineering", "developer", "marketing", "growth", "sales", "revenue", "revops", "product",
  "design", "designer", "operations", "recruiter", "recruiting", "data", "research", "security", "finance",
  "demand", "brand", "content", "community", "devrel", "advocate", "analyst", "consultant", "writer", "editor"];

function roleWords(text) {
  const t = String(text || "").toLowerCase().replace(/co-?founder/g, "founder");
  return new Set(ROLE_WORDS.filter((w) => new RegExp(`\\b${w}`).test(t)));
}

function companyNamed(companyName, clues, bio) {
  const q = squash(companyName);
  if (q.length < 3) return false;
  const bioQ = squash(bio);
  if (q.length >= 4 && bioQ.includes(q)) return true;
  for (const c of clues) {
    if (c === q) return true;
    if (Math.min(c.length, q.length) >= 4 && (q.startsWith(c) || c.startsWith(q))) return true;
  }
  return false;
}

/**
 * @param profile X profile
 * @param candidates resolve.js candidates (all of which already missed in ZoomInfo)
 * @param people [{id, name, title, companyId, companyName}] from search_contacts
 * @param total ZoomInfo's total result count for the name
 * @returns {{person, confidence:number, reason:string} | {reject:string}}
 */
export function pickPerson(profile, candidates, people, total = people.length) {
  if (!people.length) return { reject: "ZoomInfo has no person by that name" };
  const clues = profileClues(profile, candidates);
  const bio = profile?.bio || "";

  const named = people.filter((p) => p.companyName && companyNamed(p.companyName, clues, bio));
  if (named.length) {
    const p = named[0];
    return { person: p, confidence: 0.85,
      reason: `ZoomInfo lists ${p.name} as ${p.title || "working"} at ${p.companyName}, which the profile mentions` };
  }

  if (total !== 1) return { reject: `${total} people named ${people[0].name} in ZoomInfo and nothing in the profile picks one` };
  const strongClue = candidates.some((c) => c.confidence >= 0.6 && !/past/i.test(c.source || ""));
  if (strongClue) {
    return { reject: `ZoomInfo's only ${people[0].name}${people[0].companyName ? ` (at ${people[0].companyName})` : ""} doesn't fit the company the profile points to` };
  }

  const p = people[0];
  const bioRoles = roleWords(bio);
  const shared = [...roleWords(p.title)].filter((w) => bioRoles.has(w));
  if (!shared.length) return { reject: `One ${p.name} in ZoomInfo (${p.title || "no title"} at ${p.companyName}), but the bio doesn't confirm it` };
  return { person: p, confidence: 0.6,
    reason: `The only ${p.name} in ZoomInfo is ${p.title} at ${p.companyName}, and the bio says "${shared.join(", ")}" too` };
}
