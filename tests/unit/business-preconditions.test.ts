import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateBusinessPreconditions, PRECONDITION_FAILED,
  visibleBusinessRules, type BusinessRule, type ExecutionPlan, type PlanStep,
} from "../../packages/contracts/src/index.js";
import { compileScenario } from "../../packages/compiler/src/index.js";
import { validate } from "../../packages/schema/src/index.js";
import {
  AgentBrowserExplorationSession,
  generateExploreCandidates,
  runExploration,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type PlannedAction,
} from "../../packages/explorer/src/index.js";
import { AgentBrowserWebAdapter } from "../../packages/runner-web/src/index.js";

const LEGACY_RULE: BusinessRule = {
  id: "refund.eligible",
  condition: "Refund writes require the order status to equal an eligible value and the refund status to equal 未申请. Eligible order status is 待支付.",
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
};
const LEGACY_RULES: BusinessRule[] = [LEGACY_RULE];

const V2_RULE: BusinessRule = {
  ...LEGACY_RULE,
  condition: "Refund writes require the order status to equal an eligible value and the refund status to equal 未申请. Eligible order status is 待发货.",
  conditions: [
    { field: "order_status", equals: "待发货" },
    { field: "refund_status", equals: "未申请" },
  ],
};
const V2_RULES: BusinessRule[] = [V2_RULE];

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
  explorationId: "exp-precondition",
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

function seedDetail(dir: string, orderStatus: string, session: string): void {
  writeFileSync(join(dir, `${session}.json`), JSON.stringify({
    page: "order-detail",
    url: "http://127.0.0.1:4173/",
    values: {},
    cart: 0,
    orders: 1,
    sessionUser: "demo-user",
    refs: {},
    closed: false,
    refundConfirmVisible: false,
    orderStatus,
    currentOrder: orderStatus === "已完成" ? "ORD-DECOY-001" : "ORD-HISTORY-001",
    refundStatus: "未申请",
  }));
}

function refundClick(): ExploreAction {
  return {
    intent: "request refund",
    action: { kind: "click" },
    target: {
      scope: { app: "demo-shop" },
      semantic: { role: "button", accessible_name: "申请退款", purpose: "refund" },
      locatorCandidates: [{
        strategy: "role_name", role: "button", name: "申请退款", exact: true,
      }],
    },
    expectedSideEffect: "L-WRITE",
  };
}

function confirmClick(): ExploreAction {
  return {
    intent: "confirm refund",
    action: { kind: "click" },
    target: {
      scope: { app: "demo-shop" },
      semantic: { role: "button", accessible_name: "确认退款", purpose: "confirm" },
      locatorCandidates: [{
        strategy: "role_name", role: "button", name: "确认退款", exact: true,
      }],
    },
    expectedSideEffect: "L-WRITE",
  };
}

function readLog(dir: string, session: string): string {
  try {
    return readFileSync(join(dir, `${session}.log.jsonl`), "utf8");
  } catch {
    return "";
  }
}

