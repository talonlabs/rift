#!/usr/bin/env node
// Reproducible real-web E2E demo:
//   real/fake browser -> AI gap exploration -> candidate hash confirm
//   -> G1–G6 verify -> compile -> N zero-LLM regressions.
//
// Usage:
//   node scripts/demo-real-web.mjs [--mode real|fixture] [--out <dir>]
//     [--regressions 3] [--port 4176]
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { candidateContentHash } from "../packages/contracts/dist/index.js";
import {
  buildRealDemoReport, renderRealDemoMarkdown, resolveDemoLlmConfig,
  validateRealDemoReport,
  explorationLlmCallsFromCandidate,
  checkoutFlowReachedPastProducts,
  realModeCostFailures,
} from "./demo-real-web-lib.mjs";

const require = createRequire(new URL("../apps/cli/package.json", import.meta.url));
const { parse: parseYaml, stringify: stringifyYaml } = require("yaml");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "apps/cli/dist/main.js");
const FAKE_BROWSER = join(ROOT, "tests/fixtures/fake-agent-browser.mjs");
const PROJECT_SRC = join(ROOT, "examples/catalog-checkout/project");
const FIXTURE_SERVE = join(ROOT, "tests/fixtures/catalog-checkout/serve.mjs");

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const MODE = arg("--mode", "real");
const OUT = resolve(arg("--out", join(tmpdir(), `rift-real-demo-${Date.now()}`)));
const REGRESSIONS = Number(arg("--regressions", "3"));
const PORT = Number(arg("--port", "4176"));
const BASE_URL = arg("--base-url", `http://127.0.0.1:${PORT}/`);

if (MODE !== "real" && MODE !== "fixture") {
  console.error("✗ --mode must be real or fixture");
  process.exit(1);
}

function runCli(args, env) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8", env, cwd: ROOT, maxBuffer: 32 * 1024 * 1024,
  });
  return {
    code: result.status ?? 1,
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    latencyMs: Date.now() - started,
  };
}

function waitFor(url, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    const result = spawnSync("curl", ["-fsS", url], { encoding: "utf8" });
    if (result.status === 0) return;
    spawnSync("sleep", ["0.25"]);
  }
  throw new Error(`server did not become ready: ${url}`);
}

function findCandidate(project) {
  const dir = join(project, "candidates");
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((name) => name.endsWith(".yaml"));
  if (files.length === 0) return undefined;
  const file = join(dir, files.sort().at(-1));
  const candidate = parseYaml(readFileSync(file, "utf8"));
  return { file, candidate };
}

