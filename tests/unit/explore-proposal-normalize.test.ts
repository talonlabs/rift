import { describe, expect, it } from "vitest";
import {
  runExploration,
  type ActionResult,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
  type SemanticNode,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-proposal-normalize",
  scenarioId: "product.view_flow",
  environment: "local",
  baseUrl: "https://www.saucedemo.com",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 20_000, steps: 8, wallClockMs: 60_000 },
  app: "saucedemo",
};

const DUPLICATE_BUTTONS: SemanticNode[] = [
  {
    id: "n10",
    role: "button",
    accessibleName: "View details for Sauce Labs Backpack",
  },
  {
    id: "n11",
    role: "button",
    accessibleName: "View details for Sauce Labs Backpack",
  },
  {
    id: "n184",
    role: "button",
    accessibleName: "View details for Sauce Labs Backpack",
  },
];

class ObservedNodeSession implements ExplorationSession {
  performCalls = 0;
  lastAction: ExploreAction | undefined;
  async start(): Promise<void> { /* noop */ }
  async observe(): Promise<Observation> {
    return {
      url: "https://www.saucedemo.com/inventory.html",
      snapshot: DUPLICATE_BUTTONS,
      fields: {},
      observedAt: "2026-12-29T00:00:00.000Z",
      observationId: 1,
    };
  }
  async performAction(action: ExploreAction): Promise<ActionResult> {
    this.performCalls += 1;
    this.lastAction = action;
    if (!action.observedNode) {
      return {
        status: "FAILED",
        code: "AMBIGUOUS",
        matches: 3,
        reason: "locator matched more than one node; nothing was clicked",
      };
    }
    const known = DUPLICATE_BUTTONS.some((node) => node.id === action.observedNode);
    if (!known) {
      return {
        status: "FAILED",
        code: "STALE_NODE",
        matches: 0,
        reason: `stale or unknown observation node id "${action.observedNode}"`,
      };
    }
    return {
      status: "EXECUTED",
      code: "EXECUTED",
      matches: 1,
      observation: await this.observe(),
    };
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function scriptedProvider(
  proposals: unknown[],
  seenUserContents: string[] = [],
): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(request: ProviderRequest) {
      const last = request.messages[request.messages.length - 1]?.content ?? "";
      seenUserContents.push(last);
      const structured = proposals.shift()
        ?? { status: "blocked", reason: "script exhausted" };
      return {
        content: JSON.stringify(structured),
        structured,
        usage: { inputTokens: 12, outputTokens: 8 },
        provider: "fake",
        model: "fake-1",
        finishReason: "stop",
      };
    },
  };
}

async function exploreWith(proposals: unknown[]) {
  const session = new ObservedNodeSession();
  const seenUserContents: string[] = [];
  const result = await runExploration({
    provider: scriptedProvider(proposals, seenUserContents),
    session,
    context: CONTEXT,
    intent: "Open Sauce Labs Backpack details.",
    gaps: ["product.view_flow"],
    availableAssertionContracts: ["product.viewed"],
    exposePlannedWritesToProposer: false,
  });
  return { session, result, seenUserContents };
}

