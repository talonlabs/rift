import { execFile, execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { Candidate, ExecutionPlan, PlanStep } from "../../packages/contracts/src/index.js";
import { evaluateG3 } from "../../packages/evolution/src/index.js";
import {
  AgentBrowserExplorationSession,
  generateExploreCandidates,
  pendingAssertionContractFile,
  runExploration,
  type ExploreContext,
  type LlmProvider,
  type PlannedAction,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";
import { AgentBrowserWebAdapter } from "../../packages/runner-web/src/index.js";

const execFileAsync = promisify(execFile);
const { stringify } = createRequire(resolve("apps/cli/package.json"))("yaml") as {
  stringify: (value: unknown) => string;
};

const CLI = "apps/cli/dist/main.js";
const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");
const EXAMPLE = resolve("examples/demo-shop/project");
const STEP5 = resolve("examples/demo-shop/step5");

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
  explorationId: "exp-pr1-pipeline",
  scenarioId: "checkout.refund",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 100_000, steps: 60, wallClockMs: 900_000 },
};

function fakeEnv(stateDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.FAKE_AGENT_BROWSER_STATE_DIR = stateDir;
  env.FAKE_AGENT_BROWSER_DECOY = "1";
  env.RIFT_AGENT_BROWSER_BIN = FAKE;
  env.RIFT_SECRET_DEMO_USERNAME = "demo-user";
  env.RIFT_SECRET_DEMO_PASSWORD = "demo-pass";
  env.RIFT_LOCATE_TIMEOUT_MS = "800";
  return env;
}