async function main() {
  if (!existsSync(CLI)) {
    console.error("✗ build the CLI first: pnpm build");
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });
  const project = join(OUT, "project");
  rmSync(project, { recursive: true, force: true });
  cpSync(PROJECT_SRC, project, { recursive: true });

  const llm = resolveDemoLlmConfig(process.env);
  if (MODE === "real" && !llm.hasKey) {
    console.error("✗ real mode needs RIFT_LLM_API_KEY or AMD_RADEON_API_KEY");
    process.exit(1);
  }

  const profilePath = join(project, "rift.yaml");
  const profile = parseYaml(readFileSync(profilePath, "utf8"));
  profile.environments.local.baseUrl = BASE_URL;
  profile.framework.ai = {
    enabled: true,
    provider: "openai-compatible",
    model: MODE === "real" ? llm.model : "demo-fake-provider",
    api_key_secret: "real-demo-provider-key",
    base_url: MODE === "real" ? llm.baseUrl : "http://127.0.0.1:9/v1",
  };
  profile.credentials = {
    ...(profile.credentials ?? {}),
    provider_key: { secret: "real-demo-provider-key" },
  };
  writeFileSync(profilePath, stringifyYaml(profile));

  const env = {
    ...process.env,
    RIFT_SECRET_CATALOG_USERNAME:
      process.env.RIFT_SECRET_CATALOG_USERNAME ?? "checkout-user",
    RIFT_SECRET_CATALOG_PASSWORD:
      process.env.RIFT_SECRET_CATALOG_PASSWORD ?? "checkout-pass",
    RIFT_SECRET_CHECKOUT_FIRST_NAME:
      process.env.RIFT_SECRET_CHECKOUT_FIRST_NAME ?? "Demo",
    RIFT_SECRET_CHECKOUT_LAST_NAME:
      process.env.RIFT_SECRET_CHECKOUT_LAST_NAME ?? "User",
    RIFT_SECRET_CHECKOUT_POSTAL_CODE:
      process.env.RIFT_SECRET_CHECKOUT_POSTAL_CODE ?? "10001",
    RIFT_SECRET_REAL_DEMO_PROVIDER_KEY:
      MODE === "real" ? llm.apiKey : "fixture-not-a-secret",
  };
  if (MODE === "fixture") {
    env.RIFT_AGENT_BROWSER_BIN = FAKE_BROWSER;
    env.FAKE_AGENT_BROWSER_STATE_DIR = join(OUT, "browser-state");
    mkdirSync(env.FAKE_AGENT_BROWSER_STATE_DIR, { recursive: true });
  }

  let server;
  if (!arg("--base-url", "")) {
    server = spawn(process.execPath, [FIXTURE_SERVE, String(PORT)], {
      cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"],
    });
    waitFor(BASE_URL);
  }

  const stop = () => { if (server) server.kill("SIGTERM"); };
  process.on("exit", stop);

  console.log(`▶ real-web demo mode=${MODE} target=${BASE_URL}`);
  const validate = runCli(["validate", project], env);
  if (validate.code !== 0) {
    console.error(validate.out);
    process.exit(1);
  }

  if (MODE === "fixture") {
    console.log("▶ fixture mode records harness wiring only; it is not real-provider evidence");
    const report = buildRealDemoReport({
      mode: MODE,
      target: BASE_URL,
      scenario: "checkout.happy_path",
      candidateId: "fixture-not-explored",
      candidateHash: "0".repeat(64),
      exploration: { tokens: 0, latencyMs: 0, llmCalls: 0, status: "fixture-skipped" },
      verification: { gates: {}, llmCalls: 0 },
      regressions: [],
    });
    writeFileSync(join(OUT, "real-demo-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(OUT, "real-demo-report.md"), renderRealDemoMarkdown(report));
    console.log(`✓ wrote ${join(OUT, "real-demo-report.json")}`);
    stop();
    return;
  }

  const exploreStarted = Date.now();
  const explore = runCli([
    "explore", "checkout.happy_path", "--project", project, "--execute",
    "--allow-writes", "--unguided",
    "--intent",
    "Log in is already done. Add Sauce Labs Backpack to the cart from the product cards, complete checkout with the declared first name, last name and postal code, and finish so the thank-you heading is shown.",
    "--budget-tokens", "80000", "--budget-steps", "40",
  ], env);
  const explorationLatencyMs = Date.now() - exploreStarted;
  process.stdout.write(explore.out);
  if (explore.code !== 0) {
    console.error("✗ exploration failed");
    process.exit(1);
  }
  const found = findCandidate(project);
  if (!found) {
    console.error("✗ exploration produced no candidate");
    process.exit(1);
  }
  const candidateId = found.candidate.id;
  const candidateHash = candidateContentHash(found.candidate);
  console.log(`▶ demo-only confirm of candidate hash ${candidateHash || "(pending)"}`);
  const confirm = runCli([
    "explore", "--confirm", candidateId, "--project", project, "--by", "rift-real-demo",
  ], env);
  process.stdout.write(confirm.out);
  if (confirm.code !== 0) process.exit(1);

  const verify = runCli([
    "verify", candidateId, "--project", project, "--run-id", "real-demo-verify",
  ], env);
  process.stdout.write(verify.out);
  if (verify.code !== 0) process.exit(1);

  const promote = runCli(["knowledge", "promote", candidateId, "--project", project], env);
  process.stdout.write(promote.out);
  if (promote.code !== 0) process.exit(1);

  const compile = runCli(["compile", "checkout.happy_path", "--project", project], env);
  process.stdout.write(compile.out);
  if (compile.code !== 0) process.exit(1);

  const regressions = [];
  for (let i = 1; i <= REGRESSIONS; i++) {
    const runId = `real-demo-regression-${i}`;
    const regression = runCli([
      "regression", "checkout.happy_path", "--project", project,
      "--env", "local", "--run-id", runId,
    ], env);
    process.stdout.write(regression.out);
    const evidencePath = join(project, "evidence", `${runId}.json`);
    const evidence = existsSync(evidencePath)
      ? JSON.parse(readFileSync(evidencePath, "utf8"))
      : { status: "FAILED", llmCalls: -1 };
    regressions.push({
      runId,
      passed: regression.code === 0 && evidence.status === "PASSED",
      latencyMs: regression.latencyMs,
      llmCalls: evidence.llmCalls ?? -1,
    });
    if (regression.code !== 0 || evidence.llmCalls !== 0) process.exit(1);
  }

  const tokens = Number(
    found.candidate.exploration?.used?.tokens
    ?? explore.out.match(/\((\d+) tokens,/)?.[1]
    ?? 0);
  const llmCalls = explorationLlmCallsFromCandidate(found.candidate);
  if (!checkoutFlowReachedPastProducts(found.candidate)) {
    console.error("✗ generated checkout flow never left the Products page");
    process.exit(1);
  }
  const report = buildRealDemoReport({
    mode: MODE,
    target: BASE_URL,
    scenario: "checkout.happy_path",
    candidateId,
    candidateHash: candidateHash || "0".repeat(64),
    exploration: {
      tokens,
      latencyMs: explorationLatencyMs,
      llmCalls,
      status: "completed",
    },
    verification: {
      gates: { G1: "see verify output", G2: "see verify output", G4: "see verify output", G6: "see verify output" },
      llmCalls: 0,
    },
    regressions,
  });
  const checked = validateRealDemoReport(report);
  if (!checked.ok) {
    console.error(`✗ report schema failed: ${checked.errors.join(", ")}`);
    process.exit(1);
  }
  const costFailures = realModeCostFailures(report);
  if (costFailures.length > 0) {
    console.error(`✗ real-mode cost check failed: ${costFailures.join(", ")}`);
    process.exit(1);
  }
  writeFileSync(join(OUT, "real-demo-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(OUT, "real-demo-report.md"), renderRealDemoMarkdown(report));
  console.log(`✓ wrote ${join(OUT, "real-demo-report.json")}`);
  stop();
}

main().catch((error) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
