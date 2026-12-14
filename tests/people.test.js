import { test } from "node:test";
import assert from "node:assert/strict";
import { personName, pickPerson } from "../src/people.js";
import { companyCandidates } from "../src/resolve.js";
import { normalizePeople } from "../src/zoominfo.js";

test("personName keeps real names and drops brands, tags and emoji", () => {
  assert.equal(personName({ name: "Emily Vince" }), "Emily Vince");
  assert.equal(personName({ name: "Stephen Stilwell | GTM Engineer" }), "Stephen Stilwell");
  assert.equal(personName({ name: "Prukalpa ✨" }), null);
  assert.equal(personName({ name: "Kellen 🌞 Smith" }), "Kellen Smith");
  assert.equal(personName({ name: "Attio", verifiedType: "Business" }), null);
  assert.equal(personName({ name: "Google Antigravity", verifiedType: "Business" }), null);
});

const vinces = [
  { id: "1", name: "Emily Vince", title: "Head of Marketing", companyId: "5000579375", companyName: "Raindrop" },
  { id: "2", name: "Emily Vince", title: "Manager, Bartender and Server", companyId: "551856053", companyName: "Elliot's Wood Fired Kitchen & Tap" },
];

test("a person match counts when the profile names their company", () => {
  const profile = { handle: "EmilyCVince", name: "Emily Vince", bio: "Marketing @raindrop_ai" };
  const r = pickPerson(profile, companyCandidates(profile), vinces, 3);
  assert.equal(r.person.companyName, "Raindrop");
  assert.equal(r.confidence, 0.85);
});

test("a person at a company the profile never mentions is vetoed by a real clue", () => {
  const profile = { handle: "njaremko", name: "Nathan Jaremko", website: "https://usejog.com", bio: "Co-founder, building Jog" };
  const nathan = [{ id: "9", name: "Nathan Jaremko", title: "Co-Founder", companyId: "537067708", companyName: "Art of Living, Southampton" }];
  assert.ok(pickPerson(profile, companyCandidates(profile), nathan, 1).reject);
});

test("a unique name with a matching role is accepted weakly when the profile has no company clue", () => {
  const profile = { handle: "jdoe", name: "Jane Doerfler", bio: "Head of growth. Opinions mine." };
  const r = pickPerson(profile, [], [{ id: "5", name: "Jane Doerfler", title: "VP Growth", companyId: "77", companyName: "Acme" }], 1);
  assert.equal(r.confidence, 0.6);
  assert.ok(pickPerson(profile, [], [{ id: "5", name: "Jane Doerfler", title: "Accountant", companyId: "77", companyName: "Acme" }], 1).reject);
  assert.ok(pickPerson(profile, [], vinces, 2).reject); // two people, nothing to pick one
});

test("normalizePeople reads search_contacts rows", () => {
  const payload = { data: [{ attributes: { company: { id: 370887606, name: "Atlan" }, firstName: "Prukalpa", lastName: "Sankar", jobTitle: "Co-Founder", contactAccuracyScore: 96 }, id: "3819660099", type: "Contact" }], meta: { totalResults: 1 } };
  assert.deepEqual(normalizePeople(payload), [{ id: "3819660099", name: "Prukalpa Sankar", title: "Co-Founder", companyId: "370887606", companyName: "Atlan", accuracy: 96 }]);
});

test("an employer clue cannot select a different person or disambiguate two namesakes there",()=>{
  const p = { name:"Jane Doe",bio:"Founder at Northwind",website:"northwind.io" };
  const candidate = {name:"Janet Doe",companyName:"Northwind",title:"Founder"};
  assert.ok(pickPerson(p,[],[candidate]).reject);
  assert.ok(pickPerson(p,[],[{...candidate,name:p.name},{...candidate,name:p.name,title:"VP"}]).reject);
});
test("company clues respect word boundaries, current roles, and corporate suffixes", () => {
  const person = { name: "Jane Doe", companyName: "Apple Inc.", title: "CEO" };
  const check = (bio, extra) => {
    const profile = { name: person.name, bio, ...extra };
    return pickPerson(profile, companyCandidates(profile), [person], 2);
  };
  assert.ok(check("Designer at Pineapple", { website: "pineapple.com" }).reject);
  assert.ok(check("Designer at Applebee's", { website: "applebees.com" }).reject);
  assert.ok(check("Former CEO at Apple").reject);
  assert.ok(check("Previously @apple", { linked: { apple: { name: "Apple", website: "apple.com" } } }).reject);
  assert.equal(check("Previously @zoo. Now CEO at Apple").person, person);
  assert.equal(check("CEO", { website: "apple.com" }).person, person);
});

test("former employers stay low confidence even when a bio includes their URL", () => {
  for (const bio of ["Former CEO at Apple", "Previously CEO @apple", "Ex-employee at apple.com", "Former CTO of @apple"]) {
    const list = companyCandidates({ handle: "example", bio, linked: { apple: { website: "https://apple.com" } } });
    assert.ok(list.length, bio);
    assert.ok(list.every(c => c.confidence < 0.6 && c.source.includes("past")), JSON.stringify(list));
  }
});
