import { createServer } from "node:http";
import { readFileSync } from "node:fs";

createServer((req, res) => {
  if (!["/demo/", "/demo/index.html"].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(readFileSync(new URL("./index.html", import.meta.url)));
}).listen(8765, "127.0.0.1", () => console.log("http://127.0.0.1:8765/demo/"));
