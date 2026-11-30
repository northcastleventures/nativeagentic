#!/usr/bin/env node
// Serves dist/ locally with clean URLs, as Vercel does (vercel.json cleanUrls).
//   node scripts/serve.mjs [port]
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const port = Number(process.argv[2] ?? 4321);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname)).replace(/^(\.\.[/\\])+/, "");
  const candidates = [join(dist, path), join(dist, `${path}.html`), join(dist, path, "index.html")];
  const file = candidates.find((c) => c.startsWith(dist) && existsSync(c) && statSync(c).isFile());
  if (!file) {
    res.writeHead(404, { "content-type": types[".html"] });
    res.end(readFileSync(join(dist, "404.html")));
    return;
  }
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
}).listen(port, () => console.log(`serve: http://localhost:${port}`));
