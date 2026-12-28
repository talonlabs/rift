import { afterEach, describe, expect, it } from "vitest";
import {
  OpenAiCompatibleProvider,
  coerceGapId,
  normalizeGapId,
  parseStructuredProviderContent,
  runExploration,
  type ActionResult,
  type ExploreContext,
  type ExplorationSession,
  type ExplorationTrace,
  type LlmProvider,
  type Observation,
  type ProviderError,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-parser-bugs",
  scenarioId: "s",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173/",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 100_000, steps: 60, wallClockMs: 900_000 },
};

const TRACE = {
  storage: "local" as const,
  manifest: ".rift/explorations/exp-parser-bugs/manifest.json",
  manifest_sha256: "a".repeat(64),
};

const VALID_DONE = JSON.stringify({ status: "done", gap: "g1" });

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completion(content: string | null, extra: Record<string, unknown> = {}) {
  return {
    model: "test-model",
    choices: [{
      message: {
        content,
        ...(extra.message as Record<string, unknown> | undefined),
      },
      finish_reason: extra.finish_reason ?? "stop",
    }],
    usage: extra.usage ?? { prompt_tokens: 11, completion_tokens: 7 },
  };
}

class SessionStub implements ExplorationSession {
  performCalls = 0;
  async start(): Promise<void> {}
  async observe(): Promise<Observation> {
    return {
      url: CONTEXT.baseUrl, snapshot: [], fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
    };
  }
  async performAction(): Promise<ActionResult> {
    this.performCalls += 1;
    return { status: "EXECUTED", matches: 1 };
  }
  async collectTrace(): Promise<ExplorationTrace> {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> {}
}

function providerWith(
  fetchImpl: typeof fetch,
  extra: { reasoningEffort?: string } = {},
): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    model: "test-model",
    apiKey: "sk-test-secret-value-123456",
    sleep: async () => undefined,
    fetchImpl,
    ...extra,
  });
}

const ORIGINAL_REASONING_EFFORT = process.env.RIFT_PROVIDER_REASONING_EFFORT;

afterEach(() => {
  if (ORIGINAL_REASONING_EFFORT === undefined) {
    delete process.env.RIFT_PROVIDER_REASONING_EFFORT;
  } else {
    process.env.RIFT_PROVIDER_REASONING_EFFORT = ORIGINAL_REASONING_EFFORT;
  }
});

describe("non-string gap normalization", () => {
  it("coerces object, array, and number gap values without throwing", () => {
    expect(coerceGapId({ id: "order.request_refund" })).toBe("order.request_refund");
    expect(coerceGapId(["catalog.view"])).toBe("catalog.view");
    expect(coerceGapId(3)).toBe("3");
    expect(normalizeGapId({ unexpected: true })).toBe("explore");
    expect(() => `${normalizeGapId({ id: "g1" }).replace(/[^a-z0-9._-]+/gi, ".")}`)
      .not.toThrow();
  });

  it("never throws replace is not a function for a non-string compact gap", async () => {
    const gaps: unknown[] = [
      { id: "g1" },
      ["g1"],
      1,
      { unexpected: true },
    ];
    for (const gap of gaps) {
      let calls = 0;
      const provider: LlmProvider = {
        providerId: "fake",
        modelId: "fake-1",
        async complete(_request: ProviderRequest) {
          calls += 1;
          const structured = calls === 1
            ? { status: "action", kind: "observe", gap }
            : { status: "done", gap: "g1" };
          return {
            content: JSON.stringify(structured),
            structured,
            usage: { inputTokens: 8, outputTokens: 4 },
            provider: "fake",
            model: "fake-1",
            finishReason: "stop",
          };
        },
      };
      const session = new SessionStub();
      await expect(runExploration({
        provider, session, context: CONTEXT, intent: "finish", gaps: ["g1"],
        finalizeTrace: () => TRACE,
      })).resolves.toMatchObject({ status: "completed" });
      expect(session.performCalls).toBe(1);
    }
  });
});

