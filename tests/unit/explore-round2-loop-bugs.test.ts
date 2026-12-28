import { describe, expect, it } from "vitest";
import type { AssertionContract, LocatorCandidate } from "../../packages/contracts/src/index.js";
import {
  compactObservationSnapshot,
  generateExploreCandidates,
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

const REFUND_CONTEXT: ExploreContext = {
  explorationId: "exp-round2-refund",
  scenarioId: "checkout.refund",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 100_000, steps: 20, wallClockMs: 900_000 },
  app: "demo-shop",
};

const REFUND_CONTRACT: AssertionContract = {
  id: "refund.requested",
  kind: "business_state",
  expected: { entity: "refund", state: "退款处理中" },
  evidence: { required: ["refund_status"] },
  failure_policy: { on_missing_evidence: "fail" },
};

const REFUND_EXTRACT: Record<string, LocatorCandidate> = {
  refund_status: { strategy: "test_id", value: "refund-status" },
};

function flatten(nodes: SemanticNode[]): SemanticNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

function scriptedProvider(
  proposals: unknown[],
  calls: { count: number },
): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(_request: ProviderRequest) {
      calls.count += 1;
      const structured = proposals.shift()
        ?? { status: "blocked", reason: "provider should not have been called again" };
      return {
        content: JSON.stringify(structured),
        structured,
        usage: { inputTokens: 20, outputTokens: 10 },
        provider: "fake",
        model: "fake-1",
        finishReason: "stop" as const,
      };
    },
  };
}

