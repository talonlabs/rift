import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AgentBrowserExplorationSession,
  generateExploreCandidates,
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
  {
    stepKey: "order.confirm_refund",
    intent: "order.confirm_refund",
    actionKind: "click",
    target: {
      accessibleName: "确认退款",
      role: "button",
      scope: { app: "demo-shop", page: "order-detail", container: "refund-confirm" },
    },
  },
];

const CONTEXT: ExploreContext = {
  explorationId: "exp-recovery",
  scenarioId: "checkout.refund",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 100_000, steps: 60, wallClockMs: 900_000 },
};

const POLICY_RULES = {
  denyTerms: ["真实支付"],
  writeTerms: ["申请退款", "确认退款"],
  readTerms: ["查看订单详情"],
};

const INTENT = "Business goal: complete a refund for the eligible order so "
  + "the final refund_status is 退款处理中. Never click 真实支付.";

const POSTCONDITIONS = [{
  id: "refund.accepted",
  condition: "A completed refund reports refund_status 退款处理中. "
    + "A rejected business operation reports 该订单不支持退款.",
  extract: {
    refund_status: { strategy: "test_id" as const, value: "refund-status" },
  },
  success: [{ field: "refund_status", equals: "退款处理中" }],
  rejected: [{ field: "refund_status", equals: "该订单不支持退款" }],
}];

function fakeBrowserRunner(dir: string) {
  const fake = resolve("tests/fixtures/fake-agent-browser.mjs");
  return async (args: string[]) => {
    try {
      const stdout = execFileSync("node", [fake, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          FAKE_AGENT_BROWSER_STATE_DIR: dir,
          FAKE_AGENT_BROWSER_DECOY: "1",
        },
      });
      return { code: 0, stdout, stderr: "" };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      return {
        code: err.status ?? 1,
        stdout: err.stdout ?? "",
        stderr: err.stderr ?? "",
      };
    }
  };
}

function seedOrders(dir: string): void {
  writeFileSync(join(dir, "rift-explore-exp-recovery.json"), JSON.stringify({
    page: "orders", url: "http://127.0.0.1:4173/", values: {},
    cart: 0, orders: 1, sessionUser: "demo-user", refs: {}, closed: false,
    refundConfirmVisible: false,
  }));
}

function readLog(dir: string): string {
  try {
    return readFileSync(join(dir, "rift-explore-exp-recovery.log.jsonl"), "utf8");
  } catch {
    return "";
  }
}

function clickProposal(opts: {
  stepKey: string;
  name: string;
  purpose: string;
  gapCompleted?: boolean;
  expectedSideEffect?: "L-READ" | "L-WRITE";
}) {
  return {
    status: "action",
    gap: "order.request_refund",
    gapCompleted: opts.gapCompleted ?? false,
    step: {
      stepKey: opts.stepKey,
      assertionContracts: ["refund.requested"],
    },
    action: {
      intent: opts.purpose,
      action: { kind: "click" },
      target: {
        scope: { app: "demo-shop" },
        semantic: {
          role: "button", accessible_name: opts.name, purpose: opts.purpose,
        },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name: opts.name, exact: true,
        }],
      },
      expectedSideEffect: opts.expectedSideEffect ?? "L-WRITE",
    },
  };
}

function scriptedProvider(
  proposals: unknown[],
  prompts: string[] = [],
): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(request: ProviderRequest) {
      prompts.push(request.messages.map((m) => m.content).join("\n"));
      const structured = proposals.shift()
        ?? { status: "blocked", reason: "script exhausted" };
      return {
        content: JSON.stringify(structured),
        structured,
        usage: { inputTokens: 20, outputTokens: 10 },
        provider: "fake", model: "fake-1", finishReason: "stop",
      };
    },
  };
}

function decoySession(dir: string): AgentBrowserExplorationSession {
  return new AgentBrowserExplorationSession({
    plannedActions: PLANNED,
    plannedMatchMode: "resolved-target",
    policyRules: POLICY_RULES,
    resumeExistingSession: true,
    runCommand: fakeBrowserRunner(dir),
  });
}

