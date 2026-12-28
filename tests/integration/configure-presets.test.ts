import { execFile } from "node:child_process";
import {
  mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const CLI = resolve("apps/cli/dist/main.js");
const FAKE_BROWSER = resolve("tests/fixtures/fake-agent-browser.mjs");

async function run(
  args: string[], envOverrides: Record<string, string | undefined> = {},
): Promise<{ code: number; out: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  try {
    const { stdout, stderr } = await execFileAsync("node", [CLI, ...args], {
      encoding: "utf8",
      env: env as NodeJS.ProcessEnv,
    });
    return { code: 0, out: `${stdout}${stderr}` };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === "number" ? err.code : 1,
      out: `${err.stdout ?? ""}${err.stderr ?? ""}`,
    };
  }
}

function freshProject(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "rift-preset-")), "proj");
  return dir;
}

async function initProject(): Promise<string> {
  const dir = freshProject();
  const init = await run(["init", dir, "--name", "preset-demo"]);
  expect(init.code, init.out).toBe(0);
  return dir;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody) => {
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    req.on("end", () => resolveBody(body));
  });
}

async function withProviderServer(
  handler: (
    req: IncomingMessage, res: ServerResponse, body: string,
  ) => void | Promise<void>,
): Promise<{
  baseUrl: string;
  hits: number;
  bodies: string[];
  close: () => Promise<void>;
}> {
  let hits = 0;
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    hits += 1;
    const body = await readBody(req);
    bodies.push(body);
    await handler(req, res, body);
  });
  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("provider server did not bind");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    get hits() { return hits; },
    bodies,
    close: () => new Promise((resolveClose, reject) => {
      server.close((err) => err ? reject(err) : resolveClose());
    }),
  };
}

describe("rift configure --preset", () => {
  it.each([
    {
      preset: "openai",
      secret: "openai-api-key",
      envName: "RIFT_SECRET_OPENAI_API_KEY",
      baseUrl: "https://api.openai.com/v1",
      provider: "openai",
    },
    {
      preset: "deepseek",
      secret: "deepseek-api-key",
      envName: "RIFT_SECRET_DEEPSEEK_API_KEY",
      baseUrl: "https://api.deepseek.com/v1",
      provider: "openai-compatible",
    },
    {
      preset: "openrouter",
      secret: "openrouter-api-key",
      envName: "RIFT_SECRET_OPENROUTER_API_KEY",
      baseUrl: "https://openrouter.ai/api/v1",
      provider: "openai-compatible",
    },
  ] as const)("writes a valid $preset profile with secret references only", async (row) => {
    const dir = await initProject();
    const secretValue = `sk-${row.preset}-live-secret-value`;
    const missingModel = await run([
      "configure", "--project", dir, "--enable", "--preset", row.preset,
    ]);
    expect(missingModel.code).not.toBe(0);
    expect(missingModel.out).toMatch(/--model/);

    const applied = await run([
      "configure", "--project", dir, "--enable",
      "--preset", row.preset, "--model", `${row.preset}-test-model`,
    ], { [row.envName]: secretValue });
    expect(applied.code, applied.out).toBe(0);
    expect(applied.out).not.toContain(secretValue);

    const yamlText = readFileSync(join(dir, "rift.yaml"), "utf8");
    expect(yamlText).toContain(`provider: ${row.provider}`);
    expect(yamlText).toContain(`model: ${row.preset}-test-model`);
    expect(yamlText).toContain(`base_url: ${row.baseUrl}`);
    expect(yamlText).toContain(`api_key_secret: ${row.secret}`);
    expect(yamlText).not.toContain(secretValue);
    expect(yamlText).not.toMatch(/sk-[A-Za-z0-9]/);

    const validated = await run(["validate", dir]);
    expect(validated.code, validated.out).toBe(0);

    const ready = await run(["configure", "--check", "--project", dir], {
      [row.envName]: secretValue,
    });
    expect(ready.code, ready.out).toBe(0);
    expect(ready.out).toContain("Configuration READY");
    expect(ready.out).not.toContain(secretValue);
  }, 30_000);

  it("writes a valid keyless loopback ollama profile", async () => {
    const dir = await initProject();
    const applied = await run([
      "configure", "--project", dir, "--enable",
      "--preset", "ollama", "--model", "llama-test",
    ]);
    expect(applied.code, applied.out).toBe(0);
    const yamlText = readFileSync(join(dir, "rift.yaml"), "utf8");
    expect(yamlText).toContain("provider: ollama");
    expect(yamlText).toContain("model: llama-test");
    expect(yamlText).toMatch(/base_url: http:\/\/(127\.0\.0\.1|localhost):11434\/v1/);
    expect(yamlText).not.toMatch(/api_key_secret:/);
    expect(yamlText).not.toMatch(/sk-/);

    const validated = await run(["validate", dir]);
    expect(validated.code, validated.out).toBe(0);
    const ready = await run(["configure", "--check", "--project", dir]);
    expect(ready.code, ready.out).toBe(0);
    expect(ready.out).toContain("Configuration READY");
  }, 30_000);
});

