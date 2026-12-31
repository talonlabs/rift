import { describe, expect, it } from "vitest";
import type {
  AssertionContract, BusinessPostcondition, LocatorCandidate,
} from "../../packages/contracts/src/index.js";
import {
  AgentBrowserExplorationSession,
  runExploration,
  type ActionResult,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type PlannedAction,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";

const REFUND_CONTEXT: ExploreContext = {
  explorationId: "exp-round4-refund",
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

const PLANNED: PlannedAction[] = [
  {
    stepKey: "order.request_refund",
    intent: "order.request_refund",
    actionKind: "click",
    target: {
      accessibleName: "申请退款",
      role: "button",
      scope: { app: "demo-shop", page: "order-detail", container: "order-actions" },
    },
  },
];

function scriptedProvider(
  proposals: unknown[],
  calls: { count: number },
  seen?: { payloads: string[] },
): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(request: ProviderRequest) {
      calls.count += 1;
      seen?.payloads.push(
        request.messages.map((m) => m.content).join("\n"),
      );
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

class LiveChromeRefundSession implements ExplorationSession {
  refundStatus = "未申请";
  extractCalls: Array<Record<string, LocatorCandidate>> = [];
  extractMode: "live" | "empty" | "mismatch" | "throw" = "live";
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
      // Live Chrome snapshots do not populate business field names.
      fields: {},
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
    this.extractCalls.push(extract);
    if (this.extractMode === "throw") {
      throw new Error("live extract failed");
    }
    if (this.extractMode === "empty") return {};
    if (this.extractMode === "mismatch") {
      return extract.refund_status ? { refund_status: "未申请" } : {};
    }
    if (extract.refund_status) return { refund_status: this.refundStatus };
    return {};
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

function liveExploreOptions(
  session: LiveChromeRefundSession,
  provider: LlmProvider,
  extras: Record<string, unknown> = {},
) {
  return {
    provider,
    session,
    context: REFUND_CONTEXT,
    intent: "Complete a refund so refund_status is 退款处理中.",
    gaps: ["order.request_refund"],
    availableAssertionContracts: ["refund.requested"],
    businessPostconditions: REFUND_POSTCONDITIONS,
    extractableAssertions: [],
    plannedActions: PLANNED,
    exposePlannedWritesToProposer: false,
    ...extras,
  };
}

describe("Round 4 live refund postcondition extraction", () => {
  it("auto-completes from live extractEvidence when observation.fields is empty", async () => {
    const calls = { count: 0 };
    const session = new LiveChromeRefundSession();
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("查看订单详情"),
        refundClick("确认退款"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["order.request_refund"]);
    expect(result.draftSteps.at(-1)?.completesGap).toBe(true);
    expect(calls.count).toBe(2);
    expect(session.refundStatus).toBe("退款处理中");
    expect(session.extractCalls.length).toBeGreaterThan(0);
    expect(session.extractCalls.some((extract) =>
      extract.refund_status?.strategy === "test_id"
      && extract.refund_status.value === "refund-status")).toBe(true);
  });

  it("auto-completes when extractableAssertions and postconditions both need live evidence", async () => {
    const calls = { count: 0 };
    const session = new LiveChromeRefundSession();
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("查看订单详情"),
        refundClick("确认退款"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
      {
        extractableAssertions: [{
          id: "refund.requested",
          gap: "order.request_refund",
          contract: REFUND_CONTRACT,
          extract: REFUND_EXTRACT,
        }],
      },
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["order.request_refund"]);
    expect(calls.count).toBe(2);
    expect(session.extractCalls.some((extract) =>
      extract.refund_status?.value === "refund-status")).toBe(true);
  });

  it("fails closed when live extractEvidence returns empty evidence", async () => {
    const calls = { count: 0 };
    const session = new LiveChromeRefundSession();
    session.extractMode = "empty";
    session.refundStatus = "退款处理中";
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "postcondition evidence is missing" },
      ], calls),
    ));
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
    expect(calls.count).toBe(2);
    expect(session.extractCalls.length).toBeGreaterThan(0);
  });

  it("fails closed when live extractEvidence returns a mismatched refund_status", async () => {
    const calls = { count: 0 };
    const session = new LiveChromeRefundSession();
    session.extractMode = "mismatch";
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("确认退款"),
        { status: "blocked", reason: "refund_status is still 未申请" },
      ], calls),
    ));
    expect(session.refundStatus).toBe("退款处理中");
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
    expect(calls.count).toBe(2);
    expect(session.extractCalls.length).toBeGreaterThan(0);
  });

  it("fails closed when live extractEvidence throws", async () => {
    const calls = { count: 0 };
    const session = new LiveChromeRefundSession();
    session.extractMode = "throw";
    session.refundStatus = "退款处理中";
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "extraction failed closed" },
      ], calls),
    ));
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
    expect(calls.count).toBe(2);
    expect(session.extractCalls.length).toBeGreaterThan(0);
  });

  it("falls back to observation.fields locator.value when live extraction omits the field", async () => {
    class FallbackSession extends LiveChromeRefundSession {
      override observation(): Observation {
        return {
          ...super.observation(),
          fields: { "refund-status": this.refundStatus },
        };
      }
      override async extractEvidence(
        extract: Record<string, LocatorCandidate>,
      ): Promise<Record<string, string>> {
        this.extractCalls.push(extract);
        return {};
      }
    }
    const calls = { count: 0 };
    const session = new FallbackSession();
    const result = await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("确认退款"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(calls.count).toBe(1);
  });

  it("never leaks hidden postcondition extract locators or plannedWrites to the proposer", async () => {
    const calls = { count: 0 };
    const seen = { payloads: [] as string[] };
    const session = new LiveChromeRefundSession();
    await runExploration(liveExploreOptions(
      session,
      scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "stop after inspecting the prompt" },
      ], calls, seen),
    ));
    const prompt = seen.payloads.join("\n");
    expect(prompt).toContain("businessPostconditions");
    expect(prompt).toContain("refund.accepted");
    expect(prompt).toContain("A completed refund reports refund_status");
    expect(prompt).not.toContain("plannedWrites");
    expect(prompt).not.toContain("refund-status");
    expect(prompt).not.toContain("\"extract\"");
    expect(prompt).not.toContain("order-actions");
  });

  it("reports goalSatisfied from live postconditions when extractableAssertions is empty", async () => {
    const pendingCalls = { count: 0 };
    const pendingSeen = { payloads: [] as string[] };
    const pendingSession = new LiveChromeRefundSession();
    await runExploration(liveExploreOptions(
      pendingSession,
      scriptedProvider([
        refundClick("查看订单详情"),
        { status: "blocked", reason: "refund still pending" },
      ], pendingCalls, pendingSeen),
    ));
    const pendingTurn = pendingSeen.payloads[1] ?? "";
    expect(pendingTurn).toContain("\"goalSatisfied\":false");
    const pendingPayload = JSON.parse(pendingTurn) as {
      goalSatisfied?: boolean;
    };
    expect(pendingPayload.goalSatisfied).toBe(false);

    const satisfiedCalls = { count: 0 };
    const satisfiedSeen = { payloads: [] as string[] };
    const satisfiedSession = new LiveChromeRefundSession();
    satisfiedSession.refundStatus = "退款处理中";
    await runExploration(liveExploreOptions(
      satisfiedSession,
      scriptedProvider([
        { status: "blocked", reason: "inspect goalSatisfied on the first turn" },
      ], satisfiedCalls, satisfiedSeen),
    ));
    const firstTurn = JSON.parse(satisfiedSeen.payloads[0] ?? "{}") as {
      goalSatisfied?: boolean;
    };
    expect(firstTurn.goalSatisfied).toBe(true);
  });
});

