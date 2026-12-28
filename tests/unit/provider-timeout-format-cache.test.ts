import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS,
  OpenAiCompatibleProvider,
  ProviderError,
  resetStructuredOutputCompatibilityCache,
  resolveProviderRequestTimeoutMs,
} from "../../packages/explorer/src/index.js";

const ORIGINAL_TIMEOUT = process.env.RIFT_PROVIDER_TIMEOUT_MS;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completion(content: string) {
  return {
    model: "cache-model",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 4, completion_tokens: 2 },
  };
}

function hangingFetch(): typeof fetch {
  return (async (_url, init) => new Promise<Response>((_resolve, reject) => {
    const abort = () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    };
    if (init?.signal?.aborted) abort();
    else init?.signal?.addEventListener("abort", abort, { once: true });
  })) as typeof fetch;
}

afterEach(() => {
  resetStructuredOutputCompatibilityCache();
  if (ORIGINAL_TIMEOUT === undefined) delete process.env.RIFT_PROVIDER_TIMEOUT_MS;
  else process.env.RIFT_PROVIDER_TIMEOUT_MS = ORIGINAL_TIMEOUT;
});

describe("provider request timeout configuration", () => {
  it("defaults the historical 60s loop timeout to 90000ms", () => {
    delete process.env.RIFT_PROVIDER_TIMEOUT_MS;
    expect(DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS).toBe(90_000);
    expect(resolveProviderRequestTimeoutMs(60_000)).toBe(90_000);
    expect(resolveProviderRequestTimeoutMs(1_000)).toBe(1_000);
  });

  it("lets RIFT_PROVIDER_TIMEOUT_MS override the 90000ms default", () => {
    process.env.RIFT_PROVIDER_TIMEOUT_MS = "120000";
    expect(resolveProviderRequestTimeoutMs(60_000)).toBe(120_000);
    expect(resolveProviderRequestTimeoutMs(90_000)).toBe(120_000);
  });

  it("rejects invalid RIFT_PROVIDER_TIMEOUT_MS values clearly", () => {
    for (const value of ["abc", "0", "-1", "4999", "300001", "90000.5"]) {
      process.env.RIFT_PROVIDER_TIMEOUT_MS = value;
      expect(() => resolveProviderRequestTimeoutMs(60_000)).toThrow(ProviderError);
      try {
        resolveProviderRequestTimeoutMs(60_000);
      } catch (e) {
        expect(e).toBeInstanceOf(ProviderError);
        expect((e as ProviderError).kind).toBe("CONFIG");
        expect((e as ProviderError).message).toMatch(/RIFT_PROVIDER_TIMEOUT_MS/);
      }
    }
  });

  it("uses the env timeout on a live request instead of 90000ms", async () => {
    process.env.RIFT_PROVIDER_TIMEOUT_MS = "5000";
    const provider = new OpenAiCompatibleProvider({
      model: "timeout-model",
      apiKey: "k",
      maxRetries: 0,
      fetchImpl: hangingFetch(),
    });
    const started = Date.now();
    const err = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      maxTokens: 8,
      timeoutMs: 60_000,
    }).catch((e: unknown) => e) as ProviderError;
    const elapsed = Date.now() - started;
    expect(err.kind).toBe("TIMEOUT");
    expect(err.message).toContain("5000ms");
    expect(elapsed).toBeGreaterThanOrEqual(4_500);
    expect(elapsed).toBeLessThan(8_000);
  }, 15_000);
});