describe("loopback-only keyless Ollama enforcement", () => {
  it.each([
    "http://127.0.0.1:11434/v1",
    "http://localhost:11434/v1",
    "http://[::1]:11434/v1",
  ])("accepts keyless ollama on %s", async (baseUrl) => {
    const dir = await initProject();
    const applied = await run([
      "configure", "--project", dir, "--enable",
      "--provider", "ollama", "--model", "llama-test",
      "--base-url", baseUrl,
    ]);
    expect(applied.code, applied.out).toBe(0);
    expect((await run(["validate", dir])).code).toBe(0);
  }, 30_000);

  it("rejects keyless remote hosts, spoofed loopback names, and non-ollama providers", async () => {
    const dir = await initProject();
    const original = readFileSync(join(dir, "rift.yaml"), "utf8");

    const remote = await run([
      "configure", "--project", dir, "--enable",
      "--provider", "ollama", "--model", "llama-test",
      "--base-url", "https://ollama.example.test/v1",
    ]);
    expect(remote.code).not.toBe(0);
    expect(remote.out).toMatch(/api_key_secret|keyless|loopback/i);

    const spoofed = await run([
      "configure", "--project", dir, "--enable",
      "--provider", "ollama", "--model", "llama-test",
      "--base-url", "http://127.0.0.1.evil.test:11434/v1",
    ]);
    expect(spoofed.code).not.toBe(0);
    expect(spoofed.out).toMatch(/HTTPS|loopback|keyless|api_key_secret/i);

    const nonOllama = await run([
      "configure", "--project", dir, "--enable",
      "--provider", "openai-compatible", "--model", "m",
      "--base-url", "http://127.0.0.1:11434/v1",
    ]);
    expect(nonOllama.code).not.toBe(0);
    expect(nonOllama.out).toMatch(/api_key_secret|keyless|ollama/i);

    expect(readFileSync(join(dir, "rift.yaml"), "utf8")).toBe(original);
  }, 30_000);
});

describe("unsupported provider is a configuration error", () => {
  it("lists supported providers and does not classify the failure as AUTH", async () => {
    const dir = await initProject();
    const result = await run([
      "configure", "--project", dir, "--enable",
      "--provider", "anthropic", "--model", "claude",
      "--api-key-secret", "provider-key",
    ]);
    expect(result.code).not.toBe(0);
    expect(result.out).toMatch(/UNSUPPORTED_PROVIDER|configuration/i);
    expect(result.out).toContain("openai-compatible");
    expect(result.out).toContain("openai");
    expect(result.out).toContain("ollama");
    expect(result.out).not.toMatch(/\bAUTH\b/);
  }, 30_000);
});