describe("session extractEvidence for checkout.refund locators", () => {
  const CONTEXT = REFUND_CONTEXT;

  function json(data: unknown) {
    return {
      code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "",
    };
  }

  it("extracts refund_status from the declared test_id locator", async () => {
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      runCommand: async (args) => {
        if (args.includes("get") && args.includes("url")) {
          return json({ url: "http://127.0.0.1:4173/detail" });
        }
        if (args.includes("snapshot")) {
          return json({
            refs: {},
            snapshot: [
              "- main",
              "  - StaticText \"退款状态：\"",
              "  - StaticText \"退款处理中\"",
            ].join("\n"),
          });
        }
        if (args.includes("get") && args.includes("count")) {
          const selector = args[args.indexOf("count") + 1] ?? "";
          return json({
            count: selector.includes("refund-status") ? 1 : 0,
          });
        }
        if (args.includes("is") && args.includes("visible")) {
          const selector = args[args.indexOf("visible") + 1] ?? "";
          return selector.includes("refund-status")
            ? json({ visible: true })
            : { code: 1, stdout: "", stderr: `Element not found: ${selector}` };
        }
        if (args.includes("get") && args.includes("text")) {
          const selector = args[args.indexOf("text") + 1] ?? "";
          if (selector.includes("refund-status")) {
            return json({ text: "退款处理中" });
          }
          return { code: 1, stdout: "", stderr: `Element not found: ${selector}` };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    await session.start(CONTEXT);
    const observation = await session.observe();
    expect(observation.fields).toEqual({});
    const evidence = await session.extractEvidence({
      refund_status: { strategy: "test_id", value: "refund-status" },
    });
    expect(evidence).toEqual({ refund_status: "退款处理中" });
    await session.close();
  });

  it("omits refund_status when the element is absent and returns unmatched live text", async () => {
    const missing = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      runCommand: async (args) => {
        if (args.includes("get") && args.includes("url")) {
          return json({ url: "http://127.0.0.1:4173/detail" });
        }
        if (args.includes("snapshot")) {
          return json({ refs: {}, snapshot: "- main" });
        }
        if (args.includes("get") && args.includes("count")) {
          return json({ count: 0 });
        }
        if (args.includes("is") && args.includes("visible")) {
          return { code: 1, stdout: "", stderr: "Element not found" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    await missing.start(CONTEXT);
    expect(await missing.extractEvidence({
      refund_status: { strategy: "test_id", value: "refund-status" },
    })).toEqual({});
    await missing.close();

    const mismatched = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      runCommand: async (args) => {
        if (args.includes("get") && args.includes("url")) {
          return json({ url: "http://127.0.0.1:4173/detail" });
        }
        if (args.includes("snapshot")) {
          return json({
            refs: {},
            snapshot: "- StaticText \"未申请\"",
          });
        }
        if (args.includes("get") && args.includes("count")) {
          return json({ count: 1 });
        }
        if (args.includes("is") && args.includes("visible")) {
          return json({ visible: true });
        }
        if (args.includes("get") && args.includes("text")) {
          return json({ text: "未申请" });
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    await mismatched.start(CONTEXT);
    expect(await mismatched.extractEvidence({
      refund_status: { strategy: "test_id", value: "refund-status" },
    })).toEqual({ refund_status: "未申请" });
    await mismatched.close();
  });
});