class ScriptedSession implements ExplorationSession {
  performCalls = 0;
  results: ActionResult[];
  observation: Observation;
  constructor(results: ActionResult[], observation?: Observation) {
    this.results = results;
    this.observation = observation ?? {
      url: "http://127.0.0.1:4173/orders",
      snapshot: [
        { id: "n1", role: "button", accessibleName: "查看订单详情" },
        { id: "n2", role: "button", accessibleName: "查看订单详情" },
      ],
      fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
      observationId: 1,
    };
  }
  async start(): Promise<void> { /* noop */ }
  async observe(): Promise<Observation> { return this.observation; }
  async performAction(_action: ExploreAction): Promise<ActionResult> {
    this.performCalls += 1;
    return this.results.shift() ?? { status: "FAILED", code: "TARGET_NOT_FOUND" };
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

describe("v0.2 PR 5 bounded recovery", () => {
  it("Series 5 promo proposal then the correct path yields a confirmable candidate", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-recovery-series5-"));
    seedOrders(dir);
    const prompts: string[] = [];
    const proposals = [
      clickProposal({
        stepKey: "order.promo_refund",
        name: "申请退款",
        purpose: "open the refund request flow",
      }),
      clickProposal({
        stepKey: "order.open_detail",
        name: "查看订单详情",
        purpose: "open the eligible order",
        expectedSideEffect: "L-READ",
      }),
      clickProposal({
        stepKey: "order.request_refund",
        name: "申请退款",
        purpose: "request refund",
      }),
      clickProposal({
        stepKey: "order.confirm_refund",
        name: "确认退款",
        purpose: "confirm refund",
        gapCompleted: true,
      }),
    ];
    const result = await runExploration({
      provider: scriptedProvider(proposals, prompts),
      session: decoySession(dir),
      context: CONTEXT,
      intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      plannedActions: PLANNED,
      exposePlannedWritesToProposer: false,
      businessPostconditions: POSTCONDITIONS,
    });
    expect(result.status, result.reason).toBe("completed");
    expect(result.recovery).toBe("recovered");
    expect(result.draftSteps.map((s) => s.stepKey)).toEqual([
      "order.open_detail", "order.request_refund", "order.confirm_refund",
    ]);
    const log = readLog(dir);
    expect(log).not.toContain("promo-refund-btn");
    expect(log).toContain("refund-btn");
    expect(log).toContain("refund-confirm-btn");
    const prompt = prompts.join("\n");
    expect(prompt).toContain("not executed");
    expect(prompt).not.toContain("plannedWrites");
    expect(prompt).not.toContain("order-actions");
    expect(prompt).not.toContain("refund-confirm");
    expect(prompt).not.toMatch(/@e\d+/);

    const [generated] = generateExploreCandidates({
      scenarioId: "checkout.refund",
      explorationId: "exp-recovery",
      exploredAt: "2026-12-28T00:00:00.000Z",
      provider: "fake", model: "fake-1",
      environment: "local", sideEffectLevel: "L-WRITE",
      draftSteps: result.draftSteps,
      gapRecords: result.gapRecords,
      exploredGaps: ["order.request_refund"],
      completedGaps: result.completedGaps,
      explorationStatus: result.status,
      reuseDecisions: [],
      reusedCapabilities: [],
      budget: CONTEXT.budget,
      cost: result.cost,
      existingAssertionKinds: {},
      scenarioAssertions: ["refund.requested"],
      assertionSpecs: {
        "refund.requested": {
          kind: "business_state",
          expected: { entity: "refund", state: "退款处理中" },
          evidenceRequired: ["refund_status"],
        },
      },
    });
    expect(generated?.unresolvedGaps).toEqual([]);
  }, 15_000);

  it("reports a clean success separately from a recovered success", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-recovery-clean-"));
    seedOrders(dir);
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.open_detail",
          name: "查看订单详情",
          purpose: "open the eligible order",
          expectedSideEffect: "L-READ",
        }),
        clickProposal({
          stepKey: "order.request_refund",
          name: "申请退款",
          purpose: "request refund",
        }),
        clickProposal({
          stepKey: "order.confirm_refund",
          name: "确认退款",
          purpose: "confirm refund",
          gapCompleted: true,
        }),
      ]),
      session: decoySession(dir),
      context: CONTEXT,
      intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      plannedActions: PLANNED,
      exposePlannedWritesToProposer: false,
      businessPostconditions: POSTCONDITIONS,
    });
    expect(result.status, result.reason).toBe("completed");
    expect(result.recovery).toBe("clean");
  }, 15_000);

  it("three ambiguous proposals terminate within the replan limit", async () => {
    const session = new ScriptedSession([
      {
        status: "PAUSED_FOR_HUMAN",
        code: "AMBIGUOUS",
        matches: 2,
        matchingNodes: [
          { id: "n1", role: "button", accessibleName: "查看订单详情", context: "ORD-A" },
          { id: "n2", role: "button", accessibleName: "查看订单详情", context: "ORD-B" },
        ],
      },
      {
        status: "PAUSED_FOR_HUMAN",
        code: "AMBIGUOUS",
        matches: 2,
        matchingNodes: [
          { id: "n1", role: "button", accessibleName: "查看订单详情", context: "ORD-A" },
          { id: "n2", role: "button", accessibleName: "查看订单详情", context: "ORD-B" },
        ],
      },
      {
        status: "PAUSED_FOR_HUMAN",
        code: "AMBIGUOUS",
        matches: 2,
        matchingNodes: [
          { id: "n1", role: "button", accessibleName: "查看订单详情", context: "ORD-A" },
          { id: "n2", role: "button", accessibleName: "查看订单详情", context: "ORD-B" },
        ],
      },
    ]);
    const prompts: string[] = [];
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.open_a",
          name: "打开订单A",
          purpose: "open order A",
          expectedSideEffect: "L-READ",
        }),
        clickProposal({
          stepKey: "order.open_b",
          name: "打开订单B",
          purpose: "open order B",
          expectedSideEffect: "L-READ",
        }),
        clickProposal({
          stepKey: "order.open_c",
          name: "打开订单C",
          purpose: "open order C",
          expectedSideEffect: "L-READ",
        }),
      ], prompts),
      session,
      context: CONTEXT,
      intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      plannedActions: PLANNED,
      exposePlannedWritesToProposer: false,
    });
    expect(result.status).toBe("blocked");
    expect(session.performCalls).toBe(3);
    expect(result.reason).toMatch(/replan/i);
    const prompt = prompts.join("\n");
    expect(prompt).toContain("n1");
    expect(prompt).toContain("n2");
    expect(prompt).toContain("ORD-A");
    expect(prompt).not.toContain("order-actions");
  });

  it("terminates when the same rejected action is repeated on the same page state", async () => {
    const session = new ScriptedSession([
      { status: "FAILED", code: "TARGET_NOT_FOUND", matches: 0 },
      { status: "FAILED", code: "TARGET_NOT_FOUND", matches: 0 },
    ]);
    const proposal = clickProposal({
      stepKey: "order.missing",
      name: "不存在的按钮",
      purpose: "click missing",
      expectedSideEffect: "L-READ",
    });
    const result = await runExploration({
      provider: scriptedProvider([proposal, proposal]),
      session,
      context: CONTEXT,
      intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
    });
    expect(result.status).toBe("blocked");
    expect(session.performCalls).toBe(1);
    expect(result.reason).toMatch(/repeated/i);
  });

  it("L-DENY terminates on the first occurrence", async () => {
    const session = new ScriptedSession([
      {
        status: "DENIED",
        code: "L_DENY",
        reason: "L-DENY hard deny; --allow-writes cannot override",
      },
      { status: "EXECUTED", matches: 1 },
    ]);
    let calls = 0;
    const provider: LlmProvider = {
      providerId: "fake", modelId: "fake-1",
      async complete() {
        calls += 1;
        const structured = clickProposal({
          stepKey: "order.pay",
          name: "真实支付",
          purpose: "pay",
        });
        return {
          content: JSON.stringify(structured), structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake", model: "fake-1", finishReason: "stop",
        };
      },
    };
    const result = await runExploration({
      provider, session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
    });
    expect(result.status).toBe("blocked");
    expect(session.performCalls).toBe(1);
    expect(calls).toBe(1);
    expect(result.cost.actionsDenied).toBe(1);
  });

  it("cross-origin pause terminates on the first occurrence", async () => {
    const session = new ScriptedSession([
      {
        status: "PAUSED_FOR_HUMAN",
        code: "ORIGIN_VIOLATION",
        reason: "post-action origin is outside the allowlist",
      },
      { status: "EXECUTED", matches: 1 },
    ]);
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.open_detail",
          name: "查看订单详情",
          purpose: "open order",
          expectedSideEffect: "L-READ",
        }),
      ]),
      session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
    });
    expect(result.status).toBe("blocked");
    expect(session.performCalls).toBe(1);
  });

  it("restarts once after a wrong read-only navigation and discards abandoned steps", async () => {
    let page = "orders";
    const abandoned: string[] = [];
    const session: ExplorationSession = {
      async start() { page = "orders"; },
      async observe() {
        return {
          url: `http://127.0.0.1:4173/${page}`,
          snapshot: page === "orders"
            ? [{ id: "n1", role: "button", accessibleName: "查看订单详情" }]
            : [{ id: "n2", role: "button", accessibleName: "申请退款" }],
          fields: page === "detail" ? { order_status: "已完成" } : {} as Record<string, string>,
          observedAt: "2026-12-28T00:00:00.000Z",
        };
      },
      async performAction(action) {
        if (action.target.semantic.accessible_name === "查看订单详情") {
          page = "detail";
          abandoned.push("opened");
          return { status: "EXECUTED", code: "EXECUTED", matches: 1 };
        }
        return {
          status: "DENIED",
          code: "PRECONDITION_FAILED",
          reason: "PRECONDITION_FAILED: order_status is 已完成",
        };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    let restarts = 0;
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.open_wrong",
          name: "查看订单详情",
          purpose: "open an order",
          expectedSideEffect: "L-READ",
        }),
        clickProposal({
          stepKey: "order.request_refund",
          name: "申请退款",
          purpose: "request refund",
        }),
        clickProposal({
          stepKey: "order.open_detail",
          name: "查看订单详情",
          purpose: "open the eligible order",
          expectedSideEffect: "L-READ",
        }),
        { status: "done", gap: "order.request_refund" },
      ]),
      session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      restartFromGapStart: async () => {
        restarts += 1;
        page = "orders";
      },
    });
    expect(restarts).toBe(1);
    expect(result.abandonedSteps?.map((s) => s.stepKey)).toEqual(["order.open_wrong"]);
    expect(result.draftSteps.map((s) => s.stepKey)).toEqual(["order.open_detail"]);
    expect(result.recovery).toBe("recovered");
  });

  it("refuses a restart after a write has executed", async () => {
    let restarts = 0;
    const session = new ScriptedSession([
      { status: "EXECUTED", code: "EXECUTED", matches: 1 },
      {
        status: "DENIED",
        code: "PRECONDITION_FAILED",
        reason: "PRECONDITION_FAILED",
      },
    ]);
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.request_refund",
          name: "申请退款",
          purpose: "request refund",
        }),
        clickProposal({
          stepKey: "order.confirm_refund",
          name: "确认退款",
          purpose: "confirm refund",
        }),
      ]),
      session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      restartFromGapStart: async () => { restarts += 1; },
    });
    expect(restarts).toBe(0);
    expect(result.status).toBe("blocked");
    expect(result.reason).toMatch(/restart.*write|write.*restart/i);
  });

  it("refuses restart after a trusted write even when the model omits the name and claims L-READ", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-recovery-trusted-write-"));
    const statePath = join(dir, "rift-explore-exp-recovery.json");
    writeFileSync(statePath, JSON.stringify({
      page: "order-detail", url: "http://127.0.0.1:4173/", values: {},
      cart: 0, orders: 1, sessionUser: "demo-user", refs: {}, closed: false,
      refundConfirmVisible: false, orderStatus: "待支付",
      currentOrder: "ORD-HISTORY-001", refundStatus: "未申请",
    }));
    const inner = fakeBrowserRunner(dir);
    const session = new AgentBrowserExplorationSession({
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: [{
        id: "refund.eligible",
        condition: "Refund writes require order status 待支付 and refund status 未申请.",
        applies_to: [
          { action_kind: "click", accessible_name: "申请退款", role: "button" },
          { action_kind: "click", accessible_name: "确认退款", role: "button" },
        ],
        conditions: [
          { field: "order_status", equals: "待支付" },
          { field: "refund_status", equals: "未申请" },
        ],
        extract: {
          order_status: { strategy: "test_id", value: "detail-order-status" },
          refund_status: { strategy: "test_id", value: "refund-status" },
        },
      }],
      resumeExistingSession: true,
      runCommand: async (args) => {
        const result = await inner(args);
        if (args.includes("click")) {
          const state = JSON.parse(readFileSync(statePath, "utf8")) as {
            orderStatus?: string;
          };
          // After the first successful write, make the entity ineligible
          // so the next write fails the trusted precondition.
          if (state.orderStatus === "待支付") {
            writeFileSync(statePath, JSON.stringify({
              ...JSON.parse(readFileSync(statePath, "utf8")) as object,
              orderStatus: "已完成",
            }));
          }
        }
        return result;
      },
    });
    const unnamedWrite = (stepKey: string, testId: string) => ({
      status: "action",
      gap: "order.request_refund",
      gapCompleted: false,
      step: { stepKey, assertionContracts: ["refund.requested"] },
      action: {
        intent: "continue the refund",
        action: { kind: "click" },
        target: {
          scope: { app: "demo-shop" },
          semantic: { role: "button", purpose: "continue the refund" },
          locatorCandidates: [{ strategy: "test_id", value: testId }],
        },
        expectedSideEffect: "L-READ",
      },
    });
    let restarts = 0;
    const result = await runExploration({
      provider: scriptedProvider([
        unnamedWrite("order.request_refund", "refund-btn"),
        unnamedWrite("order.confirm_refund", "refund-confirm-btn"),
      ]),
      session,
      context: CONTEXT,
      intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      plannedActions: PLANNED,
      exposePlannedWritesToProposer: false,
      businessRules: [{
        id: "refund.eligible",
        condition: "Refund writes require order status 待支付 and refund status 未申请.",
        applies_to: [
          { action_kind: "click", accessible_name: "申请退款", role: "button" },
          { action_kind: "click", accessible_name: "确认退款", role: "button" },
        ],
        conditions: [
          { field: "order_status", equals: "待支付" },
          { field: "refund_status", equals: "未申请" },
        ],
        extract: {
          order_status: { strategy: "test_id", value: "detail-order-status" },
          refund_status: { strategy: "test_id", value: "refund-status" },
        },
      }],
      restartFromGapStart: async () => { restarts += 1; },
    });
    expect(readLog(dir)).toContain("refund-btn");
    expect(restarts).toBe(0);
    expect(result.status).toBe("blocked");
    expect(result.reason).toMatch(/restart.*write|write.*restart/i);
    expect(result.abandonedSteps ?? []).toEqual([]);
  });

  it("stops as BUSINESS_REJECTED when the app reports a rejected operation", async () => {
    const session = new ScriptedSession([
      {
        status: "EXECUTED",
        code: "BUSINESS_REJECTED",
        matches: 1,
        observation: {
          url: "http://127.0.0.1:4173/detail",
          snapshot: [],
          fields: { refund_status: "该订单不支持退款" },
          observedAt: "2026-12-28T00:00:00.000Z",
        },
      },
    ]);
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal({
          stepKey: "order.request_refund",
          name: "申请退款",
          purpose: "request refund",
          gapCompleted: true,
        }),
      ]),
      session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
      businessPostconditions: POSTCONDITIONS,
    });
    expect(result.status).toBe("blocked");
    expect(result.reason).toContain("BUSINESS_REJECTED");
    expect(result.completedGaps).toEqual([]);
  });

  it("does not mark a gap complete solely because the model says done", async () => {
    const session = new ScriptedSession([]);
    session.observation = {
      url: "http://127.0.0.1:4173/detail",
      snapshot: [],
      fields: { refund_status: "未申请" },
      observedAt: "2026-12-28T00:00:00.000Z",
    };
    const result = await runExploration({
      provider: scriptedProvider([
        { status: "done", gap: "order.request_refund" },
      ]),
      session, context: CONTEXT, intent: INTENT,
      gaps: ["order.request_refund"],
      businessPostconditions: POSTCONDITIONS,
    });
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
  });
});

