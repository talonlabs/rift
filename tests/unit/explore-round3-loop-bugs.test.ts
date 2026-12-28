import { describe, expect, it } from "vitest";
import type { BusinessPostcondition } from "../../packages/contracts/src/index.js";
import {
  runExploration,
  type ActionResult,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";

const REFUND_CONTEXT: ExploreContext = {
  explorationId: "exp-round3-refund",
  scenarioId: "checkout.refund",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 100_000, steps: 20, wallClockMs: 900_000 },
  app: "demo-shop",
};

const REFUND_POSTCONDITIONS: BusinessPostcondition[] = [{
  id: "refund.accepted",
  condition: "A completed refund reports refund_status 退款处理中. "
    + "A rejected business operation reports 该订单不支持退款.",
  extract: {
    refund_status: { strategy: "test_id", value: "refund-status" },
  },
  success: [{ field: "refund_status", equals: "退款处理中" }],
  rejected: [{ field: "refund_status", equals: "该订单不支持退款" }],
}];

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
  refundStatus: string | undefined = "未申请";
  recordedActions: ExploreAction[] = [];
  async start(): Promise<void> { /* noop */ }
  observation(): Observation {
    return {
      url: "http://127.0.0.1:4173/detail",
      snapshot: [
        { id: "n1", role: "button", accessibleName: "查看订单详情" },
        { id: "n2", role: "button", accessibleName: "申请退款" },
        { id: "n3", role: "button", accessibleName: "确认退款" },
        ...(this.refundStatus
          ? [{ role: "text", accessibleName: this.refundStatus }]
          : []),
      ],
      fields: this.refundStatus ? { refund_status: this.refundStatus } : {},
      observedAt: "2026-12-28T00:00:00.000Z",
    };
  }
  async observe(): Promise<Observation> {
    return this.observation();
  }
  async performAction(action: ExploreAction): Promise<ActionResult> {
    this.recordedActions.push(action);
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
  async collectTrace() {
    return { explorationId: REFUND_CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function refundClick(
  name: string,
  extras: Record<string, unknown> = {},
) {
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

describe("Round 3 exploration-loop bugs", () => {
  it("auto-completes from business postconditions when extractableAssertions is empty", async () => {
    const pendingCalls = { count: 0 };
    const pending = await runExploration({
      provider: scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "refund_status is still 未申请" },
      ], pendingCalls),
      session: new RefundSession(),
      context: REFUND_CONTEXT,
      intent: "Complete a refund so refund_status is 退款处理中.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      businessPostconditions: REFUND_POSTCONDITIONS,
      extractableAssertions: [],
    });
    expect(pending.status).not.toBe("completed");
    expect(pending.completedGaps).toEqual([]);
    expect(pendingCalls.count).toBe(2);

    const missingSession = new RefundSession();
    missingSession.refundStatus = undefined;
    const missingCalls = { count: 0 };
    const missing = await runExploration({
      provider: scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "refund_status evidence is missing" },
      ], missingCalls),
      session: missingSession,
      context: REFUND_CONTEXT,
      intent: "Complete a refund so refund_status is 退款处理中.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      businessPostconditions: REFUND_POSTCONDITIONS,
      extractableAssertions: [],
    });
    expect(missing.status).not.toBe("completed");
    expect(missing.completedGaps).toEqual([]);
    expect(missingCalls.count).toBe(2);

    const calls = { count: 0 };
    const session = new RefundSession();
    const result = await runExploration({
      provider: scriptedProvider([
        refundClick("查看订单详情"),
        refundClick("确认退款"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
      session,
      context: REFUND_CONTEXT,
      intent: "Complete a refund so refund_status is 退款处理中.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      businessPostconditions: REFUND_POSTCONDITIONS,
      extractableAssertions: [],
    });
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["order.request_refund"]);
    expect(result.draftSteps.at(-1)?.completesGap).toBe(true);
    expect(calls.count).toBe(2);
    expect(session.refundStatus).toBe("退款处理中");
  });

  it("normalizes a string scope to { app } without spreading characters", async () => {
    const calls = { count: 0 };
    const session = new RefundSession();
    const proposal = refundClick("查看订单详情") as {
      action: { target: { scope: unknown } };
    };
    proposal.action.target.scope = "demo-shop";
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
    expect(result.draftSteps[0]?.scope).toEqual({ app: "demo-shop" });
    expect(Object.keys(result.draftSteps[0]?.scope ?? {})).toEqual(["app"]);
    const recorded = session.recordedActions[0]?.target.scope as
      | Record<string, unknown>
      | string
      | undefined;
    expect(recorded).toEqual({ app: "demo-shop" });
    expect(recorded && typeof recorded === "object"
      ? Object.keys(recorded).filter((key) => /^\d+$/.test(key))
      : ["not-an-object"]).toEqual([]);
  });
});
