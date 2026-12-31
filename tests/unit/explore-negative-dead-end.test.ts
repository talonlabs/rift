import { describe, expect, it } from "vitest";
import {
  runExploration,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-dead-end",
  scenarioId: "checkout.happy_path",
  environment: "local",
  baseUrl: "http://127.0.0.1:4176/",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 20_000, steps: 8, wallClockMs: 30_000 },
  app: "catalog-checkout",
};

const OBSERVATION: Observation = {
  url: "http://127.0.0.1:4176/inventory.html",
  snapshot: [
    {
      role: "listitem",
      children: [
        { id: "n1", role: "heading", accessibleName: "Sauce Labs Backpack" },
        {
          id: "n2",
          role: "button",
          accessibleName: "Add to cart",
          duplicateRoleNameCount: 2,
        },
      ],
    },
    {
      role: "listitem",
      children: [
        { id: "n3", role: "heading", accessibleName: "Sauce Labs Bike Light" },
        {
          id: "n4",
          role: "button",
          accessibleName: "Add to cart",
          duplicateRoleNameCount: 2,
        },
      ],
    },
  ],
  fields: {},
  observedAt: "2026-12-30T00:00:00.000Z",
  observationId: 1,
};

function ambiguousAction(): Record<string, unknown> {
  return {
    status: "action",
    gap: "cart.add_item",
    step: { stepKey: "cart.add.ambiguous", assertionContracts: ["cart.ready"] },
    action: {
      intent: "click Add to cart",
      action: { kind: "click" },
      target: {
        scope: { app: "catalog-checkout" },
        semantic: {
          role: "button",
          accessible_name: "Add to cart",
          purpose: "add an item",
        },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name: "Add to cart", exact: true,
        }],
      },
      expectedSideEffect: "L-WRITE",
    },
  };
}

function otherMissingAction(): Record<string, unknown> {
  return {
    status: "action",
    gap: "cart.add_item",
    step: { stepKey: "cart.add.missing", assertionContracts: ["cart.ready"] },
    action: {
      intent: "click Checkout",
      action: { kind: "click" },
      target: {
        scope: { app: "catalog-checkout" },
        semantic: {
          role: "button",
          accessible_name: "Checkout",
          purpose: "open checkout",
        },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name: "Checkout", exact: true,
        }],
      },
      expectedSideEffect: "L-WRITE",
    },
  };
}