describe("reasoning-model length truncation", () => {
  it("retries finish_reason=length reasoning_content-only with reasoning_effort low", async () => {
    delete process.env.RIFT_PROVIDER_REASONING_EFFORT;
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const provider = providerWith(async (_url, init) => {
      calls += 1;
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls === 1) {
        return jsonResponse(200, completion(null, {
          message: { reasoning_content: "long chain of thought" },
          finish_reason: "length",
          usage: { prompt_tokens: 40, completion_tokens: 8_192 },
        }));
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 48, completion_tokens: 12 },
      }));
    });
    const response = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 8_192,
      timeoutMs: 1_000,
      remainingTokens: 50_000,
    });
    expect(calls).toBe(2);
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
    expect(bodies[0]?.max_tokens).toBe(8_192);
    expect(bodies[1]?.reasoning_effort).toBe("low");
    expect(bodies[1]?.max_tokens).toBe(8_192);
    const retryMessages = bodies[1]?.messages as Array<{ content: string }>;
    expect(retryMessages.some((m) =>
      m.content.includes("Return ONLY the compact JSON object immediately"))).toBe(true);
    expect(response.structured).toEqual({ status: "done", gap: "g1" });
  });

  it("falls back cleanly when the provider rejects reasoning_effort with HTTP 400", async () => {
    delete process.env.RIFT_PROVIDER_REASONING_EFFORT;
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const provider = providerWith(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.reasoning_effort !== undefined) {
        return jsonResponse(400, {
          error: { message: "unknown parameter: reasoning_effort" },
        });
      }
      return jsonResponse(200, completion(VALID_DONE));
    }, { reasoningEffort: "low" });
    const response = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
    });
    expect(calls).toBe(2);
    expect(bodies[0]?.reasoning_effort).toBe("low");
    expect(bodies[1]?.reasoning_effort).toBeUndefined();
    expect(response.structured).toEqual({ status: "done", gap: "g1" });
  });
});

describe("structured JSON extraction and retry", () => {
  it("extracts markdown-fenced JSON before failing parse", async () => {
    const fenced = "```json\n{\"status\":\"done\",\"gap\":\"g1\"}\n```";
    expect(parseStructuredProviderContent(fenced)).toEqual({
      status: "done", gap: "g1",
    });
    expect(parseStructuredProviderContent(
      "Here is the proposal:\n{\"status\":\"done\",\"gap\":\"g1\"}\nThanks.",
    )).toEqual({ status: "done", gap: "g1" });

    const provider = providerWith(async () => jsonResponse(200, completion(fenced)));
    const response = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
    });
    expect(response.structured).toEqual({ status: "done", gap: "g1" });
  });

  it("retries invalid JSON once with a JSON-only reminder and recovers", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const provider = providerWith(async (_url, init) => {
      calls += 1;
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls === 1) {
        return jsonResponse(200, completion("not-json at all", {
          usage: { prompt_tokens: 8, completion_tokens: 3 },
        }));
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      }));
    });
    const response = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
      remainingTokens: 10_000,
    });
    expect(calls).toBe(2);
    const retryMessages = bodies[1]?.messages as Array<{ content: string }>;
    expect(retryMessages.some((m) =>
      m.content.includes("Return ONLY one compact JSON object"))).toBe(true);
    expect(response.structured).toEqual({ status: "done", gap: "g1" });
  });

  it("still fails closed after the invalid-JSON retry is exhausted", async () => {
    let calls = 0;
    const provider = providerWith(async () => {
      calls += 1;
      return jsonResponse(200, completion("still-not-json"));
    });
    const err = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
    }).catch((e: unknown) => e) as ProviderError;
    expect(calls).toBe(2);
    expect(err.kind).toBe("INVALID_RESPONSE");
    expect(err.message).toMatch(/not valid JSON/i);
  });
});
