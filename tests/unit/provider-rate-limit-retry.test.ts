import { describe, expect, it } from "vitest";
import {
  ExplorationBudget,
  OpenAiCompatibleProvider,
  runExploration,
  type ExploreContext,
  type ExplorationSession,
} from "../../packages/explorer/src/index.js";

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function completion(content: string) {
  return {
    model: "test-model",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 4, completion_tokens: 2 },
  };
}

const CONTEXT: ExploreContext = {
  explorationId: "exp-rate-limit",
  scenarioId: "s",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173/",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 100_000, steps: 60, wallClockMs: 900_000 },
};

class SessionStub implements ExplorationSession {
  performCalls = 0;
  async start(): Promise<void> { /* noop */ }
  async observe() {
    return {
      url: "http://127.0.0.1:4173/",
      snapshot: [{ role: "button", accessibleName: "Open" }],
      fields: {},
      observedAt: "2026-12-29T00:00:00.000Z",
    };
  }
  async performAction() {
    this.performCalls += 1;
    return { status: "EXECUTED" as const };
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

describe("HTTP 429 Retry-After and bounded backoff", () => {
  it("honors Retry-After integer seconds on 429", async () => {
    const waits: number[] = [];
    let calls = 0;
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "k",
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(429, { error: { message: "slow down" } }, {
            "retry-after": "3",
          });
        }
        return jsonResponse(200, completion(JSON.stringify({ status: "done" })));
      },
    });
    const response = await provider.complete({
      system: "s", messages: [], maxTokens: 10, timeoutMs: 1_000,
    });
    expect(response.content).toContain("done");
    expect(calls).toBe(2);
    expect(waits).toEqual([3_000]);
  });

  it("honors Retry-After HTTP-date on 429", async () => {
    const waits: number[] = [];
    let calls = 0;
    const nowMs = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "k",
      now: () => nowMs,
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(429, { error: { message: "slow down" } }, {
            "retry-after": "Wed, 21 Oct 2015 07:28:04 GMT",
          });
        }
        return jsonResponse(200, completion(JSON.stringify({ status: "done" })));
      },
    });
    await provider.complete({
      system: "s", messages: [], maxTokens: 10, timeoutMs: 1_000,
    });
    expect(calls).toBe(2);
    expect(waits).toEqual([4_000]);
  });

  it("uses the default bounded 429 backoff schedule when Retry-After is absent", async () => {
    const waits: number[] = [];
    let calls = 0;
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "k",
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls += 1;
        if (calls < 5) {
          return jsonResponse(429, { error: { message: "slow down" } });
        }
        return jsonResponse(200, completion(JSON.stringify({ status: "done" })));
      },
    });
    await provider.complete({
      system: "s", messages: [], maxTokens: 10, timeoutMs: 1_000,
    });
    expect(calls).toBe(5);
    expect(waits).toEqual([2_000, 5_000, 10_000, 20_000]);
  });

  it("does not sleep past the remaining wall-clock budget", async () => {
    const waits: number[] = [];
    let calls = 0;
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "k",
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(429, { error: { message: "slow down" } }, {
          "retry-after": "5",
        });
      },
    });
    await expect(provider.complete({
      system: "s",
      messages: [],
      maxTokens: 10,
      timeoutMs: 1_000,
      remainingWallClockMs: 1_000,
    })).rejects.toMatchObject({ kind: "RATE_LIMIT" });
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
  });

  it("keeps non-429 retries on the fast bounded schedule", async () => {
    const waits: number[] = [];
    let calls = 0;
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "k",
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls += 1;
        if (calls < 3) {
          return jsonResponse(500, { error: { message: "boom" } });
        }
        return jsonResponse(200, completion(JSON.stringify({ status: "done" })));
      },
    });
    await provider.complete({
      system: "s", messages: [], maxTokens: 10, timeoutMs: 1_000,
    });
    expect(calls).toBe(3);
    expect(waits).toEqual([250, 500]);
  });

  it("records provider retry attempts in the exploration trace without secrets", async () => {
    const events: Array<{ type: string; detail: Record<string, unknown> }> = [];
    let calls = 0;
    const provider = new OpenAiCompatibleProvider({
      model: "m",
      apiKey: "sk-secret-should-never-appear",
      sleep: async () => undefined,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(429, { error: { message: "slow down" } }, {
            "retry-after": "2",
          });
        }
        return jsonResponse(200, completion(JSON.stringify({
          status: "blocked", reason: "stop",
        })));
      },
    });
    await runExploration({
      provider,
      session: new SessionStub(),
      context: CONTEXT,
      intent: "view",
      gaps: ["g1"],
      budget: new ExplorationBudget({ tokens: 100_000, wallClockMs: 900_000 }),
      recordTraceEvent: (type, detail) => { events.push({ type, detail }); },
    });
    const retries = events.filter((event) => event.type === "provider_retry");
    expect(retries).toHaveLength(1);
    expect(retries[0]?.detail).toMatchObject({
      attempt: 1,
      status: 429,
      code: "RATE_LIMIT",
      waitMs: 2_000,
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("sk-secret-should-never-appear");
    expect(serialized).not.toMatch(/authorization|bearer|api[_-]?key/i);
  });
});