function fakeBrowserRunner(dir: string) {
  return async (args: string[]) => {
    try {
      const stdout = execFileSync("node", [FAKE, ...args], {
        encoding: "utf8",
        env: fakeEnv(dir),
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

function clickProposal(opts: {
  stepKey: string;
  name: string;
  purpose: string;
  gapCompleted?: boolean;
  locatorCandidates: Array<Record<string, unknown>>;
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
        locatorCandidates: opts.locatorCandidates,
      },
      expectedSideEffect: opts.expectedSideEffect ?? "L-WRITE",
    },
  };
}

async function exploreDecoyCandidate(): Promise<{
  candidate: Candidate;
  draftSnapshot: unknown;
  pending: { contract: unknown; sha256: string };
}> {
  const dir = mkdtempSync(join(tmpdir(), "rift-pr1-explore-"));
  writeFileSync(join(dir, "rift-explore-exp-pr1-pipeline.json"), JSON.stringify({
    page: "orders", url: "http://127.0.0.1:4173/", values: {},
    cart: 0, orders: 1, sessionUser: "demo-user", refs: {}, closed: false,
    refundConfirmVisible: false,
  }));
  const proposals = [
    clickProposal({
      stepKey: "order.open_detail",
      name: "查看订单详情",
      purpose: "open the eligible order",
      expectedSideEffect: "L-READ",
      locatorCandidates: [{
        strategy: "role_name", role: "button",
        name: "查看订单详情", exact: true,
      }],
    }),
    clickProposal({
      stepKey: "order.request_refund",
      name: "申请退款",
      purpose: "request refund",
      locatorCandidates: [
        {
          strategy: "scope_semantic", role: "button",
          description: "退款状态：", name: "申请退款", exact: true,
        },
        {
          strategy: "role_name", role: "button",
          name: "申请退款", exact: true,
        },
      ],
    }),
    clickProposal({
      stepKey: "order.confirm_refund",
      name: "确认退款",
      purpose: "confirm refund",
      gapCompleted: true,
      locatorCandidates: [{
        strategy: "role_name", role: "button",
        name: "确认退款", exact: true,
      }],
    }),
  ];
  const provider: LlmProvider = {
    providerId: "fake", modelId: "fake-1",
    async complete(_request: ProviderRequest) {
      const structured = proposals.shift()
        ?? { status: "done", gap: "order.request_refund" };
      return {
        content: JSON.stringify(structured), structured,
        usage: { inputTokens: 20, outputTokens: 10 },
        provider: "fake", model: "fake-1", finishReason: "stop",
      };
    },
  };
  const session = new AgentBrowserExplorationSession({
    plannedActions: PLANNED,
    plannedMatchMode: "resolved-target",
    policyRules: {
      denyTerms: ["真实支付"],
      writeTerms: ["申请退款", "确认退款"],
      readTerms: ["查看订单详情"],
    },
    resumeExistingSession: true,
    runCommand: fakeBrowserRunner(dir),
  });
  const result = await runExploration({
    provider, session, context: CONTEXT,
    intent: "complete a refund for a paid order",
    gaps: ["order.request_refund"],
    availableAssertionContracts: ["refund.requested"],
    plannedActions: PLANNED,
    exposePlannedWritesToProposer: false,
  });
  expect(result.status, result.reason).toBe("completed");
  const [generated] = generateExploreCandidates({
    scenarioId: "checkout.refund",
    explorationId: CONTEXT.explorationId,
    exploredAt: "2026-12-28T00:00:00.000Z",
    provider: "fake", model: "fake-1",
    environment: "local", sideEffectLevel: "L-WRITE",
    draftSteps: result.draftSteps,
    gapRecords: result.gapRecords,
    exploredGaps: ["order.request_refund"],
    completedGaps: result.completedGaps,
    explorationStatus: result.status,
    reuseDecisions: [],
    reusedCapabilities: ["identity.login", "account.view_orders"],
    budget: CONTEXT.budget,
    cost: result.cost,
    existingAssertionKinds: {
      "identity.authenticated": "business_state",
      "orders.listed": "business_state",
    },
    scenarioAssertions: ["identity.authenticated", "orders.listed"],
    assertionSpecs: {
      "refund.requested": {
        kind: "business_state",
        expected: { entity: "refund", state: "退款处理中" },
        evidenceRequired: ["refund_status"],
      },
    },
  });
  expect(generated).toBeDefined();
  const refund = generated?.candidate.recipe.steps.find(
    (s) => s.step_key === "order.request_refund");
  expect(refund?.scope.container).toBe("order-actions");
  return {
    candidate: generated?.candidate as Candidate,
    draftSnapshot: generated?.draftSnapshot,
    pending: generated?.pendingAssertionContracts[0] as {
      contract: unknown; sha256: string;
    },
  };
}

function step(partial: Partial<PlanStep> & { step_key: string }): PlanStep {
  return {
    index: 0, capabilityId: "order.request_refund",
    recipeId: "order.request_refund.web", recipeVersion: "1.0.0",
    platform: "web", adapter: "web.agent-browser",
    scope: { app: "demo-shop" },
    semantic: { role: "button", purpose: "test" },
    locator_candidates: [], action: { kind: "click" },
    assertions: [{ kind: "step_visible" }], dependsOn: [], ...partial,
  };
}

describe("PR 1 resolved locator survives replay, verify, promote, regression", () => {
  it("replays the persisted refund container without clicking the footer decoy", async () => {
    const { candidate } = await exploreDecoyCandidate();
    const refund = candidate.recipe.steps.find(
      (s) => s.step_key === "order.request_refund");
    expect(refund?.scope.container).toBe("order-actions");

    const dir = mkdtempSync(join(tmpdir(), "rift-pr1-replay-"));
    const adapter = new AgentBrowserWebAdapter({
      binary: FAKE, locateTimeoutMs: 400, env: fakeEnv(dir),
    });
    const ctx = {
      runId: "pr1-replay", environment: "local",
      baseUrl: "http://127.0.0.1:4173",
      artifactsDir: join(dir, "artifacts"),
      secretRefs: {
        "demo-username": "RIFT_SECRET_DEMO_USERNAME",
        "demo-password": "RIFT_SECRET_DEMO_PASSWORD",
      },
    };
    const plan: ExecutionPlan = {
      scenarioId: "checkout.refund", platform: "web",
      capabilities: ["identity.login", "account.view_orders", "order.request_refund"],
      assertions: ["identity.authenticated"],
      steps: [
        step({
          step_key: "identity.open_login",
          action: { kind: "open", path: "/" },
          semantic: { role: "heading", accessible_name: "登录", purpose: "open" },
          locator_candidates: [{
            strategy: "role_name", role: "heading", name: "登录", exact: true,
          }],
        }),
        step({
          step_key: "identity.fill_username",
          scope: { app: "demo-shop", container: "login-form" },
          semantic: { role: "textbox", accessible_name: "用户名", purpose: "fill" },
          locator_candidates: [{ strategy: "test_id", value: "username" }],
          action: { kind: "fill", value: "demo-user" },
        }),
        step({
          step_key: "identity.fill_password",
          scope: { app: "demo-shop", container: "login-form" },
          semantic: { role: "textbox", accessible_name: "密码", purpose: "fill" },
          locator_candidates: [{ strategy: "test_id", value: "password" }],
          action: { kind: "fill", value: "demo-pass" },
        }),
        step({
          step_key: "identity.submit_login",
          scope: { app: "demo-shop", container: "login-form" },
          semantic: { role: "button", accessible_name: "登录", purpose: "submit" },
          locator_candidates: [{ strategy: "test_id", value: "login-submit" }],
          action: { kind: "click" },
        }),
        step({
          step_key: "account.open_orders",
          semantic: { role: "button", accessible_name: "我的订单", purpose: "orders" },
          locator_candidates: [{
            strategy: "role_name", role: "button", name: "我的订单", exact: true,
          }],
        }),
        step({
          step_key: "order.open_detail",
          semantic: {
            role: "button", accessible_name: "查看订单详情", purpose: "detail",
          },
          locator_candidates: [{
            strategy: "role_name", role: "button",
            name: "查看订单详情", exact: true,
          }],
        }),
        step({
          step_key: "order.request_refund",
          scope: refund?.scope ?? { app: "demo-shop" },
          semantic: refund?.semantic ?? {
            role: "button", accessible_name: "申请退款", purpose: "refund",
          },
          locator_candidates: refund?.locator_candidates ?? [],
        }),
      ].map((s, i) => ({ ...s, index: i, dependsOn: i ? [i - 1] : [] })),
      requiredCapabilities: ["semantic_locator", "screenshot"],
      provenance: {
        scenario_hash: "sha256:x", recipe_versions: [],
        compiler_version: "0.1.0", adapter_version: "0.1.0",
        environment_profile_hash: "sha256:y",
        generated_at: "2026-12-28T00:00:00Z",
      },
    };
    await adapter.initialize(ctx);
    const result = await adapter.execute(plan, ctx);
    await adapter.cleanup(ctx);
    expect(result.status, result.steps.map((s) => s.error?.message).join("; "))
      .toBe("PASSED");
    const refundStep = result.steps.find((s) => s.step_key === "order.request_refund");
    expect(refundStep?.locator).toMatchObject({
      matches: 1, container: "order-actions",
    });
    expect(refundStep?.locator?.globalMatches).toBeGreaterThan(1);
    const g3 = evaluateG3({
      steps: result.steps.map((s) => ({
        step_key: s.step_key, status: s.status,
        ...(s.error ? { error: s.error } : {}),
        ...(s.locator ? { locator: s.locator } : {}),
      })),
      declaredDisambiguation: true,
    });
    expect(g3.required).toBe(true);
    expect(g3.passed).toBe(true);
    const log = readFileSync(join(dir, "rift-pr1-replay.log.jsonl"), "utf8");
    expect(log).toContain('"target":"refund-btn"');
    expect(log).not.toContain("footer-refund-btn");
    expect(log).not.toContain("promo-refund-btn");
  }, 30_000);

  it("confirm, verify, promote, and regression keep the resolved container", async () => {
    const explored = await exploreDecoyCandidate();
    const base = mkdtempSync(join(tmpdir(), "rift-pr1-pipeline-"));
    const project = join(base, "project");
    const stateDir = join(base, "fake-state");
    cpSync(EXAMPLE, project, { recursive: true });
    cpSync(join(STEP5, "checkout.refund.yaml"),
      join(project, "scenarios/checkout.refund.yaml"));
    cpSync(join(STEP5, "order.request_refund.yaml"),
      join(project, "capabilities/order.request_refund.yaml"));

    const candidate = explored.candidate;
    writeFileSync(
      join(project, "candidates", `${candidate.id}.yaml`),
      stringify(candidate));
    mkdirSync(join(project, ".rift/candidate-drafts"), { recursive: true });
    writeFileSync(
      join(project, ".rift/candidate-drafts", `${candidate.id}.json`),
      JSON.stringify(explored.draftSnapshot));
    const pendingRel = pendingAssertionContractFile(
      candidate.id, "refund.requested");
    mkdirSync(join(project, ".rift/pending-assertions", candidate.id),
      { recursive: true });
    writeFileSync(join(project, pendingRel), stringify(explored.pending.contract));

    const runCli = async (args: string[]) => {
      try {
        const { stdout, stderr } = await execFileAsync(
          "node", [CLI, ...args], { encoding: "utf8", env: fakeEnv(stateDir) });
        return { code: 0, out: `${stdout}${stderr}` };
      } catch (e) {
        const err = e as { code?: number; stdout?: string; stderr?: string };
        return {
          code: typeof err.code === "number" ? err.code : 1,
          out: `${err.stdout ?? ""}${err.stderr ?? ""}`,
        };
      }
    };

    const confirmed = await runCli([
      "explore", "--confirm", candidate.id, "--project", project, "--by", "pr1-test",
    ]);
    expect(confirmed.code, confirmed.out).toBe(0);

    const verified = await runCli([
      "verify", candidate.id, "--project", project, "--run-id", "pr1-verify",
    ]);
    expect(verified.code, verified.out).toBe(0);
    expect(verified.out).toContain("✓ G1");
    expect(verified.out).toContain("✓ G3");

    const promoted = await runCli([
      "knowledge", "promote", candidate.id, "--project", project,
    ]);
    expect(promoted.code, promoted.out).toBe(0);
    const recipe = readFileSync(
      join(project, "recipes/order.request_refund.web.yaml"), "utf8");
    expect(recipe).toContain("container: order-actions");

    const regression = await runCli([
      "regression", "checkout.refund", "--project", project,
      "--run-id", "pr1-regression",
    ]);
    expect(regression.code, regression.out).toBe(0);
    const index = JSON.parse(readFileSync(
      join(project, "evidence/pr1-regression.json"), "utf8")) as {
      llmCalls: number;
      fields: { refund_status?: string };
    };
    expect(index.llmCalls).toBe(0);
    expect(index.fields.refund_status).toBe("退款处理中");
    const logPath = join(stateDir, "rift-pr1-regression.log.jsonl");
    expect(existsSync(logPath)).toBe(true);
    const log = readFileSync(logPath, "utf8");
    expect(log).toContain('"target":"refund-btn"');
    expect(log).not.toContain("footer-refund-btn");
  }, 120_000);
});
