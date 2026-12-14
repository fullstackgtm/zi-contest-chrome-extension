// The worker and panel must agree on which facts are still usable.
// Change RESOLVER_V when evidence or match semantics change.
export const RESOLVER_V = 12;
export const REPORT_TTL = 24 * 3600 * 1000;
export const TTL_MS = 7 * REPORT_TTL;
const current = (at, ttl) => Number.isFinite(at) && Date.now() - at < ttl;
export const freshProfile = r => r?.v === RESOLVER_V && current(r.at, TTL_MS);
export const freshReport = r => current(r?.at, REPORT_TTL);

const cacheKey = key => /^(p|c\d*|d|t|report):/.test(key);
async function keys(local) {
  return (local.getKeys ? await local.getKeys() : Object.keys(await local.get(null))).filter(cacheKey);
}
export async function clearCache(local = chrome.storage.local) {
  await local.remove([...(await keys(local)), "recent"]);
}

// On startup, discard expired entries without reading any account values.
// Only under storage pressure may we also evict the oldest free lookups.
// A fresh paid report, saved profile, or preference is never a candidate.
export async function prune(local, pressure = false) {
  const ids = await keys(local);
  const expired = [], reusable = [];
  for (let i = 0; i < ids.length; i += 100) {
    const values = await local.get(ids.slice(i, i + 100));
    for (const [key, row] of Object.entries(values)) {
      if (!cacheKey(key)) continue;
      const report = key.startsWith("report:");
      const at = row?.cachedAt ?? row?.at;
      const fresh = report ? freshReport(row) : key.startsWith("p:") ? freshProfile(row)
        : (!key.startsWith("c") || key.startsWith("c" + RESOLVER_V + ":")) && current(at, TTL_MS);
      if (!fresh) expired.push(key);
      else if (pressure && !report) reusable.push({ key, at });
    }
  }
  if (pressure && reusable.length) {
    reusable.sort((a, b) => a.at - b.at);
    expired.push(...reusable.slice(0, Math.ceil(reusable.length / 5)).map(item => item.key));
  }
  if (expired.length) await local.remove(expired);
}

let makingRoom;
export async function persist(patch) {
  const local = chrome.storage.local;
  try {
    await local.set(patch);
  } catch (error) {
    if (!/quota|storage limit/i.test(error?.message || "")) throw error;
    makingRoom ??= prune(local, true).finally(() => { makingRoom = null; });
    await makingRoom;
    await local.set(patch);
  }
}
