// Local-only counterpart of Chrome APIs for the downloadable, single-file demo.
// The bundler redirects chrome.* reads here. Nothing touches browser storage.
import { createSampleReports } from "./sample-reports.js";
import { demoProfile } from "../src/sample.js";
import { feedSettings, normalizeSettings } from "../src/settings.js";

const reports = createSampleReports();
const listeners = [];
const records = { settings: normalizeSettings({ mode: "sample", aiMatch: false }) };
const local = {
  getKeys: async () => Object.keys(records),
  get: async keys => structuredClone(Object.fromEntries([].concat(keys ?? Object.keys(records))
    .map(k => [k, records[k]]))),
  async set(patch) {
    const changes = Object.fromEntries(Object.entries(patch).map(([key, value]) =>
      [key, { oldValue: records[key], newValue: value }]));
    Object.assign(records, structuredClone(patch));
    for (const listener of listeners) listener(changes, "local");
  },
  async remove(key) {
    const oldValue = records[key];
    delete records[key];
    for (const listener of listeners) listener({ [key]: { oldValue } }, "local");
  },
};

async function receive(message) {
  if (message.type === "company:options" || message.type === "company:report") return reports(message);
  if (message.type === "size") return demoProfile(message.profile, records.settings);
  if (message.type === "settings:set") {
    const settings = normalizeSettings({ ...records.settings, ...message.patch, mode: "sample", stageChosen: true });
    await local.set({ settings });
  }
  if (["settings:get", "settings:set"].includes(message.type)) return feedSettings(records.settings);
  return { unavailable: true };
}

globalThis.LinkedXOffline = {
  runtime: {
    id: "offline",
    sendMessage(message, callback) {
      receive(message).then(callback, () => callback({ error: "Unable to load the sample." }));
    },
  },
  storage: { local, onChanged: { addListener(fn) { listeners.push(fn); } } },
};
