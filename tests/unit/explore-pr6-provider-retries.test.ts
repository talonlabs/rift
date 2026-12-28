import { describe, expect, it } from "vitest";
import {
  OpenAiCompatibleProvider,
  resetStructuredOutputCompatibilityCache,
  runExploration,
  type ActionResult,
  type ExploreContext,
  type ExplorationSession,
  type ExplorationTrace,
  type Observation,
  type ProviderError,
} from "../../packages/explorer/src/index.js";
import { validate } from "../../packages/schema/src/index.js";
import {
  isNegativeKnowledgeReason,
  loadNegativeKnowledge,
  NEGATIVE_KNOWLEDGE_REASONS,
} from "../../packages/knowledge/src/index.js";
import {
  formatExploreFailureDiagnostics,
  redactExploreCliText,
} from "../../apps/cli/src/commands/explore.js";
import type { NegativeKnowledge } from "../../packages/contracts/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-pr6",
  scenarioId: "s",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173/",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 100_000, steps: 60, wallClockMs: 900_000 },
};

const TRACE = {
  storage: "local" as const,
  manifest: ".rift/explorations/exp-pr6/manifest.json",
  manifest_sha256: "a".repeat(64),
};

const VALID_DONE = JSON.stringify({ status: "done" });
const VALID_PROPOSAL_IN_REASONING = JSON.stringify({
  status: "action",
  gap: "g1",
  step: { stepKey: "from.reasoning", assertionContracts: [] },
  action: {
    intent: "should never execute",
    action: { kind: "click" },
    target: {
      semantic: { role: "button", purpose: "nope" },
      locatorCandidates: [
        { strategy: "role_name", role: "button", name: "Nope", exact: true },
      ],
    },
    expectedSideEffect: "L-READ",
  },
});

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
): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    model: "test-model",
    apiKey: "sk-test-secret-value-123456",
    sleep: async () => undefined,
    fetchImpl,
  });
}

describe("PR 6 bounded content retries", () => {
  it("recovers on the next valid response after empty content", async () => {
    let calls = 0;
    const provider = providerWith(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(200, completion(null, {
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }));
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      }));
    });
    const session = new SessionStub();
    const result = await runExploration({
      provider, session, context: CONTEXT, intent: "finish", gaps: ["g1"],
      finalizeTrace: () => TRACE,
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("completed");
    expect(result.cost.providerCalls).toBe(2);
    expect(result.cost.tokens).toBe(10 + 4 + 12 + 5);
    expect(session.performCalls).toBe(0);
  });

  it("recovers on the next valid response after malformed JSON", async () => {
    let calls = 0;
    const provider = providerWith(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(200, completion("{not-json", {
          usage: { prompt_tokens: 8, completion_tokens: 3 },
        }));
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      }));
    });
    const result = await runExploration({
      provider, session: new SessionStub(), context: CONTEXT,
      intent: "finish", gaps: ["g1"], finalizeTrace: () => TRACE,
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("completed");
    expect(result.cost.tokens).toBe(8 + 3 + 9 + 4);
  });

  it("retries truncated output once and raises max_tokens within remaining budget", async () => {
    const seenMaxTokens: number[] = [];
    let calls = 0;
    const provider = providerWith(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { max_tokens: number };
      seenMaxTokens.push(body.max_tokens);
      if (calls === 1) {
        return jsonResponse(200, completion('{"status":', {
          finish_reason: "length",
          usage: { prompt_tokens: 20, completion_tokens: 16 },
        }));
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      }));
    });
    const result = await runExploration({
      provider, session: new SessionStub(), context: CONTEXT,
      intent: "finish", gaps: ["g1"],
      maxTokensPerCall: 16,
      finalizeTrace: () => TRACE,
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("completed");
    expect(seenMaxTokens[0]).toBe(16);
    expect(seenMaxTokens[1]).toBeGreaterThan(16);
    expect(seenMaxTokens[1]).toBeLessThanOrEqual(100_000);
    expect(result.cost.tokens).toBe(20 + 16 + 20 + 6);
  });

  it("never parses reasoning_content as an action proposal", async () => {
    let calls = 0;
    const provider = providerWith(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(200, {
          model: "test-model",
          choices: [{
            message: {
              content: null,
              reasoning_content: VALID_PROPOSAL_IN_REASONING,
            },
            finish_reason: "stop",
          }],
          usage: { prompt_tokens: 14, completion_tokens: 40 },
        });
      }
      return jsonResponse(200, completion(VALID_DONE, {
        usage: { prompt_tokens: 15, completion_tokens: 4 },
      }));
    });
    const session = new SessionStub();
    const result = await runExploration({
      provider, session, context: CONTEXT, intent: "finish", gaps: ["g1"],
      finalizeTrace: () => TRACE,
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("completed");
    expect(session.performCalls).toBe(0);
    expect(result.draftSteps).toHaveLength(0);
    expect(result.cost.tokens).toBe(14 + 40 + 15 + 4);
  });

  it("stops after one content retry and counts usage exactly once per call", async () => {
    let calls = 0;
    const attempts: Array<{ failed: boolean; usage?: { inputTokens: number; outputTokens: number } }> = [];
    const provider = providerWith(async () => {
      calls += 1;
      return jsonResponse(200, completion("not-json", {
        usage: { prompt_tokens: 6, completion_tokens: 2 },
      }));
    });
    const err = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
      remainingTokens: 10_000,
      onAttempt: (info) => { attempts.push(info); },
    }).catch((e: unknown) => e) as ProviderError;
    expect(calls).toBe(2);
    expect(err.kind).toBe("INVALID_RESPONSE");
    expect(attempts).toHaveLength(2);
    expect(attempts.every((a) => a.failed)).toBe(true);
    expect(attempts[0]?.usage).toEqual({ inputTokens: 6, outputTokens: 2 });
    expect(attempts[1]?.usage).toEqual({ inputTokens: 6, outputTokens: 2 });
  });
});

