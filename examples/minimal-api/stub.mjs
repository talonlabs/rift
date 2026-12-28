#!/usr/bin/env node
// Tiny loopback stub for the optional local regression path.
// This is local fixture evidence, not a real third-party API.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 4180);
const status = process.argv[3] ?? "ready";

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`minimal-api stub listening at http://127.0.0.1:${port} status=${status}`);
});