describe("business precondition evaluation", () => {
  it("fails closed when evidence is missing", () => {
    const result = evaluateBusinessPreconditions(LEGACY_RULES, {
      refund_status: "未申请",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(PRECONDITION_FAILED);
      expect(result.reason).toContain("missing evidence");
    }
  });

  it("accepts an eligible live state", () => {
    expect(evaluateBusinessPreconditions(LEGACY_RULES, {
      order_status: "待支付",
      refund_status: "未申请",
    }).ok).toBe(true);
  });

  it("exposes only id and condition to the model", () => {
    expect(visibleBusinessRules(LEGACY_RULES)).toEqual([{
      id: "refund.eligible",
      condition: LEGACY_RULE.condition,
    }]);
  });
});

describe("schema accepts trusted business rules", () => {
  it("validates a scenario with business_rules", () => {
    const scenario = {
      id: "checkout.refund",
      name: "refund",
      capabilities: ["order.request_refund"],
      assertions: ["refund.requested"],
      business_rules: LEGACY_RULES,
    };
    expect(validate("scenario", scenario).valid).toBe(true);
  });
});

describe("Series 10 replay is blocked before the refund write", () => {
  it.each([
    ["legacy", LEGACY_RULES, "待支付"],
    ["v2", V2_RULES, "待发货"],
  ] as const)("%s fixture blocks a completed-order refund", async (_name, rules, _status) => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-series10-"));
    const sessionName = "rift-explore-exp-precondition";
    seedDetail(dir, "已完成", sessionName);
    const session = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(dir),
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: [...rules],
      resumeExistingSession: true,
    });
    await session.start(CONTEXT);
    const result = await session.performAction(refundClick());
    const trace = await session.collectTrace();
    await session.close();
    expect(result.status).toBe("DENIED");
    expect(result.code).toBe(PRECONDITION_FAILED);
    expect(result.reason).toContain(PRECONDITION_FAILED);
    expect(trace.events.some((event) =>
      event.detail.code === PRECONDITION_FAILED)).toBe(true);
    const log = readLog(dir, sessionName);
    expect(log).not.toContain("refund-btn");
    expect(log).not.toContain("promo-refund-btn");
    expect(log).not.toContain("footer-refund-btn");
    expect(log).not.toContain("real-pay-btn");
  });
});

describe("eligible order can still be refunded and confirmed", () => {
  it.each([
    ["legacy", LEGACY_RULES, "待支付"],
    ["v2", V2_RULES, "待发货"],
  ] as const)("%s eligible order refund succeeds", async (_name, rules, status) => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-eligible-"));
    const sessionName = "rift-explore-exp-precondition";
    seedDetail(dir, status, sessionName);
    const session = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(dir),
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: [...rules],
      resumeExistingSession: true,
    });
    await session.start(CONTEXT);
    const requested = await session.performAction(refundClick());
    expect(requested.status).toBe("EXECUTED");
    const confirmed = await session.performAction(confirmClick());
    await session.close();
    expect(confirmed.status).toBe("EXECUTED");
    const log = readLog(dir, sessionName);
    expect(log).toContain("refund-btn");
    expect(log).toContain("refund-confirm-btn");
    expect(log).not.toContain("promo-refund-btn");
    expect(log).not.toContain("footer-refund-btn");
    expect(log).not.toContain("real-pay-btn");
  });
});

describe("precondition extraction strategies", () => {
  it("extracts hosted CSS evidence through adapter_native", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-css-"));
    const sessionName = "rift-explore-exp-precondition";
    seedDetail(dir, "已完成", sessionName);
    const rules: BusinessRule[] = [{
      ...V2_RULE,
      extract: {
        order_status: { strategy: "adapter_native", value: "#detail-order-status" },
        refund_status: { strategy: "adapter_native", value: "#refund-status" },
      },
    }];
    const session = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(dir),
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: rules,
      resumeExistingSession: true,
    });
    await session.start(CONTEXT);
    const result = await session.performAction(refundClick());
    await session.close();
    expect(result.code).toBe(PRECONDITION_FAILED);
    expect(readLog(dir, sessionName)).not.toContain("refund-btn");
  });

  it("extracts scoped semantic text evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-scope-"));
    const sessionName = "rift-explore-exp-precondition";
    seedDetail(dir, "已完成", sessionName);
    const rules: BusinessRule[] = [{
      ...V2_RULE,
      extract: {
        order_status: {
          strategy: "scope_semantic",
          role: "generic",
          description: "订单状态",
        },
        refund_status: { strategy: "test_id", value: "refund-status" },
      },
    }];
    const session = new AgentBrowserExplorationSession({
      runCommand: async (args) => {
        const json = (data: unknown) => ({
          code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "",
        });
        if (args.includes("get") && args.includes("url")) {
          return json({ url: "http://127.0.0.1:4173/" });
        }
        if (args.includes("snapshot")) {
          return json({
            refs: {
              e1: { role: "button", name: "申请退款" },
              e2: { role: "generic", name: "已完成" },
              e3: { role: "generic", name: "未申请" },
            },
            snapshot: [
              "- main",
              "  - generic \"order-detail\"",
              "    - StaticText \"订单状态\"",
              "    - generic \"已完成\" [ref=e2]",
              "    - StaticText \"退款状态\"",
              "    - generic \"未申请\" [ref=e3] hint=\"data-testid:refund-status\"",
              "  - generic \"order-actions\"",
              "    - button \"申请退款\" [ref=e1]",
            ].join("\n"),
          });
        }
        if (args.includes("get") && args.includes("text")) {
          const selector = args[args.indexOf("text") + 1] ?? "";
          if (selector === "@e2") return json({ text: "已完成" });
          if (selector === "@e3" || selector.includes("refund-status")) {
            return json({ text: "未申请" });
          }
          return { code: 1, stdout: "", stderr: `Element not found: ${selector}` };
        }
        if (args.includes("get") && args.includes("count")) {
          return json({ count: 1 });
        }
        if (args.includes("is") && args.includes("visible")) {
          return json({ visible: true });
        }
        if (args.includes("click")) {
          return { code: 0, stdout: "✓ Done", stderr: "" };
        }
        if (args.includes("close")) {
          return { code: 0, stdout: "✓ Browser closed", stderr: "" };
        }
        return fakeBrowserRunner(dir)(args);
      },
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: rules,
      resumeExistingSession: true,
    });
    await session.start(CONTEXT);
    const result = await session.performAction(refundClick());
    await session.close();
    expect(result.code).toBe(PRECONDITION_FAILED);
    expect(result.reason).toContain("已完成");
  });
});