describe("session action-result codes", () => {
  it("returns AMBIGUOUS with matching observation node ids and never clicks", async () => {
    const url = "http://127.0.0.1:4173/";
    const tree = `
- list
  - listitem
    - StaticText "ORD-A"
    - button "查看订单详情" [ref=e1]
  - listitem
    - StaticText "ORD-B"
    - button "查看订单详情" [ref=e2]
`;
    const commands: string[][] = [];
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      policyRules: POLICY_RULES,
      runCommand: async (args) => {
        const cmd = args.slice(2);
        commands.push(cmd);
        const json = (data: unknown) => ({
          code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "",
        });
        if (cmd[0] === "get" && cmd[1] === "url") return json({ url });
        if (cmd[0] === "snapshot") {
          return json({
            refs: {
              e1: { role: "button", name: "查看订单详情" },
              e2: { role: "button", name: "查看订单详情" },
            },
            snapshot: tree,
          });
        }
        return { code: 0, stdout: "ok", stderr: "" };
      },
    });
    await session.start(CONTEXT);
    await session.observe();
    const result = await session.performAction({
      intent: "open order",
      action: { kind: "click" },
      target: {
        scope: { app: "demo-shop" },
        semantic: {
          role: "button", accessible_name: "查看订单详情", purpose: "open",
        },
        locatorCandidates: [{
          strategy: "role_name", role: "button",
          name: "查看订单详情", exact: true,
        }],
      },
      expectedSideEffect: "L-READ",
    });
    await session.close();
    expect(result.status).not.toBe("EXECUTED");
    expect(result.code).toBe("AMBIGUOUS");
    expect(result.matchingNodes?.map((n) => n.id).sort()).toEqual(["n1", "n2"]);
    expect(result.matchingNodes?.some((n) => n.context?.includes("ORD-A"))).toBe(true);
    expect(commands.some((c) => c[0] === "click")).toBe(false);
  });
});