describe("Round 11 proposal normalization", () => {
  it("defaults missing status to action and lifts action.action.node from the saucedemo-1 shape", async () => {
    const { session, result } = await exploreWith([
      {
        gap: "product.view_flow",
        action: {
          intent: "open backpack details",
          action: { kind: "click", node: "n10" },
          target: {
            scope: { app: "saucedemo" },
            semantic: {
              role: "button",
              accessible_name: "View details for Sauce Labs Backpack",
              purpose: "open backpack details",
            },
            locatorCandidates: [{
              strategy: "scope_semantic",
              role: "button",
              description: "Sauce Labs Backpack",
              name: "View details for Sauce Labs Backpack",
              exact: true,
            }],
          },
          expectedSideEffect: "L-READ",
        },
      },
      { status: "done", gap: "product.view_flow" },
    ]);
    expect(session.performCalls).toBe(1);
    expect(session.lastAction?.observedNode).toBe("n10");
    expect(result.draftSteps).toHaveLength(1);
    expect(result.status).not.toBe("failed");
  });

  it("lifts action.action.observedNode from the saucedemo-2 shape", async () => {
    const { session, result } = await exploreWith([
      {
        gap: "product.view_flow",
        action: {
          intent: "open backpack details",
          action: { kind: "click", observedNode: "n10" },
          target: {
            semantic: {
              role: "button",
              accessible_name: "View details for Sauce Labs Backpack",
              purpose: "open backpack details",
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
      },
      { status: "done", gap: "product.view_flow" },
    ]);
    expect(session.performCalls).toBe(1);
    expect(session.lastAction?.observedNode).toBe("n10");
    expect(result.draftSteps).toHaveLength(1);
  });

  it("lifts step.observedNode from the saucedemo-3 shape", async () => {
    const { session, result } = await exploreWith([
      {
        status: "action",
        gap: "product.view_flow",
        kind: "click",
        step: {
          stepKey: "product.view_flow.click.1",
          assertionContracts: ["product.viewed"],
          observedNode: "n184",
        },
        action: {
          intent: "open backpack details",
          action: { kind: "click" },
          target: {
            semantic: {
              role: "button",
              accessible_name: "View details for Sauce Labs Backpack",
              purpose: "open backpack details",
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
      },
      { status: "done", gap: "product.view_flow" },
    ]);
    expect(session.performCalls).toBe(1);
    expect(session.lastAction?.observedNode).toBe("n184");
    expect(result.draftSteps).toHaveLength(1);
  });

  it("defaults missing status when a compact node proposal omits it", async () => {
    const { session, result } = await exploreWith([
      { gap: "product.view_flow", node: "n10", kind: "click" },
      { status: "done", gap: "product.view_flow" },
    ]);
    expect(session.performCalls).toBe(1);
    expect(session.lastAction?.observedNode).toBe("n10");
    expect(result.draftSteps).toHaveLength(1);
  });

  it("fails closed when a nested node id is unknown or stale", async () => {
    const session = new ObservedNodeSession();
    const result = await runExploration({
      provider: scriptedProvider([
        {
          gap: "product.view_flow",
          action: {
            intent: "open backpack details",
            action: { kind: "click", node: "n999" },
            target: {
              semantic: {
                role: "button",
                accessible_name: "View details for Sauce Labs Backpack",
                purpose: "open backpack details",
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
        },
        {
          gap: "product.view_flow",
          action: {
            intent: "open backpack details",
            action: { kind: "click", observedNode: "n999" },
            target: {
              semantic: {
                role: "button",
                accessible_name: "View details for Sauce Labs Backpack",
                purpose: "open backpack details",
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
        },
        {
          status: "action",
          gap: "product.view_flow",
          kind: "click",
          step: { observedNode: "n999" },
          action: {
            intent: "open backpack details",
            action: { kind: "click" },
            target: {
              semantic: {
                role: "button",
                accessible_name: "View details for Sauce Labs Backpack",
                purpose: "open backpack details",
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
        },
      ]),
      session,
      context: CONTEXT,
      intent: "Open Sauce Labs Backpack details.",
      gaps: ["product.view_flow"],
      availableAssertionContracts: ["product.viewed"],
      exposePlannedWritesToProposer: false,
    });
    expect(session.performCalls).toBe(0);
    expect(result.status).toBe("failed");
    expect(result.reason).toMatch(/stale or unknown observation node/i);
  });

  it("steers invalid-proposal repair back to the compact node shape", async () => {
    const seenUserContents: string[] = [];
    const session = new ObservedNodeSession();
    await runExploration({
      provider: scriptedProvider([
        { status: "action", gap: "product.view_flow" },
        { status: "blocked", reason: "stop" },
      ], seenUserContents),
      session,
      context: CONTEXT,
      intent: "Open Sauce Labs Backpack details.",
      gaps: ["product.view_flow"],
      availableAssertionContracts: ["product.viewed"],
      exposePlannedWritesToProposer: false,
    });
    const repair = seenUserContents[1] ?? "";
    const parsed = JSON.parse(repair) as {
      proposalInvalid?: { requirement?: string };
    };
    const requirement = parsed.proposalInvalid?.requirement ?? "";
    expect(repair).toContain("proposalInvalid");
    expect(requirement).toMatch(/\{status:\s*'action',\s*gap,\s*node,\s*kind\}/);
    expect(requirement).not.toContain("locatorCandidates");
    expect(requirement).not.toContain("never omit status, action or a required fill input");
  });
});