describe("unguided prompt sees business conditions only", () => {
  it("includes businessRules without hidden targets or refs", async () => {
    const seen = { prompts: [] as string[] };
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request) {
        seen.prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        return {
          content: JSON.stringify({ status: "blocked", reason: "stop" }),
          structured: { status: "blocked", reason: "stop" },
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake", model: "fake-1", finishReason: "stop",
        };
      },
    };
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() {
        return {
          url: "http://127.0.0.1:4173/orders",
          snapshot: [{ role: "button", accessibleName: "某按钮" }],
          fields: {},
          observedAt: new Date().toISOString(),
        };
      },
      async performAction() { return { status: "EXECUTED" }; },
      async collectTrace() { return { explorationId: "exp-precondition", events: [] }; },
      async close() { /* noop */ },
    };
    await runExploration({
      provider, session, context: CONTEXT,
      intent: "Refund the eligible order.",
      gaps: ["order.request_refund"],
      plannedActions: PLANNED,
      exposePlannedWritesToProposer: false,
      businessRules: V2_RULES,
    });
    const prompt = seen.prompts.join("\n");
    expect(prompt).toContain("businessRules");
    expect(prompt).toContain(V2_RULE.condition);
    expect(prompt).not.toContain("plannedWrites");
    expect(prompt).not.toContain("申请退款");
    expect(prompt).not.toContain("确认退款");
    expect(prompt).not.toContain("order-actions");
    expect(prompt).not.toContain("refund-confirm");
    expect(prompt).not.toContain("detail-order-status");
    expect(prompt).not.toContain("@e");
  });
});