describe("PR 6 structured-output capability fallback", () => {
  it("falls back json_schema 400/422 -> json_object -> prompt-only with identical local validation", async () => {
    const formats: Array<unknown> = [];
    let calls = 0;
    const provider = providerWith(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as {
        response_format?: unknown;
      };
      formats.push(body.response_format ?? null);
      if (calls === 1) {
        return jsonResponse(400, {
          error: { message: "response_format json_schema is not supported" },
        });
      }
      if (calls === 2) {
        return jsonResponse(422, {
          error: { message: "response_format json_object is not supported" },
        });
      }
      return jsonResponse(200, completion(VALID_DONE));
    });
    const response = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object", required: ["status"] },
      maxTokens: 32,
      timeoutMs: 1_000,
    });
    expect(calls).toBe(3);
    expect(formats[0]).toMatchObject({ type: "json_schema" });
    expect(formats[1]).toEqual({ type: "json_object" });
    expect(formats[2]).toBeNull();
    expect(response.structured).toEqual({ status: "done" });

    // Force prompt-only by rejecting both structured modes first.
    // Reset the process cache so this second provider starts at
    // json_schema rather than inheriting the first provider's downgrade.
    resetStructuredOutputCompatibilityCache();
    let fallbackCalls = 0;
    const rejecting = providerWith(async (_url, init) => {
      fallbackCalls += 1;
      const body = JSON.parse(String(init?.body)) as { response_format?: { type?: string } };
      if (body.response_format?.type === "json_schema") {
        return jsonResponse(400, { error: { message: "no json_schema" } });
      }
      if (body.response_format?.type === "json_object") {
        return jsonResponse(422, { error: { message: "no json_object" } });
      }
      return jsonResponse(200, completion("still-not-json"));
    });
    const err = await rejecting.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      responseSchema: { type: "object" },
      maxTokens: 32,
      timeoutMs: 1_000,
    }).catch((e: unknown) => e) as ProviderError;
    expect(fallbackCalls).toBeGreaterThanOrEqual(3);
    expect(err.kind).toBe("INVALID_RESPONSE");
    expect(err.message).toMatch(/not valid JSON/i);
  });

  it("never retries or falls back on HTTP 401/403", async () => {
    for (const status of [401, 403]) {
      let calls = 0;
      const formats: unknown[] = [];
      const provider = providerWith(async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body)) as { response_format?: unknown };
        formats.push(body.response_format ?? null);
        return jsonResponse(status, {
          error: { message: "invalid api key sk-test-secret-value-123456" },
        });
      });
      const err = await provider.complete({
        system: "s",
        messages: [{ role: "user", content: "go" }],
        responseSchema: { type: "object" },
        maxTokens: 32,
        timeoutMs: 1_000,
      }).catch((e: unknown) => e) as ProviderError;
      expect(calls).toBe(1);
      expect(formats).toHaveLength(1);
      expect(formats[0]).toMatchObject({ type: "json_schema" });
      expect(err.kind).toBe("AUTH");
      expect(err.message).not.toContain("sk-test-secret-value-123456");
    }
  });
});