describe("exploration negative-knowledge dead-end capture", () => {
  it("records a failed ambiguous path and does not re-execute the same dead-end step", async () => {
    const executed: string[] = [];
    const prompts: string[] = [];
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() { return OBSERVATION; },
      async performAction(action: ExploreAction) {
        executed.push(action.intent);
        if (action.target.semantic.accessible_name === "Add to cart") {
          return {
            status: "PAUSED_FOR_HUMAN" as const,
            code: "AMBIGUOUS",
            reason: "ambiguous target: 2 matches in scope; narrow scope or change anchor (never click the first)",
            matches: 2,
          };
        }
        return {
          status: "FAILED" as const,
          code: "TARGET_NOT_FOUND",
          reason: "target not found in current snapshot",
          matches: 0,
        };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };

    let turn = 0;
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        prompts.push(request.messages.map((m) => m.content).join("\n"));
        turn += 1;
        const structured = turn === 1
          ? ambiguousAction()
          : turn === 2
            ? otherMissingAction()
            : turn === 3
              ? ambiguousAction()
              : { status: "blocked", reason: "stop" };
        return {
          content: JSON.stringify(structured),
          structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    const result = await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Add a named product to the cart.",
      gaps: ["cart.add_item"],
      availableAssertionContracts: ["cart.ready"],
      exposePlannedWritesToProposer: false,
      finalizeTrace: () => ({
        storage: "local",
        manifest: "traces/exp-dead-end/manifest.json",
        manifest_sha256: "a".repeat(64),
      }),
    });

    expect(executed).toEqual(["click Add to cart", "click Checkout"]);
    expect(prompts.join("\n")).toMatch(/avoidRepeating|negativeKnowledge|dead.end/i);
    expect(result.status).not.toBe("completed");
    expect(result.negativeKnowledge?.reason).toBe("AMBIGUOUS_LOCATOR");
    expect(result.negativeKnowledge?.tried?.some((entry) =>
      /Add to cart/i.test(entry))).toBe(true);
  });

  it("feeds prior negative knowledge into the proposer so a known dead end is not retried", async () => {
    const executed: string[] = [];
    const prompts: string[] = [];
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() { return OBSERVATION; },
      async performAction(action: ExploreAction) {
        executed.push(action.intent);
        return { status: "EXECUTED" as const };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        const structured = executed.length === 0
          ? ambiguousAction()
          : { status: "blocked", reason: "stop" };
        return {
          content: JSON.stringify(structured),
          structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Add a named product to the cart.",
      gaps: ["cart.add_item"],
      availableAssertionContracts: ["cart.ready"],
      exposePlannedWritesToProposer: false,
      priorNegativeKnowledge: [{
        gap: "cart.add_item",
        reason: "AMBIGUOUS_LOCATOR",
        tried: ["click Add to cart"],
      }],
    });

    expect(prompts.join("\n")).toContain("click Add to cart");
    expect(prompts.join("\n")).toMatch(/priorNegativeKnowledge|avoidRepeating/i);
    expect(executed).toEqual([]);
  });

  it("skips a non-array tried field instead of throwing during exploration", async () => {
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() { return OBSERVATION; },
      async performAction() { return { status: "EXECUTED" as const }; },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete() {
        return {
          content: JSON.stringify({ status: "blocked", reason: "stop" }),
          structured: { status: "blocked", reason: "stop" },
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    await expect(runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Add a named product to the cart.",
      gaps: ["cart.add_item"],
      availableAssertionContracts: ["cart.ready"],
      exposePlannedWritesToProposer: false,
      priorNegativeKnowledge: [{
        gap: "cart.add_item",
        reason: "AMBIGUOUS_LOCATOR",
        tried: "not-an-array" as unknown as string[],
      }],
    })).resolves.toMatchObject({ status: "blocked" });
  });

  it("redacts secrets in prior negative knowledge and persisted dead-end labels", async () => {
    const secrets = [
      ["sk", "proj", "FAKE999999999999"].join("-"),
      ["ghp", "FAKEGITHUBTOKEN9999"].join("_"),
      ["password", "SuperSecret999!"].join("="),
      ["Bearer", "tok_live_secret_value"].join(" "),
      "https://user:p%40ss@127.0.0.1:4176/inventory.html?api_key=abcd1234",
    ];
    const prompts: string[] = [];
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() { return OBSERVATION; },
      async performAction() {
        return {
          status: "PAUSED_FOR_HUMAN" as const,
          code: "AMBIGUOUS",
          reason: "ambiguous target: 2 matches in scope",
          matches: 2,
        };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    let turn = 0;
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        turn += 1;
        const structured = turn === 1
          ? {
              ...ambiguousAction(),
              action: {
                ...(ambiguousAction().action as Record<string, unknown>),
                intent: `click Add to cart ${secrets.join(" ")}`,
              },
            }
          : { status: "blocked", reason: "stop" };
        return {
          content: JSON.stringify(structured),
          structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    const result = await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Add a named product to the cart.",
      gaps: ["cart.add_item"],
      availableAssertionContracts: ["cart.ready"],
      exposePlannedWritesToProposer: false,
      priorNegativeKnowledge: [{
        gap: "cart.add_item",
        reason: `AMBIGUOUS_LOCATOR ${secrets.join(" ")}`,
        tried: [`click Add to cart ${secrets.join(" ")}`],
      }],
      finalizeTrace: () => ({
        storage: "local",
        manifest: "traces/exp-dead-end-secrets/manifest.json",
        manifest_sha256: "b".repeat(64),
      }),
    });

    const prompt = prompts.join("\n");
    const persisted = JSON.stringify(result.negativeKnowledge ?? {});
    for (const secret of [
      secrets[0],
      secrets[1],
      "SuperSecret999!",
      "tok_live_secret_value",
      "user:p%40ss",
      "api_key=abcd1234",
    ]) {
      expect(prompt).not.toContain(secret);
      expect(persisted).not.toContain(secret);
    }
    expect(prompt).toMatch(/redacted/i);
    expect(result.negativeKnowledge?.tried?.join(" ") ?? "").toMatch(/redacted/i);
  });
});