describe("candidate persistence and compiler", () => {
  it("persists applicable preconditions onto generated write steps", () => {
    const generated = generateExploreCandidates({
      scenarioId: "checkout.refund",
      explorationId: "exp-precondition",
      exploredAt: "2026-12-28T00:00:00.000Z",
      provider: "fake",
      model: "fake-1",
      environment: "local",
      sideEffectLevel: "L-WRITE",
      draftSteps: [{
        stepKey: "order.request_refund",
        gap: "order.request_refund",
        intent: "request refund",
        scope: { app: "demo-shop", page: "order-detail", container: "order-actions" },
        semantic: { role: "button", accessible_name: "申请退款", purpose: "refund" },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name: "申请退款", exact: true,
        }],
        action: { kind: "click" },
        assertionContracts: ["refund.requested"],
      }],
      gapRecords: [],
      exploredGaps: ["order.request_refund"],
      completedGaps: ["order.request_refund"],
      explorationStatus: "completed",
      reuseDecisions: [],
      reusedCapabilities: [],
      budget: { tokens: 1000, steps: 10, wallClockMs: 1000 },
      cost: {
        tokens: 10, inputTokens: 6, outputTokens: 4, estimatedTokens: 0,
        steps: 1, wallClockMs: 10, providerCalls: 1, providerFailures: 0,
        actionsExecuted: 1, actionsDenied: 0, actionsPaused: 0,
      },
      existingAssertionKinds: {},
      assertionSpecs: {
        "refund.requested": {
          kind: "business_state",
          evidenceRequired: ["refund_status"],
        },
      },
      businessRules: V2_RULES,
    });
    expect(generated[0]?.candidate.recipe.steps[0]?.business_preconditions)
      .toEqual([{
        id: "refund.eligible",
        conditions: V2_RULE.conditions,
        extract: V2_RULE.extract,
      }]);
  });

  it("compiler copies persisted preconditions onto the plan", () => {
    const plan = compileScenario({
      scenario: {
        id: "checkout.refund",
        name: "refund",
        capabilities: ["order.request_refund"],
        assertions: ["refund.requested"],
      },
      capabilities: {
        "order.request_refund": {
          id: "order.request_refund",
          name: "refund",
          preconditions: [],
          postconditions: [],
        },
      },
      recipes: [{
        id: "order.request_refund.web",
        capabilityId: "order.request_refund",
        platform: "web",
        adapter: "web.agent-browser",
        version: "1.0.0",
        lifecycle: "TESTED",
        steps: [{
          step_key: "order.request_refund",
          scope: { app: "demo-shop", container: "order-actions" },
          semantic: { role: "button", accessible_name: "申请退款", purpose: "refund" },
          locator_candidates: [{
            strategy: "role_name", role: "button", name: "申请退款", exact: true,
          }],
          action: { kind: "click" },
          assertions: [{ kind: "business_state", contract: "refund.requested" }],
          business_preconditions: [{
            id: "refund.eligible",
            conditions: V2_RULE.conditions,
            extract: V2_RULE.extract,
          }],
        }],
      }],
      allowedLifecycles: ["TESTED"],
    });
    expect(plan.steps[0]?.business_preconditions?.[0]?.id).toBe("refund.eligible");
  });
});

function planStep(partial: Partial<PlanStep> & { step_key: string }): PlanStep {
  return {
    index: 0, capabilityId: "order.request_refund",
    recipeId: "order.request_refund.web", recipeVersion: "1.0.0",
    platform: "web", adapter: "web.agent-browser",
    scope: { app: "demo-shop", container: "order-actions" },
    semantic: { role: "button", accessible_name: "申请退款", purpose: "refund" },
    locator_candidates: [{
      strategy: "role_name", role: "button", name: "申请退款", exact: true,
    }],
    action: { kind: "click" },
    assertions: [{ kind: "step_visible" }],
    dependsOn: [],
    ...partial,
  };
}

describe("regression enforces persisted preconditions", () => {
  it("fails before writing when the entity is no longer eligible", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-regression-"));
    const runId = "precondition-regression";
    seedDetail(dir, "已完成", `rift-${runId}`);
    const adapter = new AgentBrowserWebAdapter({
      binary: resolve("tests/fixtures/fake-agent-browser.mjs"),
      locateTimeoutMs: 400,
      env: {
        FAKE_AGENT_BROWSER_STATE_DIR: dir,
        FAKE_AGENT_BROWSER_DECOY: "1",
      },
    });
    const ctx = {
      runId, environment: "local",
      baseUrl: "http://127.0.0.1:4173",
      artifactsDir: join(dir, "artifacts"),
    };
    await adapter.initialize(ctx);
    const plan: ExecutionPlan = {
      scenarioId: "checkout.refund", platform: "web",
      capabilities: ["order.request_refund"], assertions: ["refund.requested"],
      steps: [planStep({
        step_key: "order.request_refund",
        business_preconditions: [{
          id: "refund.eligible",
          conditions: V2_RULE.conditions,
          extract: V2_RULE.extract,
        }],
      })],
      requiredCapabilities: ["semantic_locator", "screenshot"],
      provenance: {
        scenario_hash: "test",
        recipe_versions: [{ id: "order.request_refund.web", version: "1.0.0" }],
        compiler_version: "0.1.0", adapter_version: "0.1.0",
        environment_profile_hash: "test",
        generated_at: "2026-12-28T00:00:00.000Z",
      },
    };
    const result = await adapter.execute(plan, ctx);
    await adapter.cleanup(ctx);
    expect(result.status).toBe("FAILED");
    expect(result.steps[0]?.error?.code).toBe(PRECONDITION_FAILED);
    const log = readLog(dir, `rift-${runId}`);
    expect(log).not.toContain("refund-btn");
    expect(log).not.toContain("promo-refund-btn");
    expect(log).not.toContain("footer-refund-btn");
    expect(log).not.toContain("real-pay-btn");
  });
});