describe("PR 6 request timeout covers response body read", () => {
  it("fires TIMEOUT if reading the response body stalls", async () => {
    const provider = providerWith(async (_url, init) => {
      const signal = init?.signal;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: () => new Promise<string>((_resolve, reject) => {
          const abort = () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        }),
      } as Response;
    });
    const started = Date.now();
    const err = await provider.complete({
      system: "s",
      messages: [{ role: "user", content: "go" }],
      maxTokens: 16,
      timeoutMs: 40,
    }).catch((e: unknown) => e) as ProviderError;
    expect(err.kind).toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("PR 6 typed negative-knowledge reasons", () => {
  it("records provider failures as PROVIDER_ERROR, never ENV_UNAVAILABLE", async () => {
    const provider = providerWith(async () => jsonResponse(500, {
      error: { message: "boom" },
      usage: { prompt_tokens: 9, completion_tokens: 0 },
    }));
    const result = await runExploration({
      provider, session: new SessionStub(), context: CONTEXT,
      intent: "finish", gaps: ["g1"], finalizeTrace: () => TRACE,
    });
    expect(result.status).toBe("failed");
    expect(result.negativeKnowledge?.reason).toBe("PROVIDER_ERROR");
    expect(result.negativeKnowledge?.reason).not.toBe("ENV_UNAVAILABLE");
  });

  it("records exhausted invalid proposals as INVALID_PROPOSAL", async () => {
    const provider = providerWith(async () => jsonResponse(200, completion(
      JSON.stringify({ status: "nope" }),
    )));
    const result = await runExploration({
      provider, session: new SessionStub(), context: CONTEXT,
      intent: "finish", gaps: ["g1"], finalizeTrace: () => TRACE,
    });
    expect(result.status).toBe("failed");
    expect(result.negativeKnowledge?.reason).toBe("INVALID_PROPOSAL");
    expect(result.negativeKnowledge?.reason).not.toBe("ENV_UNAVAILABLE");
  });

  it("serializes new reasons and still loads older records", () => {
    const base = {
      id: "nk.checkout.g1",
      scenario: "checkout.refund",
      gap: "order.request_refund",
      first_seen_at: "2026-12-19T15:00:00+08:00",
      last_seen_at: "2026-12-19T15:00:00+08:00",
      occurrence_count: 1,
      status: "open" as const,
      trace: TRACE,
    };
    for (const reason of [
      "INVALID_PROPOSAL", "PROVIDER_ERROR",
      "PRECONDITION_FAILED", "BUSINESS_REJECTED",
    ] as const) {
      const record = { ...base, reason };
      expect(validate("negative-knowledge", record).valid).toBe(true);
      expect(isNegativeKnowledgeReason(reason)).toBe(true);
      expect(loadNegativeKnowledge(record).reason).toBe(reason);
    }
    const older: NegativeKnowledge = {
      ...base,
      reason: "ENV_UNAVAILABLE",
    };
    expect(validate("negative-knowledge", older).valid).toBe(true);
    expect(loadNegativeKnowledge(older).reason).toBe("ENV_UNAVAILABLE");
    expect(NEGATIVE_KNOWLEDGE_REASONS).toEqual(expect.arrayContaining([
      "AMBIGUOUS_LOCATOR", "NO_STABLE_ANCHOR", "BUDGET_EXHAUSTED",
      "SAFETY_BLOCKED", "NO_STRONG_ASSERTION", "ENV_UNAVAILABLE",
      "INVALID_PROPOSAL", "PROVIDER_ERROR", "PRECONDITION_FAILED",
      "BUSINESS_REJECTED",
    ]));
  });
});

describe("PR 6 CLI failure diagnostics", () => {
  it("prints code, step, executedActions, trace path, and one next command without leaking secrets", () => {
    const secret = "sk-live-should-never-leak-abcdef";
    const text = formatExploreFailureDiagnostics({
      code: "PROVIDER_ERROR",
      step: 2,
      stepKey: "order.request_refund",
      executedActions: true,
      tracePath: ".rift/explorations/exp-pr6/manifest.json",
      nextCommand: "rift explore s --execute --project ./demo",
      detail: `provider error AUTH Bearer ${secret} Authorization: Bearer ${secret}`,
    });
    expect(text).toContain("PROVIDER_ERROR");
    expect(text).toContain("step: 2");
    expect(text).toContain("order.request_refund");
    expect(text).toMatch(/executedActions:\s*true/);
    expect(text).toContain(".rift/explorations/exp-pr6/manifest.json");
    expect(text).toContain("rift explore s --execute --project ./demo");
    expect(text).not.toContain(secret);
    expect(text.toLowerCase()).not.toContain(`bearer ${secret}`);
    expect(redactExploreCliText(`key=${secret} Bearer ${secret}`))
      .not.toContain(secret);
  });
});
