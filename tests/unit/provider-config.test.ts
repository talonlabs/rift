import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import {
  OpenAiCompatibleProvider,
  ProviderError,
  SUPPORTED_AI_PROVIDERS,
  allowsKeylessOllama,
  createProviderFromConfig,
  isLoopbackHostname,
  probeProviderConfiguration,
  validateProviderBaseUrl,
} from "../../packages/explorer/src/index.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody) => {
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    req.on("end", () => resolveBody(body));
  });
}

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<{ baseUrl: string; close: () => Promise<void>; bodies: string[] }> {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    bodies.push(body);
    handler(req, res, body);
  });
  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not bind");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    bodies,
    close: () => new Promise((resolveClose, reject) => {
      server.closeAllConnections();
      server.close((err) => err ? reject(err) : resolveClose());
    }),
  };
}

describe("loopback hostname validation", () => {
  it("accepts exact loopback hosts and rejects spoofed or remote hosts", () => {
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("LOCALHOST")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);

    expect(isLoopbackHostname("127.0.0.1.evil.test")).toBe(false);
    expect(isLoopbackHostname("localhost.evil.test")).toBe(false);
    expect(isLoopbackHostname("127.0.0.2")).toBe(false);
    expect(isLoopbackHostname("0.0.0.0")).toBe(false);
    expect(isLoopbackHostname("192.168.1.10")).toBe(false);
    expect(isLoopbackHostname("example.test")).toBe(false);
  });

  it("allows HTTP only for strict loopback URLs", () => {
    expect(validateProviderBaseUrl("http://127.0.0.1:11434/v1"))
      .toBe("http://127.0.0.1:11434/v1");
    expect(validateProviderBaseUrl("http://localhost:11434/v1"))
      .toBe("http://localhost:11434/v1");
    expect(validateProviderBaseUrl("http://[::1]:11434/v1"))
      .toBe("http://[::1]:11434/v1");
    expect(() => validateProviderBaseUrl("http://127.0.0.1.evil.test/v1"))
      .toThrow(/HTTPS|loopback/i);
    expect(() => validateProviderBaseUrl("http://192.168.0.8:11434/v1"))
      .toThrow(/HTTPS|loopback/i);
  });
});