class RefundSession implements ExplorationSession {
  refundStatus = "未申请";
  extractCalls = 0;
  async start(): Promise<void> { /* noop */ }
  observation(): Observation {
    return {
      url: "http://127.0.0.1:4173/detail",
      snapshot: [
        { id: "n1", role: "button", accessibleName: "查看订单详情" },
        { id: "n2", role: "button", accessibleName: "申请退款" },
        { id: "n3", role: "button", accessibleName: "确认退款" },
        { role: "text", accessibleName: this.refundStatus },
      ],
      fields: { refund_status: this.refundStatus },
      observedAt: "2026-12-28T00:00:00.000Z",
    };
  }
  async observe(): Promise<Observation> {
    return this.observation();
  }
  async performAction(action: ExploreAction): Promise<ActionResult> {
    const name = action.target.semantic.accessible_name;
    if (name === "确认退款") this.refundStatus = "退款处理中";
    return {
      status: "EXECUTED",
      code: "EXECUTED",
      matches: 1,
      observation: this.observation(),
      executedWrite: name === "申请退款" || name === "确认退款",
      trustedSideEffectLevel: name === "申请退款" || name === "确认退款"
        ? "L-WRITE" : "L-READ",
    };
  }
  async extractEvidence(
    extract: Record<string, LocatorCandidate>,
  ): Promise<Record<string, string>> {
    this.extractCalls += 1;
    if (extract.refund_status) return { refund_status: this.refundStatus };
    return {};
  }
  async collectTrace() {
    return { explorationId: REFUND_CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function refundClick(name: string, extras: Record<string, unknown> = {}) {
  return {
    status: "action",
    gap: "order.request_refund",
    gapCompleted: false,
    step: {
      stepKey: `order.${name}`,
      assertionContracts: ["refund.requested"],
    },
    action: {
      intent: `click ${name}`,
      action: { kind: "click" },
      target: {
        scope: { app: "demo-shop" },
        semantic: {
          role: "button",
          accessible_name: name,
          purpose: `click ${name}`,
        },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name, exact: true,
        }],
      },
      expectedSideEffect: name === "查看订单详情" ? "L-READ" : "L-WRITE",
    },
    ...extras,
  };
}

describe("Round 2 exploration-loop bugs", () => {
  it("completes immediately when an executed action satisfies required assertion_specs", async () => {
    const calls = { count: 0 };
    const session = new RefundSession();
    const confirm = refundClick("确认退款") as {
      action: { target: { scope?: { app: string } } };
    };
    delete confirm.action.target.scope;
    const result = await runExploration({
      provider: scriptedProvider([
        refundClick("查看订单详情"),
        refundClick("申请退款"),
        confirm,
        { status: "action", kind: "open", path: "/" },
        { status: "blocked", reason: "should never be asked" },
      ], calls),
      session,
      context: REFUND_CONTEXT,
      intent: "Complete a refund so refund_status is 退款处理中.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      extractableAssertions: [{
        id: "refund.requested",
        gap: "order.request_refund",
        contract: REFUND_CONTRACT,
        extract: REFUND_EXTRACT,
      }],
    });
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["order.request_refund"]);
    expect(result.draftSteps.at(-1)?.completesGap).toBe(true);
    expect(result.draftSteps.at(-1)?.scope.app).toBe("demo-shop");
    expect(calls.count).toBe(3);
    expect(session.extractCalls).toBeGreaterThan(0);
    expect(session.refundStatus).toBe("退款处理中");
  });

  it("does not complete when required assertion evidence is missing", async () => {
    class MissingEvidenceSession extends RefundSession {
      override async extractEvidence(): Promise<Record<string, string>> {
        this.extractCalls += 1;
        return {};
      }
      override observation(): Observation {
        return { ...super.observation(), fields: {} };
      }
    }
    const calls = { count: 0 };
    const result = await runExploration({
      provider: scriptedProvider([
        refundClick("确认退款"),
        { status: "blocked", reason: "evidence still missing" },
      ], calls),
      session: new MissingEvidenceSession(),
      context: REFUND_CONTEXT,
      intent: "Complete a refund so refund_status is 退款处理中.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      extractableAssertions: [{
        id: "refund.requested",
        gap: "order.request_refund",
        contract: REFUND_CONTRACT,
        extract: REFUND_EXTRACT,
      }],
    });
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
    expect(calls.count).toBe(2);
  });

  it("records a draft step when the model omits stepKey and scope.app", async () => {
    const calls = { count: 0 };
    const session = new RefundSession();
    const proposal = {
      status: "action",
      gap: "order.request_refund",
      gapCompleted: false,
      step: { assertionContracts: ["refund.requested"] },
      action: {
        intent: "open the eligible order",
        action: { kind: "click" },
        target: {
          semantic: {
            role: "button",
            accessible_name: "查看订单详情",
            purpose: "open order detail",
          },
          locatorCandidates: [{
            strategy: "role_name",
            role: "button",
            name: "查看订单详情",
            exact: true,
          }],
        },
        expectedSideEffect: "L-READ",
      },
    };
    const result = await runExploration({
      provider: scriptedProvider([
        proposal,
        { status: "done", gap: "order.request_refund" },
      ], calls),
      session,
      context: REFUND_CONTEXT,
      intent: "Open the eligible order.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
    });
    expect(result.draftSteps).toHaveLength(1);
    expect(result.draftSteps[0]?.stepKey).toMatch(
      /^order\.request_refund\.click\.\d+$/);
    expect(result.draftSteps[0]?.scope.app).toBe("demo-shop");
    expect(result.gapRecords.some((gap) =>
      gap.reason.includes("lacks stepKey/scope.app"))).toBe(false);

    const [generated] = generateExploreCandidates({
      scenarioId: REFUND_CONTEXT.scenarioId,
      explorationId: REFUND_CONTEXT.explorationId,
      exploredAt: "2026-12-28T00:00:00.000Z",
      provider: "fake",
      model: "fake-1",
      environment: "local",
      sideEffectLevel: "L-WRITE",
      draftSteps: result.draftSteps.map((step) => ({
        ...step,
        assertionContracts: step.assertionContracts.length > 0
          ? step.assertionContracts
          : ["refund.requested"],
        completesGap: true,
      })),
      gapRecords: result.gapRecords,
      exploredGaps: ["order.request_refund"],
      completedGaps: ["order.request_refund"],
      explorationStatus: "completed",
      reuseDecisions: [],
      reusedCapabilities: ["identity.login", "account.view_orders"],
      budget: REFUND_CONTEXT.budget,
      cost: result.cost,
      existingAssertionKinds: {},
      scenarioAssertions: [],
      assertionSpecs: {
        "refund.requested": {
          kind: "business_state",
          expected: { entity: "refund", state: "退款处理中" },
          evidenceRequired: ["refund_status"],
        },
      },
    });
    expect(generated?.unresolvedGaps).toEqual([]);
    expect(generated?.candidate.recipe.steps).toHaveLength(1);
    expect(generated?.candidate.recipe.steps[0]?.step_key)
      .toBe(result.draftSteps[0]?.stepKey);
    expect(generated?.candidate.recipe.steps[0]?.scope.app).toBe("demo-shop");
  });

  it("keeps main-content catalog links when a large sidebar precedes them", () => {
    const categories = [
      "Books", "Travel", "Mystery", "Historical Fiction", "Sequential Art",
      "Classics", "Philosophy", "Romance", "Womens Fiction", "Fiction",
      "Childrens", "Religion", "Nonfiction", "Music", "Default",
      "Science Fiction", "Sports and Games", "Add a comment", "Fantasy",
      "New Adult", "Young Adult", "Science", "Poetry", "Paranormal",
      "Art", "Psychology", "Autobiography", "Parenting", "Adult Fiction",
      "Humor", "Horror", "History", "Food and Drink", "Christian Fiction",
      "Business", "Biography", "Thriller", "Contemporary", "Spirituality",
      "Academic", "Self Help", "Historical", "Christian", "Suspense",
      "Short Stories", "Novels", "Health", "Politics", "Cultural",
      "Erotica", "Crime",
    ];
    const snapshot: SemanticNode[] = [
      {
        role: "navigation",
        accessibleName: "sidebar",
        children: categories.map((name, index) => ({
          id: `n${index + 1}`,
          role: "link",
          accessibleName: name,
        })),
      },
      {
        role: "main",
        children: [
          { role: "heading", accessibleName: "All products" },
          {
            role: "article",
            children: [
              {
                id: "n-book",
                role: "link",
                accessibleName: "A Light in the ...",
              },
              { role: "text", accessibleName: "£51.77" },
            ],
          },
          {
            role: "article",
            children: [
              {
                id: "n-book-2",
                role: "link",
                accessibleName: "Tipping the Velvet",
              },
            ],
          },
        ],
      },
    ];
    const compacted = compactObservationSnapshot(snapshot);
    const names = flatten(compacted.snapshot)
      .map((node) => node.accessibleName)
      .filter((name): name is string => Boolean(name));
    expect(compacted.truncation.truncated).toBe(true);
    expect(names).toContain("A Light in the ...");
    expect(names).toContain("Tipping the Velvet");
    expect(JSON.stringify(compacted.snapshot)).not.toMatch(
      /adapter_native|data-testid|h1|\.price_color/);
  });
});
