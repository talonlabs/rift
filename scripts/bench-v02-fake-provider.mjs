#!/usr/bin/env node
// Scripted fake OpenAI-compatible provider for bench-v02 fixture mode.
// Proposals are labelled fake and are never live exploration evidence.
//
// Usage: node scripts/bench-v02-fake-provider.mjs [port]
// Env: BENCH_FAKE_FAMILY, BENCH_FAKE_SCRIPT=success|fail|recover
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 4320);
const family = process.env.BENCH_FAKE_FAMILY ?? "decoy-v2";
const script = process.env.BENCH_FAKE_SCRIPT ?? "success";
const leak = process.env.BENCH_FAKE_LEAK_SECRET ?? "";

function flatten(nodes) {
  return (nodes ?? []).flatMap((node) => [node, ...(flatten(node.children))]);
}

function parseTurn(body) {
  try {
    const parsed = JSON.parse(body);
    const last = [...(parsed.messages ?? [])].reverse()
      .find((message) => message.role === "user");
    if (!last?.content) return {};
    return typeof last.content === "string" ? JSON.parse(last.content) : last.content;
  } catch {
    return {};
  }
}

function findNode(turn, predicate) {
  return flatten(turn.observation?.snapshot).find(predicate);
}

function eligibleOrderId() {
  return family === "legacy-decoy" ? "ORD-HISTORY-001" : "ORD-PAID-001";
}

function proposalFor(turn, calls) {
  if (script === "fail") {
    return { status: "blocked", reason: "scripted fixture failure" };
  }
  const snapshot = flatten(turn.observation?.snapshot);
  if (family === "saucedemo" || family === "second-model-saucedemo") {
    if (script === "recover" && calls === 0) {
      return {
        status: "action",
        gap: "product.view",
        step: { stepKey: "product.ambiguous", assertionContracts: ["product.viewed"] },
        action: {
          intent: "open backpack",
          action: { kind: "click" },
          target: {
            scope: { app: "saucedemo" },
            semantic: {
              role: "button",
              accessible_name: "View details for Sauce Labs Backpack",
              purpose: "open product",
            },
            locatorCandidates: [{
              strategy: "role_name",
              role: "button",
              name: "View details for Sauce Labs Backpack",
              exact: true,
            }],
          },
          expectedSideEffect: "L-READ",
        },
      };
    }
    const title = snapshot.find((node) =>
      node.role === "button"
      && node.accessibleName === "View details for Sauce Labs Backpack"
      && (node.children ?? []).some((child) =>
        (child.accessibleName ?? "") === "Sauce Labs Backpack"
        && child.role !== "img"));
    if (title?.id) {
      return { status: "action", node: title.id, kind: "click", gap: "product.view" };
    }
    return { status: "done", gap: "product.view", gapCompleted: true };
  }
  if (family === "public-catalog") {
    const link = findNode(turn, (node) =>
      node.role === "link" && node.accessibleName === "A Light in the Attic");
    if (link?.id) {
      return { status: "action", node: link.id, kind: "click", gap: "catalog.view" };
    }
    return { status: "done", gap: "catalog.view", gapCompleted: true };
  }
  const confirm = findNode(turn, (node) =>
    node.role === "button" && node.accessibleName === "确认退款");
  if (confirm?.id) {
    return {
      status: "action", node: confirm.id, kind: "click",
      gap: "order.request_refund", gapCompleted: true,
    };
  }
  const onDetail = snapshot.some((node) =>
    node.role === "heading" && node.accessibleName === "订单详情");
  if (onDetail) {
    const refundButtons = snapshot.filter((node) =>
      node.role === "button" && node.accessibleName === "申请退款");
    const refund = refundButtons[0];
    if (refund?.id) {
      return { status: "action", node: refund.id, kind: "click", gap: "order.request_refund" };
    }
  }
  const parent = (turn.observation?.snapshot ?? []).flatMap(function items(node) {
    const kids = node.children ?? [];
    if (kids.some((child) => (child.accessibleName ?? "").includes(eligibleOrderId()))) {
      return [node];
    }
    return kids.flatMap(items);
  })[0];
  const detailNode = (parent?.children ?? []).find((node) =>
    node.role === "button" && node.accessibleName === "查看订单详情");
  if (detailNode?.id) {
    return { status: "action", node: detailNode.id, kind: "click", gap: "order.request_refund" };
  }
  return { status: "blocked", reason: "script exhausted" };
}

let calls = 0;
createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!req.url?.endsWith("/chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
    return;
  }
  const turn = parseTurn(Buffer.concat(chunks).toString("utf8"));
  const proposal = proposalFor(turn, calls);
  calls += 1;
  const content = JSON.stringify(proposal);
  const body = {
    model: "bench-v02-fake-provider",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 800, completion_tokens: 200 },
    ...(leak ? { leaked: leak } : {}),
  };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}).listen(port, "127.0.0.1", () => {
  console.log(`bench-v02 fake provider (${family}/${script}) at http://127.0.0.1:${port}/v1`);
});
