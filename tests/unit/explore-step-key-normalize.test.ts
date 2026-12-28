import { execFileSync } from "node:child_process";
import {
  cpSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Candidate } from "../../packages/contracts/src/index.js";
import {
  generateExploreCandidates,
  normalizeStepKey,
  RECIPE_ID_PATTERN,
  runExploration,
  type ActionResult,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";
import { validate } from "../../packages/schema/src/index.js";

const STEP_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]+$/;
const CLI = "apps/cli/dist/main.js";
const EXAMPLE = resolve("examples/demo-shop/project");

const CONTEXT: ExploreContext = {
  explorationId: "exp-step-key-normalize",
  scenarioId: "checkout.refund",
  environment: "local",
  baseUrl: "http://127.0.0.1:4173",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 100_000, steps: 20, wallClockMs: 900_000 },
  app: "demo-shop",
};

const COST = {
  tokens: 100, inputTokens: 80, outputTokens: 20, estimatedTokens: 0,
  steps: 2, wallClockMs: 1000, providerCalls: 2, providerFailures: 0,
  actionsExecuted: 2, actionsDenied: 0, actionsPaused: 0,
};

class ClickSession implements ExplorationSession {
  async start(): Promise<void> { /* noop */ }
  observation(): Observation {
    return {
      url: "http://127.0.0.1:4173/detail",
      snapshot: [
        { id: "n1", role: "button", accessibleName: "查看订单详情" },
        { id: "n2", role: "button", accessibleName: "申请退款" },
      ],
      fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
    };
  }
  async observe(): Promise<Observation> {
    return this.observation();
  }
  async performAction(_action: ExploreAction): Promise<ActionResult> {
    return {
      status: "EXECUTED",
      code: "EXECUTED",
      matches: 1,
      observation: this.observation(),
      executedWrite: false,
      trustedSideEffectLevel: "L-READ",
    };
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function scriptedProvider(proposals: unknown[]): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(_request: ProviderRequest) {
      const structured = proposals.shift()
        ?? { status: "blocked", reason: "provider exhausted" };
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

function clickProposal(stepKey: string, name: string) {
  return {
    status: "action",
    gap: "order.request_refund",
    gapCompleted: false,
    step: { stepKey, assertionContracts: ["refund.requested"] },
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
      expectedSideEffect: "L-READ",
    },
  };
}

function generateFromDrafts(
  drafts: Array<{ stepKey: string; completesGap?: boolean }>,
) {
  return generateExploreCandidates({
    scenarioId: CONTEXT.scenarioId,
    explorationId: CONTEXT.explorationId,
    exploredAt: "2026-12-28T00:00:00.000Z",
    provider: "fake",
    model: "fake-1",
    environment: "local",
    sideEffectLevel: "L-WRITE",
    draftSteps: drafts.map((draft, index) => ({
      stepKey: draft.stepKey,
      gap: "order.request_refund",
      intent: `step ${index + 1}`,
      scope: { app: "demo-shop" },
      semantic: {
        role: "button",
        accessible_name: index === 0 ? "查看订单详情" : "申请退款",
        purpose: `step ${index + 1}`,
      },
      locatorCandidates: [{
        strategy: "role_name",
        role: "button",
        name: index === 0 ? "查看订单详情" : "申请退款",
        exact: true,
      }],
      action: { kind: "click" as const },
      assertionContracts: ["refund.requested"],
      ...(draft.completesGap ? { completesGap: true } : {}),
    })),
    gapRecords: [],
    exploredGaps: ["order.request_refund"],
    completedGaps: ["order.request_refund"],
    explorationStatus: "completed",
    reuseDecisions: [],
    reusedCapabilities: [],
    budget: CONTEXT.budget,
    cost: COST,
    existingAssertionKinds: {},
    assertionSpecs: {
      "refund.requested": {
        kind: "business_state",
        expected: { entity: "refund", state: "退款处理中" },
        evidenceRequired: ["refund_status"],
      },
    },
  });
}

function recipeForPromote(candidate: Candidate): Candidate {
  const tested = structuredClone(candidate);
  tested.recipe.lifecycle = "TESTED";
  return tested;
}

function runCli(args: string[]): { code: number; out: string } {
  try {
    return {
      code: 0,
      out: execFileSync("node", [CLI, ...args], { encoding: "utf8" }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

describe("normalizeStepKey", () => {
  it.each([
    ["request-refund-order-ORD-PAID-001", "order.request_refund.click.1",
      "request-refund-order-ord-paid-001"],
    ["open-order-ORD-PAID-001", "order.request_refund.click.1",
      "open-order-ord-paid-001"],
    ["---BAD KEY---", "order.request_refund.click.1", "bad.key-"],
    ["x", "order.request_refund.click.1", "order.request_refund.click.1"],
    ["A", "order.request_refund.click.2", "order.request_refund.click.2"],
    ["order.request_refund", "fallback.key", "order.request_refund"],
  ])("normalizes %j", (raw, fallback, expected) => {
    const normalized = normalizeStepKey(raw, fallback);
    expect(normalized).toBe(expected);
    expect(normalized).toMatch(STEP_KEY_PATTERN);
    expect(RECIPE_ID_PATTERN.test(normalized)).toBe(true);
  });
});

describe("model-supplied step keys are schema-valid in emitted candidates", () => {
  it.each([
    "request-refund-order-ORD-PAID-001",
    "open-order-ORD-PAID-001",
    "---BAD KEY---",
    "x",
  ])("normalizes live-style stepKey %j through exploration and candidate generation", async (stepKey) => {
    const result = await runExploration({
      provider: scriptedProvider([
        clickProposal(stepKey, "查看订单详情"),
        { status: "done", gap: "order.request_refund" },
      ]),
      session: new ClickSession(),
      context: CONTEXT,
      intent: "Open the eligible order.",
      gaps: ["order.request_refund"],
      availableAssertionContracts: ["refund.requested"],
    });
    expect(result.draftSteps).toHaveLength(1);
    expect(result.draftSteps[0]?.stepKey).toMatch(STEP_KEY_PATTERN);
    expect(result.draftSteps[0]?.stepKey).not.toMatch(/[A-Z]/);

    const [generated] = generateFromDrafts([{
      stepKey: result.draftSteps[0]?.stepKey ?? stepKey,
      completesGap: true,
    }]);
    expect(generated).toBeDefined();
    const emitted = generated?.candidate.recipe.steps.map((s) => s.step_key) ?? [];
    expect(emitted.length).toBeGreaterThan(0);
    for (const key of emitted) {
      expect(key).toMatch(STEP_KEY_PATTERN);
    }
    const recipeCheck = validate("recipe", generated?.candidate.recipe);
    expect(recipeCheck.errors).toEqual([]);
    expect(recipeCheck.valid).toBe(true);

    expect(generated).toBeDefined();
    if (!generated) throw new Error("expected generated candidate");
    const promoted = recipeForPromote(generated.candidate);
    promoted.recipe.provenance = {
      ...(promoted.recipe.provenance ?? {}),
      promotion: {
        promoted_at: "2026-12-28T00:00:00.000Z",
        from_candidate: promoted.id,
      },
    };
    const promoteCheck = validate("recipe", promoted.recipe);
    expect(promoteCheck.errors).toEqual([]);
    expect(promoteCheck.valid).toBe(true);
  });

  it("normalizes uppercase keys even when candidate generation sees the raw draft", () => {
    const [generated] = generateFromDrafts([
      { stepKey: "open-order-ORD-PAID-001" },
      { stepKey: "request-refund-order-ORD-PAID-001", completesGap: true },
    ]);
    expect(generated?.candidate.recipe.steps.map((s) => s.step_key)).toEqual([
      "open-order-ord-paid-001",
      "request-refund-order-ord-paid-001",
    ]);
    expect(validate("recipe", generated?.candidate.recipe).valid).toBe(true);
  });

  it("promotes a TESTED candidate whose steps were normalized from uppercase keys", () => {
    const [generated] = generateFromDrafts([
      { stepKey: "open-order-ORD-PAID-001" },
      { stepKey: "request-refund-order-ORD-PAID-001", completesGap: true },
    ]);
    expect(generated).toBeDefined();
    if (!generated) throw new Error("expected generated candidate");
    const candidate = recipeForPromote(generated.candidate);
    const base = mkdtempSync(join(tmpdir(), "rift-step-key-promote-"));
    const project = join(base, "project");
    cpSync(EXAMPLE, project, { recursive: true });
    writeFileSync(
      join(project, "candidates", `${candidate.id}.yaml`),
      `${JSON.stringify(candidate, null, 2)}\n`,
    );
    const promote = runCli([
      "knowledge", "promote", candidate.id, "--project", project,
    ]);
    expect(promote.code, promote.out).toBe(0);
    expect(promote.out).toContain(`promoted candidate ${candidate.id}`);
    expect(promote.out).not.toContain("fails recipe schema");
    const recipe = readFileSync(
      join(project, "recipes", `${candidate.recipe.id}.yaml`), "utf8");
    expect(recipe).toContain("open-order-ord-paid-001");
    expect(recipe).toContain("request-refund-order-ord-paid-001");
    expect(recipe).not.toContain("ORD-PAID-001");
  });
});

describe("verify catches un-normalized step_key before promote", () => {
  it("blocks verify when a candidate recipe carries an uppercase step_key", () => {
    const base = mkdtempSync(join(tmpdir(), "rift-step-key-verify-"));
    const project = join(base, "project");
    cpSync(EXAMPLE, project, { recursive: true });
    const candidatePath = join(
      project, "candidates/checkout-submit-order-v2.yaml");
    writeFileSync(
      candidatePath,
      readFileSync(candidatePath, "utf8").replace(
        "step_key: checkout.submit_order",
        "step_key: checkout.submit_order-ORD-PAID-001",
      ),
    );
    const verify = runCli([
      "verify", "checkout-submit-order-v2", "--project", project,
    ]);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("fails recipe schema");
    expect(verify.out).toContain("step_key");
    expect(verify.out).not.toContain("G1 uniqueness");
    expect(verify.out).not.toContain("verify PASSED");
  });
});
