import test from "node:test";
import assert from "node:assert/strict";
import { clearCache, persist, prune, REPORT_TTL, RESOLVER_V, TTL_MS } from "../src/cache.js";

function store() {
  const now = Date.now();
  const db = {
    auth: { active:true }, settings: { icps: [{name:"Founders"}] }, "saved-person:maya": { name:"Maya" },
    "report:1:overview": { at:now }, "report:2:news": { at:now - REPORT_TTL },
    "t:old": { at:now - TTL_MS }, "d:recent": { at:now }, recent:["maya"],
    "p:expired": { v:RESOLVER_V, at:now - TTL_MS }, "p:maya": { v:RESOLVER_V, at:now },
    "p:previous": { v:RESOLVER_V-1, at:now }, "c1:old": { cachedAt:now },
    ["c" + RESOLVER_V + ":oldest"]: { cachedAt:now - 2000 },
  };
  const reads = [];
  const local = {
    getKeys: async () => Object.keys(db),
    get: async keys => {
      reads.push(...keys);
      return Object.fromEntries(keys.map(k => [k, db[k]]));
    },
    remove: async keys => { for (const key of keys) delete db[key]; },
    set: async patch => Object.assign(db, patch),
  };
  return { db, local, reads };
}
test("startup removes only stale entries and preserves current reports, saved people and preferences", async () => {
  const { db, local, reads } = store();
  await prune(local);
  assert.deepEqual(Object.keys(db).sort(), ["auth","settings","saved-person:maya","report:1:overview",
    "d:recent","recent","p:maya","c" + RESOLVER_V + ":oldest"].sort());
  assert.equal(reads.some(key => ["auth","settings","saved-person:maya"].includes(key)),false);
  await clearCache(local);
  assert.deepEqual(Object.keys(db).sort(),["auth","saved-person:maya","settings"]);
});

test("a failed local write can make room and retry without ever evicting a fresh report", async t => {
  const { db, local } = store();
  globalThis.chrome = { storage:{ local } };
  t.after(() => { delete globalThis.chrome; });
  const set = local.set;
  let attempts = 0;
  local.set = async patch => {
    if (++attempts === 1) throw new Error("QUOTA_BYTES quota exceeded");
    await set(patch);
  };
  await persist({ "report:3:overview": {at:Date.now()} });
  assert.equal(attempts,2);
  assert.ok(db["report:1:overview"]);
  assert.ok(db["report:3:overview"]);
  assert.equal(db["c" + RESOLVER_V + ":oldest"], undefined);
  assert.equal(db["saved-person:maya"].name,"Maya");
  assert.equal(db.settings.icps[0].name,"Founders");
  assert.ok(db.auth.active);
  local.set = async () => { throw new Error("Connection lost"); };
  await assert.rejects(persist({ settings:{} }), /Connection lost/);
});