describe("per-endpoint response_format fallback cache", () => {
  it("skips json_schema on the second call after one HTTP 400 rejection", async () => {
    const formats: Array<string | null> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        response_format?: { type?: string };
      };
      formats.push(body.response_format?.type ?? null);
      if (body.response_format?.type === "json_schema") {
        return jsonResponse(400, {
          error: { message: "response_format json_schema is not supported" },
        });
      }
      return jsonResponse(200, completion("{\"ok\":true}"));
    };
    const options = {
      model: "DeepSeek-V4.1-Flash",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1",
      fetchImpl,
    };
    const request = {
      system: "s",
      messages: [{ role: "user" as const, content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 16,
      timeoutMs: 1_000,
    };

    await new OpenAiCompatibleProvider(options).complete(request);
    expect(formats).toEqual(["json_schema", "json_object"]);

    formats.length = 0;
    await new OpenAiCompatibleProvider(options).complete(request);
    expect(formats).toEqual(["json_object"]);
  });

  it("skips straight to prompt mode after json_object is also rejected", async () => {
    const formats: Array<string | null> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        response_format?: { type?: string };
      };
      formats.push(body.response_format?.type ?? null);
      if (body.response_format?.type === "json_schema") {
        return jsonResponse(400, {
          error: { message: "response_format json_schema is not supported" },
        });
      }
      if (body.response_format?.type === "json_object") {
        return jsonResponse(422, {
          error: { message: "response_format json_object is not supported" },
        });
      }
      return jsonResponse(200, completion("{\"ok\":true}"));
    };
    const options = {
      model: "cache-model",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1/",
      fetchImpl,
    };
    const request = {
      system: "s",
      messages: [{ role: "user" as const, content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 16,
      timeoutMs: 1_000,
    };

    await new OpenAiCompatibleProvider(options).complete(request);
    expect(formats).toEqual(["json_schema", "json_object", null]);

    formats.length = 0;
    await new OpenAiCompatibleProvider(options).complete(request);
    expect(formats).toEqual([null]);
  });

  it("does not poison the cache on HTTP 500, 429, or timeout", async () => {
    const request = {
      system: "s",
      messages: [{ role: "user" as const, content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 16,
      timeoutMs: 40,
    };

    for (const status of [500, 429]) {
      resetStructuredOutputCompatibilityCache();
      const formats: Array<string | null> = [];
      const failing = new OpenAiCompatibleProvider({
        model: "transient-model",
        apiKey: "k",
        baseUrl: "https://gateway.example.test/v1",
        maxRetries: 0,
        sleep: async () => undefined,
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as {
            response_format?: { type?: string };
          };
          formats.push(body.response_format?.type ?? null);
          return jsonResponse(status, { error: { message: "try later" } });
        },
      });
      await failing.complete(request).catch(() => undefined);
      expect(formats[0]).toBe("json_schema");

      formats.length = 0;
      const next = new OpenAiCompatibleProvider({
        model: "transient-model",
        apiKey: "k",
        baseUrl: "https://gateway.example.test/v1",
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as {
            response_format?: { type?: string };
          };
          formats.push(body.response_format?.type ?? null);
          return jsonResponse(200, completion("{\"ok\":true}"));
        },
      });
      await next.complete(request);
      expect(formats).toEqual(["json_schema"]);
    }

    resetStructuredOutputCompatibilityCache();
    const timeoutFormats: Array<string | null> = [];
    const timedOut = new OpenAiCompatibleProvider({
      model: "transient-model",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1",
      maxRetries: 0,
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          response_format?: { type?: string };
        };
        timeoutFormats.push(body.response_format?.type ?? null);
        return hangingFetch()(_url, init);
      }) as typeof fetch,
    });
    const timeoutErr = await timedOut.complete(request).catch((e: unknown) => e) as ProviderError;
    expect(timeoutErr.kind).toBe("TIMEOUT");
    expect(timeoutFormats).toEqual(["json_schema"]);

    timeoutFormats.length = 0;
    const afterTimeout = new OpenAiCompatibleProvider({
      model: "transient-model",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          response_format?: { type?: string };
        };
        timeoutFormats.push(body.response_format?.type ?? null);
        return jsonResponse(200, completion("{\"ok\":true}"));
      },
    });
    await afterTimeout.complete({ ...request, timeoutMs: 1_000 });
    expect(timeoutFormats).toEqual(["json_schema"]);
  });

  it("isolates cache entries by normalized baseUrl and model", async () => {
    const formats: string[] = [];
    const rejecting: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        model?: string;
        response_format?: { type?: string };
      };
      formats.push(`${body.model}:${body.response_format?.type ?? "prompt"}`);
      if (body.response_format?.type === "json_schema") {
        return jsonResponse(400, {
          error: { message: "response_format json_schema is not supported" },
        });
      }
      return jsonResponse(200, completion("{\"ok\":true}"));
    };
    await new OpenAiCompatibleProvider({
      model: "model-a",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1",
      fetchImpl: rejecting,
    }).complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 16,
      timeoutMs: 1_000,
    });

    formats.length = 0;
    await new OpenAiCompatibleProvider({
      model: "model-b",
      apiKey: "k",
      baseUrl: "https://gateway.example.test/v1",
      fetchImpl: rejecting,
    }).complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 16,
      timeoutMs: 1_000,
    });
    expect(formats[0]).toBe("model-b:json_schema");
  });
});