describe("loopback-only keyless Ollama", () => {
  it("allows keyless auth only for ollama on loopback endpoints", () => {
    expect(allowsKeylessOllama("ollama", "http://127.0.0.1:11434/v1")).toBe(true);
    expect(allowsKeylessOllama("ollama", "http://localhost:11434/v1")).toBe(true);
    expect(allowsKeylessOllama("ollama", "http://[::1]:11434/v1")).toBe(true);
    expect(allowsKeylessOllama("ollama", "https://ollama.example.test/v1")).toBe(false);
    expect(allowsKeylessOllama("ollama", "http://127.0.0.1.evil.test:11434/v1")).toBe(false);
    expect(allowsKeylessOllama("openai-compatible", "http://127.0.0.1:11434/v1")).toBe(false);
    expect(allowsKeylessOllama("openai", "http://localhost:11434/v1")).toBe(false);
  });

  it("builds a keyless ollama provider for loopback and omits Authorization", async () => {
    let seenAuth: string | undefined = "unset";
    const provider = createProviderFromConfig(
      {
        enabled: true, provider: "ollama", model: "llama-test",
        base_url: "http://127.0.0.1:11434/v1",
      },
      {
        env: {},
        fetchImpl: async (_url, init) => {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          seenAuth = headers.authorization;
          return jsonResponse(200, {
            choices: [{ message: { content: "{\"ok\":true}" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 3, completion_tokens: 2 },
          });
        },
      },
    );
    await provider.complete({
      system: "s", messages: [{ role: "user", content: "go" }],
      maxTokens: 8, timeoutMs: 1_000,
    });
    expect(seenAuth).toBeUndefined();
  });

  it("rejects keyless non-ollama and non-loopback ollama as configuration errors", () => {
    expect(() => createProviderFromConfig(
      {
        enabled: true, provider: "openai-compatible", model: "m",
        base_url: "http://127.0.0.1:11434/v1",
      },
      { env: {} },
    )).toThrow(/api_key_secret|BYOK|secret/i);

    try {
      createProviderFromConfig(
        {
          enabled: true, provider: "ollama", model: "m",
          base_url: "https://ollama.example.test/v1",
        },
        { env: {} },
      );
      throw new Error("expected keyless remote ollama to fail");
    } catch (e) {
      expect(e).toBeInstanceOf(ProviderError);
      expect((e as ProviderError).kind).toBe("CONFIG");
      expect((e as ProviderError).message).toMatch(/loopback|api_key_secret|keyless/i);
    }
  });
});

describe("unsupported provider classification", () => {
  it("reports unsupported providers as CONFIG / UNSUPPORTED_PROVIDER, not AUTH", () => {
    expect(SUPPORTED_AI_PROVIDERS).toEqual(
      expect.arrayContaining(["openai-compatible", "openai", "ollama"]),
    );
    try {
      createProviderFromConfig(
        {
          enabled: true, provider: "anthropic", model: "m",
          api_key_secret: "provider-key",
        },
        { env: { RIFT_SECRET_PROVIDER_KEY: "sk-hidden-value" } },
      );
      throw new Error("expected unsupported provider to fail");
    } catch (e) {
      expect(e).toBeInstanceOf(ProviderError);
      const err = e as ProviderError;
      expect(err.kind).toBe("CONFIG");
      expect(err.kind).not.toBe("AUTH");
      expect(err.message).toContain("UNSUPPORTED_PROVIDER");
      expect(err.message).toContain("openai-compatible");
      expect(err.message).toContain("openai");
      expect(err.message).toContain("ollama");
      expect(err.message).not.toContain("sk-hidden-value");
    }
  });
});

describe("live configuration probe", () => {
  it("sends one minimal structured request and reports latency plus usage", async () => {
    const secret = "probe-secret-value-do-not-leak";
    const server = await withServer((req, res, body) => {
      expect(req.url).toBe("/v1/chat/completions");
      const parsed = JSON.parse(body) as Record<string, unknown>;
      expect(parsed.model).toBe("probe-model");
      expect(parsed.response_format).toBeDefined();
      expect(JSON.stringify(parsed)).not.toMatch(/rift\.yaml|capabilities\/|scenarios\//);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "probe-model",
        choices: [{
          message: { content: JSON.stringify({ ok: true }) },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 11, completion_tokens: 4 },
      }));
    });
    try {
      const result = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "probe-model",
        baseUrl: server.baseUrl,
        apiKey: secret,
      });
      expect(result.ok).toBe(true);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      expect(result.usage).toEqual({ inputTokens: 11, outputTokens: 4 });
      expect(result.message).toMatch(/latency/i);
      expect(result.message).not.toContain(secret);
      expect(server.bodies).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("classifies 401/403 as bad credentials without leaking the key", async () => {
    const secret = "sk-live-probe-secret-abcdef";
    const server = await withServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: { message: `invalid api key ${secret}` },
      }));
    });
    try {
      const result = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "probe-model",
        baseUrl: server.baseUrl,
        apiKey: secret,
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("BAD_CREDENTIALS");
      expect(result.message).toMatch(/credential|401|403|auth/i);
      expect(result.message).not.toContain(secret);
    } finally {
      await server.close();
    }
  });

  it("classifies unknown models from 404 or model-not-found", async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: { message: "model not found", code: "model_not_found" },
      }));
    });
    try {
      const result = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "missing-model",
        baseUrl: server.baseUrl,
        apiKey: "k",
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("UNKNOWN_MODEL");
      expect(result.message).toMatch(/model/i);
    } finally {
      await server.close();
    }
  });

  it("classifies unsupported structured output from 400/422 or non-JSON", async () => {
    const badStatus = await withServer((_req, res) => {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: { message: "response_format json_schema is not supported" },
      }));
    });
    try {
      const result = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "probe-model",
        baseUrl: badStatus.baseUrl,
        apiKey: "k",
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("UNSUPPORTED_STRUCTURED_OUTPUT");
    } finally {
      await badStatus.close();
    }

    const nonJson = await withServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("not-json");
    });
    try {
      const result = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "probe-model",
        baseUrl: nonJson.baseUrl,
        apiKey: "k",
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("UNSUPPORTED_STRUCTURED_OUTPUT");
    } finally {
      await nonJson.close();
    }
  });

  it("classifies unreachable endpoints and timeouts", async () => {
    const unreachable = await probeProviderConfiguration({
      provider: "openai-compatible",
      model: "probe-model",
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "k",
      timeoutMs: 500,
    });
    expect(unreachable.ok).toBe(false);
    expect(unreachable.code).toBe("UNREACHABLE");
    expect(unreachable.message).toMatch(/unreachable|timeout|ECONNREFUSED/i);

    const hanging = await withServer(() => {
      // Leave the request open until the probe times out.
    });
    try {
      const timedOut = await probeProviderConfiguration({
        provider: "openai-compatible",
        model: "probe-model",
        baseUrl: hanging.baseUrl,
        apiKey: "k",
        timeoutMs: 200,
      });
      expect(timedOut.ok).toBe(false);
      expect(timedOut.code).toBe("UNREACHABLE");
      expect(timedOut.message).toMatch(/timeout|unreachable/i);
    } finally {
      await hanging.close();
    }
  });

  it("never includes the API key in probe diagnostics", async () => {
    const secret = "super-secret-probe-key-999";
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: secret,
      fetchImpl: async () => jsonResponse(403, {
        error: { message: `forbidden ${secret}` },
      }),
    });
    const err = await provider.complete({
      system: "s", messages: [], maxTokens: 4, timeoutMs: 500,
    }).catch((e: unknown) => e) as ProviderError;
    expect(err.message).not.toContain(secret);

    const result = await probeProviderConfiguration({
      provider: "openai-compatible",
      model: "m",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: secret,
      timeoutMs: 300,
      fetchImpl: async () => {
        throw new Error(`connect failed using ${secret}`);
      },
    });
    expect(result.message).not.toContain(secret);
  });
});
