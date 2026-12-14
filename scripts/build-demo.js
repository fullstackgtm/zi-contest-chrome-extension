// Build the exact production feed and drawer with an in-memory sample adapter.
// No worker, OAuth, X profile requests, real accounts or external assets.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const read = file => readFile(file, "utf8");
export async function buildDemo() {
  const manifest = JSON.parse(await read("manifest.json"));
  const feed = manifest.content_scripts.find(item => item.js.includes("src/skin.js"));
  const scripts = ["demo/offline.js", ...feed.js.filter(x => x !== "src/x-profile.js")];
  const entry = scripts.map(file => `import "./${file}";`).join("\n");
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd() },
    define: { chrome: "globalThis.LinkedXOffline" },
    format: "iife", platform: "browser", bundle: true, minify: true, charset: "utf8",
    write: false, metafile: true,
  });
  const approved = new Set([...scripts, "demo/sample-reports.js", "src/people.js", "src/resolve.js", "src/sample.js", "src/classify.js",
    "src/settings.js", "data/sample.js", "<stdin>"]);
  for (const name of Object.keys(result.metafile.inputs)) {
    if (!approved.has(name)) throw new Error("Unexpected demo input " + name);
  }
  const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const css = (await Promise.all(feed.css.map(read))).join("\n");
  const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const html = (await read("demo/index.html"))
    .replace("<title>Demo timeline</title>", "<title>LinkedX · Interactive sample</title>")
    .replace("<head>", `<head>\n<meta http-equiv="Content-Security-Policy" content="${policy}">`)
    .replace("</head>", () => `<style>${css}</style></head>`)
    .replace("</body>", () => `<script>${script}</script></body>`);
  if (/config\.local\.json|(?:https?:)?\/\/(?:mcp\.zoominfo\.com|abs\.twimg\.com)|\bfetch\s*\(|\bXMLHttpRequest\b/i.test(html)) {
    throw new Error("Unexpected external code in offline demo");
  }
  return html;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || ".")).href) {
  const path = "dist/LinkedX-demo.html";
  const html = await buildDemo();
  await mkdir("dist", { recursive: true });
  await writeFile(path, html);
  console.log(`Wrote ${path} · ${Math.round(Buffer.byteLength(html) / 1024)} KB · offline`);
}
