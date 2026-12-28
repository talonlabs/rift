#!/usr/bin/env node
// Local Sauce Demo-shaped fixture server (no dependencies).
// Usage: node serve.mjs [port]   (default 4174)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 4174);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname === "/" || url.pathname === "/inventory.html"
    || url.pathname === "/cart.html"
    ? "index.html"
    : url.pathname.replace(/^\//, "");
  try {
    const body = await readFile(join(root, path));
    const ext = path.slice(path.lastIndexOf("."));
    res.writeHead(200, { "content-type": types[ext] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`saucedemo fixture at http://127.0.0.1:${port}/`);
});
