// Hidden extension page that runs Chrome's built-in model. The Prompt API needs
// a document, so the service worker (which has none, and gets "unavailable")
// sends its requests here.

import { companyDomain, extractEmployer, llmAvailability } from "../src/llm.js";

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== "ai") return false;
  (async () => {
    if (msg.op === "availability") return llmAvailability();
    if (msg.op === "extract") return extractEmployer(msg.profile);
    if (msg.op === "domain") return companyDomain(msg.name, msg.context);
    return null;
  })().then(reply, () => reply(null));
  return true;
});
