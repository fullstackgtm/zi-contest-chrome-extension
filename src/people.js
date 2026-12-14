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

import { handleVariants, hostOf, cleanName, currentBio } from "./resolve.js";
import "./model.js";

const { normalize, includesPhrase, statedRole } = globalThis.LinkedXModel;
const squash = s => normalize(s).replaceAll(" ", "");
const companyWords = name => normalize(name).replace(/(?: (?:inc|incorporated|corp|corporation|llc|gmbh|limited|ltd|company))+$/, "");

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
    if (/\bpast\b/i.test(c.source)) continue;
    if (c.kind === "domain") add(c.value.split(".")[0]);
    else {
      add(c.value);
      handleVariants(c.value).forEach(add);
    }
  }
  if (profile?.affiliation?.name) add(profile.affiliation.name);
  const now = new Set([...currentBio(profile?.bio).matchAll(/@([a-z0-9_]{1,15})\b/gi)].map(m => m[1].toLowerCase()));
  for (const [h, l] of Object.entries(profile?.linked || {})) {
    if (!now.has(h.toLowerCase()) && profile.affiliation?.handle?.toLowerCase() !== h.toLowerCase()) continue;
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
  const words = new Set(statedRole(text).replace(/\bco ?founder\b/g, "founder").split(" "));
  return new Set(ROLE_WORDS.filter(w => words.has(w)));
}

function companyNamed(companyName, clues, bio) {
  const name = companyWords(companyName);
  const q = squash(name);
  if (q.length < 3) return false;
  if (clues.has(q) || clues.has(squash(companyName))) return true;
  return q.length >= 4 && includesPhrase(normalize(bio), name);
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
  const bio = currentBio(profile?.bio);

  const canonical = name => String(name || "").toLowerCase().normalize("NFKD").replace(/[^\p{L}]/gu, "");
  const author = personName(profile);
  if (author) people = people.filter(p => canonical(p.name) === canonical(author));
  if (!people.length) return { reject: "No exact name match in ZoomInfo" };
  const named = people.filter((p) => p.companyName && companyNamed(p.companyName, clues, bio));
  if (named.length > 1) return { reject: "More than one matching contact at the named employers" };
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
