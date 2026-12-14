import { createServer } from "node:http";
import { readFileSync } from "node:fs";

// Explicit allowlist. Neither extension credentials nor arbitrary files from
// the worktree can be served by the local recording server.
const read = path => readFileSync(new URL(".." + path, import.meta.url), "utf8");
const scripts = new Set(["/demo/preview.js", "/demo/research-preview.js", "/demo/panel-preview.js", "/demo/panel-fixture.js",
  "/data/sample.js", "/sidepanel/panel.js", ...[
    "background", "cache", "classify", "model", "settings", "llm", "resolve", "people", "research",
    "oauth", "zoominfo", "sample", "icp", "content", "ui", "views", "drawer", "skin",
  ].map(n => "/src/" + n + ".js")]);
const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'",
  "Cache-Control": "no-store",
};
createServer((req, res) => {
  if (req.url === "/demo/offline/") {
    try {
      const html = read("/dist/LinkedX-demo.html");
      return res.writeHead(200, headers).end(html);
    } catch {
      return res.writeHead(404).end("Build the offline demo first.");
    }
  }
  if (scripts.has(req.url)) return res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" }).end(read(req.url));
  if (req.url === "/panel/") {
    const html = read("/sidepanel/panel.html")
      .replace('<link rel="stylesheet" href="panel.css">', "<style>" + read("/sidepanel/panel.css") + "</style>")
      .replace('src="panel.js"', 'src="/demo/panel-preview.js"')
      .replace("<body>", '<body><div style="padding:6px 18px;background:var(--hover);color:var(--muted)">Local sample · Fictional account</div>');
    return res.writeHead(200, headers).end(html);
  }
  const research = req.url === "/demo/research/";
  if (!research && req.url !== "/demo/") return res.writeHead(404).end();
  const css = ["/src/content.css", "/src/skin.css", "/src/drawer.css"].map(read).join("\n");
  const script = research ? "research-preview.js" : "preview.js";
  const html = read("/demo/index.html").replace("</head>", "<style>" + css + "</style></head>")
    .replace("</body>", `<script type="module" src="/demo/${script}"></script></body>`)
    .replace("<body>", research ? '<body><div style="position:fixed;left:8px;bottom:8px;z-index:99;background:#fff;color:#222;border:1px solid #aaa;padding:10px">Local sample · Simulated reports</div>' : "<body>");
  res.writeHead(200, headers).end(html);
}).listen(8793, "127.0.0.1");