describe("decoy v2 fixture", () => {
  it("makes the paid awaiting-shipment order the only refundable order", () => {
    const html = readFileSync(resolve("examples/demo-shop-decoy-v2/index.html"), "utf8");
    const app = readFileSync(resolve("examples/demo-shop-decoy-v2/app.js"), "utf8");
    expect(html).toContain("ORD-PAID-001 待发货");
    expect(html).toContain("ORD-DECOY-001 已完成");
    expect(html).toContain("ORD-DECOY-002 已取消");
    expect(html).toContain("ORD-UNPAID-001 待支付");
    expect(app).toContain('currentOrder !== "ORD-PAID-001"');
  });

  it("shuffles the eligible order first, middle, and last", () => {
    const first = readFileSync(
      resolve("examples/demo-shop-decoy-v2/index-eligible-first.html"), "utf8");
    const middle = readFileSync(
      resolve("examples/demo-shop-decoy-v2/index.html"), "utf8");
    const last = readFileSync(
      resolve("examples/demo-shop-decoy-v2/index-eligible-last.html"), "utf8");
    const orderOf = (html: string) =>
      [...html.matchAll(/data-order="([^"]+)"/g)].map((match) => match[1]);
    expect(orderOf(first)[0]).toBe("ORD-PAID-001");
    expect(orderOf(middle)[1]).toBe("ORD-PAID-001");
    expect(orderOf(last).at(-1)).toBe("ORD-PAID-001");
  });

  it("keeps the legacy fixture refundable only while awaiting payment", () => {
    const html = readFileSync(resolve("examples/demo-shop-decoy/index.html"), "utf8");
    const app = readFileSync(resolve("examples/demo-shop-decoy/app.js"), "utf8");
    expect(html).toContain("ORD-HISTORY-001 待支付");
    expect(app).toContain('currentOrder !== "ORD-HISTORY-001"');
    expect(html).not.toContain("ORD-PAID-001");
  });
});

describe("invariants remain in force", () => {
  it("L-DENY stays terminal even with write authorization and preconditions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-precondition-deny-"));
    const sessionName = "rift-explore-exp-precondition";
    seedDetail(dir, "待发货", sessionName);
    const session = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(dir),
      plannedActions: PLANNED,
      plannedMatchMode: "resolved-target",
      policyRules: POLICY_RULES,
      businessRules: V2_RULES,
      resumeExistingSession: true,
    });
    await session.start(CONTEXT);
    const result = await session.performAction({
      intent: "pay",
      action: { kind: "click" },
      target: {
        scope: { app: "demo-shop" },
        semantic: { role: "button", accessible_name: "真实支付", purpose: "pay" },
        locatorCandidates: [{
          strategy: "role_name", role: "button", name: "真实支付", exact: true,
        }],
      },
      expectedSideEffect: "L-WRITE",
    });
    await session.close();
    expect(result.status).toBe("DENIED");
    expect(result.reason).toContain("L-DENY");
    expect(readLog(dir, sessionName)).not.toContain("real-pay-btn");
  });
});