describe("rift configure --check --live", () => {
  it("keeps --check offline and probes only with --live", async () => {
    const dir = await initProject();
    const secret = "live-probe-secret-value";
    const server = await withProviderServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "probe-model",
        choices: [{
          message: { content: JSON.stringify({ ok: true }) },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 9, completion_tokens: 3 },
      }));
    });
    try {
      const applied = await run([
        "configure", "--project", dir, "--enable",
        "--provider", "openai-compatible", "--model", "probe-model",
        "--api-key-secret", "provider-key", "--base-url", server.baseUrl,
      ], { RIFT_SECRET_PROVIDER_KEY: secret });
      expect(applied.code, applied.out).toBe(0);

      const offline = await run(["configure", "--check", "--project", dir], {
        RIFT_SECRET_PROVIDER_KEY: secret,
      });
      expect(offline.code, offline.out).toBe(0);
      expect(offline.out).toContain("Configuration READY");
      expect(server.hits).toBe(0);

      const live = await run(
        ["configure", "--check", "--live", "--project", dir],
        { RIFT_SECRET_PROVIDER_KEY: secret },
      );
      expect(live.code, live.out).toBe(0);
      expect(server.hits).toBe(1);
      expect(live.out).toMatch(/latency/i);
      expect(live.out).toMatch(/9|input/i);
      expect(live.out).not.toContain(secret);
      expect(server.bodies[0]).not.toMatch(/rift\.yaml|capabilities|scenarios/);
      expect(server.bodies[0]).toContain("probe-model");
    } finally {
      await server.close();
    }
  }, 30_000);

  it("reports bad credentials, unknown model, unsupported structured output, and unreachable endpoints", async () => {
    const dir = await initProject();
    const secret = "sk-probe-should-never-print";

    const unauthorized = await withProviderServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `bad key ${secret}` } }));
    });
    try {
      expect((await run([
        "configure", "--project", dir, "--enable",
        "--provider", "openai-compatible", "--model", "probe-model",
        "--api-key-secret", "provider-key", "--base-url", unauthorized.baseUrl,
      ])).code).toBe(0);
      const live = await run(
        ["configure", "--check", "--live", "--project", dir],
        { RIFT_SECRET_PROVIDER_KEY: secret },
      );
      expect(live.code).not.toBe(0);
      expect(live.out).toMatch(/credential|401|403/i);
      expect(live.out).not.toContain(secret);
    } finally {
      await unauthorized.close();
    }

    const missingModel = await withProviderServer((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: { message: "model not found", code: "model_not_found" },
      }));
    });
    try {
      expect((await run([
        "configure", "--project", dir, "--enable",
        "--model", "missing-model", "--base-url", missingModel.baseUrl,
      ])).code).toBe(0);
      const live = await run(
        ["configure", "--check", "--live", "--project", dir],
        { RIFT_SECRET_PROVIDER_KEY: secret },
      );
      expect(live.code).not.toBe(0);
      expect(live.out).toMatch(/model/i);
    } finally {
      await missingModel.close();
    }

    const unstructured = await withProviderServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("plain-text-not-json");
    });
    try {
      expect((await run([
        "configure", "--project", dir, "--enable",
        "--model", "probe-model", "--base-url", unstructured.baseUrl,
      ])).code).toBe(0);
      const live = await run(
        ["configure", "--check", "--live", "--project", dir],
        { RIFT_SECRET_PROVIDER_KEY: secret },
      );
      expect(live.code).not.toBe(0);
      expect(live.out).toMatch(/structured|json/i);
    } finally {
      await unstructured.close();
    }

    expect((await run([
      "configure", "--project", dir, "--enable",
      "--model", "probe-model", "--base-url", "http://127.0.0.1:1/v1",
    ])).code).toBe(0);
    const unreachable = await run(
      ["configure", "--check", "--live", "--project", dir],
      { RIFT_SECRET_PROVIDER_KEY: secret },
    );
    expect(unreachable.code).not.toBe(0);
    expect(unreachable.out).toMatch(/unreachable|timeout|ECONNREFUSED/i);
    expect(unreachable.out).not.toContain(secret);
  }, 60_000);
});

describe("rift doctor --real", () => {
  it("keeps default doctor offline and fails --real with next commands", async () => {
    const dir = await initProject();
    const offline = await run(["doctor", "--project", dir, "--json"], {
      RIFT_AGENT_BROWSER_BIN: undefined,
    });
    expect(offline.code, offline.out).toBe(0);
    const offlineReport = JSON.parse(offline.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string; message: string }>;
    };
    expect(offlineReport.ok).toBe(true);
    expect(offlineReport.checks.find((c) => c.id === "provider")?.status).toBe("warn");

    const real = await run(["doctor", "--real", "--project", dir, "--json"], {
      RIFT_AGENT_BROWSER_BIN: undefined,
    });
    expect(real.code).not.toBe(0);
    const realReport = JSON.parse(real.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string; message: string }>;
    };
    expect(realReport.ok).toBe(false);
    const messages = realReport.checks.map((c) => c.message).join("\n");
    expect(messages).toMatch(/agent-browser|browser/i);
    expect(messages).toMatch(/exploration\.allowed/);
    expect(messages).toMatch(/configure/);
    expect(realReport.checks.some((c) => c.status === "fail")).toBe(true);
  }, 30_000);

  it("passes --real when browser, exploration, and provider are ready", async () => {
    const dir = await initProject();
    const yamlPath = join(dir, "rift.yaml");
    const yamlText = readFileSync(yamlPath, "utf8").replace(
      "baseUrl: https://staging.example.test",
      "baseUrl: https://staging.example.test\n    exploration:\n      allowed: true",
    );
    writeFileSync(yamlPath, yamlText);

    const applied = await run([
      "configure", "--project", dir, "--enable",
      "--preset", "openai", "--model", "gpt-test",
    ], { RIFT_SECRET_OPENAI_API_KEY: "doctor-real-secret" });
    expect(applied.code, applied.out).toBe(0);

    const real = await run(["doctor", "--real", "--project", dir, "--json"], {
      RIFT_AGENT_BROWSER_BIN: FAKE_BROWSER,
      RIFT_SECRET_OPENAI_API_KEY: "doctor-real-secret",
    });
    expect(real.code, real.out).toBe(0);
    const report = JSON.parse(real.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "provider")?.status).toBe("ok");
  }, 30_000);
});
