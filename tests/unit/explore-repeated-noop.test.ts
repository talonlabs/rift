import { describe, expect, it } from "vitest";
import type {
  AssertionContract, LocatorCandidate,
} from "../../packages/contracts/src/index.js";
import {
  MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS,
  executedTargetKey,
  observationProgressKey,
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
  explorationId: "exp-repeated-noop",
  scenarioId: "product.view_flow",
  environment: "local",
  baseUrl: "https://www.saucedemo.com",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 30_000, steps: 20, wallClockMs: 900_000 },
  app: "saucedemo",
};

const PRODUCT_CONTRACT: AssertionContract = {
  id: "product.viewed",
  kind: "business_state",
  expected: { entity: "product", fields: { product_name: "Sauce Labs Backpack" } },
  evidence: { required: ["product_name"] },
  failure_policy: { on_missing_evidence: "fail" },
};

const PRODUCT_EXTRACT: Record<string, LocatorCandidate> = {
  product_name: {
    strategy: "test_id", value: "inventory-item-name",
  },
};

const TRACE = {
  storage: "local" as const,
  manifest: ".rift/explorations/exp-repeated-noop/manifest.json",
  manifest_sha256: "a".repeat(64),
};

function inventorySnapshot(nodePrefix: string): SemanticNode[] {
  return [
    {
      id: `${nodePrefix}1`,
      role: "button",
      accessibleName: "View details for Sauce Labs Backpack",
    },
    {
      id: `${nodePrefix}2`,
      role: "link",
      accessibleName: "Sauce Labs Backpack",
    },
    {
      id: `${nodePrefix}3`,
      role: "button",
      accessibleName: "Add to cart",
    },
  ];
}

function detailSnapshot(nodePrefix: string): SemanticNode[] {
  return [
    {
      id: `${nodePrefix}9`,
      role: "heading",
      accessibleName: "Sauce Labs Backpack",
    },
    { role: "text", accessibleName: "Sauce Labs Backpack" },
  ];
}

function clickProposal(
  name: string,
  extras: Record<string, unknown> = {},
) {
  return {
    status: "action",
    gap: "product.view_flow",
    gapCompleted: false,
    step: {
      stepKey: `product.view.${name.replace(/[^a-z0-9]+/gi, ".").toLowerCase()}`,
      assertionContracts: ["product.viewed"],
    },
    action: {
      intent: `click ${name}`,
      action: { kind: "click" },
      target: {
        scope: { app: "saucedemo" },
        semantic: {
          role: name === "Sauce Labs Backpack" ? "link" : "button",
          accessible_name: name,
          purpose: `click ${name}`,
        },
        locatorCandidates: [{
          strategy: "role_name",
          role: name === "Sauce Labs Backpack" ? "link" : "button",
          name,
          exact: true,
        }],
      },
      expectedSideEffect: "L-READ",
    },
    ...extras,
  };
}

function fillProposal(name: string) {
  return {
    status: "action",
    gap: "product.view_flow",
    gapCompleted: false,
    step: {
      stepKey: `product.fill.${name.replace(/[^a-z0-9]+/gi, ".").toLowerCase()}`,
      assertionContracts: ["product.viewed"],
    },
    action: {
      intent: `fill ${name}`,
      action: { kind: "fill" },
      target: {
        scope: { app: "saucedemo" },
        semantic: {
          role: "textbox",
          accessible_name: name,
          purpose: `fill ${name}`,
        },
        locatorCandidates: [{
          strategy: "role_name", role: "textbox", name, exact: true,
        }],
      },
      input: { valueRef: "search-query" },
      expectedSideEffect: "L-WRITE",
    },
  };
}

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

class InventoryNoopSession implements ExplorationSession {
  observationSeq = 0;
  url = "https://www.saucedemo.com/inventory.html";
  page: "inventory" | "detail" = "inventory";
  evidenceName: string | undefined;
  snapshotOverride: SemanticNode[] | undefined;
  extractCalls = 0;
  performCalls = 0;
  mutateOnClick: Record<string, () => void> = {};

  observation(): Observation {
    this.observationSeq += 1;
    const prefix = `n${this.observationSeq}`;
    return {
      url: this.url,
      snapshot: this.snapshotOverride
        ?? (this.page === "detail"
          ? detailSnapshot(prefix)
          : inventorySnapshot(prefix)),
      fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
      observationId: this.observationSeq,
    };
  }

  async start(): Promise<void> { /* noop */ }
  async observe(): Promise<Observation> {
    return this.observation();
  }
  async performAction(action: ExploreAction): Promise<ActionResult> {
    this.performCalls += 1;
    const name = action.target.semantic.accessible_name ?? "";
    this.mutateOnClick[name]?.();
    return {
      status: "EXECUTED",
      code: "EXECUTED",
      matches: 1,
      observation: this.observation(),
      resolvedLocator: {
        strategy: "role_name",
        role: action.target.semantic.role,
        name,
        exact: true,
      },
      executedWrite: action.action.kind === "fill",
      trustedSideEffectLevel: action.action.kind === "fill" ? "L-WRITE" : "L-READ",
    };
  }
  async extractEvidence(
    extract: Record<string, LocatorCandidate>,
  ): Promise<Record<string, string>> {
    this.extractCalls += 1;
    if (extract.product_name && this.evidenceName) {
      return { product_name: this.evidenceName };
    }
    return {};
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function exploreOptions(
  session: InventoryNoopSession,
  provider: LlmProvider,
  extras: Record<string, unknown> = {},
) {
  return {
    provider,
    session,
    context: CONTEXT,
    intent: "Open Sauce Labs Backpack so the product detail page is shown.",
    gaps: ["product.view_flow"],
    availableAssertionContracts: ["product.viewed"],
    extractableAssertions: [{
      id: "product.viewed",
      gap: "product.view_flow",
      contract: PRODUCT_CONTRACT,
      extract: PRODUCT_EXTRACT,
    }],
    exposePlannedWritesToProposer: false,
    finalizeTrace: () => TRACE,
    ...extras,
  };
}

describe("observation progress fingerprints", () => {
  it("treats observation-local node ids as the same page state", () => {
    const first: Observation = {
      url: "https://www.saucedemo.com/inventory.html",
      snapshot: inventorySnapshot("n1"),
      fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
      observationId: 1,
    };
    const second: Observation = {
      ...first,
      snapshot: inventorySnapshot("n8"),
      observationId: 2,
    };
    expect(observationProgressKey(first)).toBe(observationProgressKey(second));
  });

  it("changes when the URL, actionable names, or fields change", () => {
    const base: Observation = {
      url: "https://www.saucedemo.com/inventory.html",
      snapshot: inventorySnapshot("n1"),
      fields: {},
      observedAt: "2026-12-28T00:00:00.000Z",
    };
    expect(observationProgressKey({
      ...base, url: "https://www.saucedemo.com/inventory-item.html?id=4",
    })).not.toBe(observationProgressKey(base));
    expect(observationProgressKey({
      ...base, snapshot: detailSnapshot("n1"),
    })).not.toBe(observationProgressKey(base));
    expect(observationProgressKey({
      ...base, fields: { cart_count: "1" },
    })).not.toBe(observationProgressKey(base));
  });
});

describe("repeated no-op executed actions", () => {
  it("hints after the first repeated no-op click and fails closed before budget exhaustion", async () => {
    const calls = { count: 0 };
    const seen = { payloads: [] as string[] };
    const session = new InventoryNoopSession();
    const click = clickProposal("View details for Sauce Labs Backpack");
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([click, click, click, click, click], calls, seen),
    ));

    expect(result.status).toBe("blocked");
    expect(result.reason).toMatch(/REPEATED_NOOP/);
    expect(result.failureCode).toBe("REPEATED_NOOP");
    expect(result.unresolvedGaps).toEqual(["product.view_flow"]);
    expect(result.completedGaps).toEqual([]);
    expect(result.gapRecords.some((gap) =>
      gap.gap === "product.view_flow"
      && /REPEATED_NOOP/.test(gap.reason))).toBe(true);
    expect(session.performCalls).toBe(3);
    expect(calls.count).toBe(3);
    expect(result.cost.tokens).toBeLessThan(1_000);
    expect(result.cost.tokens).toBeLessThan(CONTEXT.budget.tokens);
    expect(result.negativeKnowledge?.trace).toEqual(TRACE);
    expect(result.draftSteps).toHaveLength(3);

    const hintTurn = seen.payloads[2] ?? "";
    expect(hintTurn).toMatch(/no observable progress|did not change/i);
    expect(hintTurn).toMatch(/different observed control|alternative/i);
    expect(hintTurn).not.toContain("inventory-item-name");
    expect(hintTurn).not.toContain("plannedWrites");
    expect(hintTurn).not.toContain("\"extract\"");
  });

  it("resets the no-op counter when a later click changes the URL and completes", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.mutateOnClick["Sauce Labs Backpack"] = () => {
      session.page = "detail";
      session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
      session.evidenceName = "Sauce Labs Backpack";
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        clickProposal("View details for Sauce Labs Backpack"),
        clickProposal("Sauce Labs Backpack"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["product.view_flow"]);
    expect(session.performCalls).toBe(2);
    expect(calls.count).toBe(2);
  });

  it("resets the no-op counter when a click mutates the observation without a URL change", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.mutateOnClick["Add to cart"] = () => {
      session.snapshotOverride = [
        ...inventorySnapshot("cart"),
        { role: "text", accessibleName: "1 item in cart" },
      ];
    };
    session.mutateOnClick["Sauce Labs Backpack"] = () => {
      session.page = "detail";
      session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
      session.evidenceName = "Sauce Labs Backpack";
      session.snapshotOverride = undefined;
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        clickProposal("View details for Sauce Labs Backpack"),
        clickProposal("Add to cart"),
        clickProposal("Sauce Labs Backpack"),
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(session.performCalls).toBe(3);
    expect(calls.count).toBe(3);
  });

  it("resets the no-op counter when extracted evidence changes", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.mutateOnClick["View details for Sauce Labs Backpack"] = () => {
      // Live Chrome can keep URL and snapshot stable while trusted
      // extraction starts returning the declared product name.
      if (session.performCalls >= 2) {
        session.evidenceName = "Sauce Labs Backpack";
      }
    };
    const click = clickProposal("View details for Sauce Labs Backpack");
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([click, click, click], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["product.view_flow"]);
    expect(session.performCalls).toBe(2);
    expect(session.extractCalls).toBeGreaterThan(0);
  });

  it("resets the no-op counter when the proposer switches to a different target", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.mutateOnClick["Sauce Labs Backpack"] = () => {
      session.page = "detail";
      session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
      session.evidenceName = "Sauce Labs Backpack";
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        clickProposal("View details for Sauce Labs Backpack"),
        clickProposal("Sauce Labs Backpack"),
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(session.performCalls).toBe(2);
    expect(calls.count).toBe(2);
  });

  it("allows filling multiple fields on the same unchanged page", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.snapshotOverride = [
      { id: "n1", role: "textbox", accessibleName: "Username" },
      { id: "n2", role: "textbox", accessibleName: "Password" },
      { id: "n3", role: "button", accessibleName: "Login" },
    ];
    session.mutateOnClick.Login = () => {
      session.page = "detail";
      session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
      session.evidenceName = "Sauce Labs Backpack";
      session.snapshotOverride = undefined;
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        fillProposal("Username"),
        fillProposal("Password"),
        clickProposal("Login"),
      ], calls),
      { availableInputRefs: [{ ref: "search-query", description: "query" }] },
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(session.performCalls).toBe(3);
    expect(result.draftSteps).toHaveLength(3);
  });

  it("stops with REPEATED_NOOP after alternating dead clicks on the same unchanged page", async () => {
    const calls = { count: 0 };
    const seen = { payloads: [] as string[] };
    const traces: Array<{ type: string; detail: Record<string, unknown> }> = [];
    const session = new InventoryNoopSession();
    const link = clickProposal("Sauce Labs Backpack");
    const button = clickProposal("View details for Sauce Labs Backpack");
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider(
        [link, button, link, button, link, button, link, button],
        calls,
        seen,
      ),
      {
        recordTraceEvent: (
          type: string,
          detail: Record<string, unknown>,
        ) => {
          traces.push({ type, detail });
        },
      },
    ));

    expect(MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS).toBe(4);
    expect(result.status).toBe("blocked");
    expect(result.reason).toMatch(/REPEATED_NOOP/);
    expect(result.reason).toMatch(/page/i);
    expect(result.failureCode).toBe("REPEATED_NOOP");
    expect(result.unresolvedGaps).toEqual(["product.view_flow"]);
    expect(result.completedGaps).toEqual([]);
    expect(result.gapRecords.some((gap) =>
      gap.gap === "product.view_flow"
      && /REPEATED_NOOP/.test(gap.reason))).toBe(true);
    expect(session.performCalls).toBe(MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS);
    expect(calls.count).toBe(MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS);
    expect(result.cost.tokens).toBeLessThan(1_000);
    expect(result.cost.tokens).toBeLessThan(CONTEXT.budget.tokens);
    expect(result.draftSteps).toHaveLength(MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS);
    expect(traces.some((event) =>
      event.type === "recovery"
      && event.detail.code === "REPEATED_NOOP"
      && event.detail.pageLevel === true)).toBe(true);

    const hintTurn = seen.payloads[2] ?? "";
    expect(hintTurn).toMatch(/no observable progress|did not change/i);
    expect(hintTurn).toMatch(/different observed control|alternative/i);
    expect(hintTurn).not.toContain("inventory-item-name");
    expect(hintTurn).not.toContain("plannedWrites");
    expect(hintTurn).not.toContain("\"extract\"");
  });

  it("allows filling 5+ fields on the same unchanged page without REPEATED_NOOP", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    session.snapshotOverride = [
      { id: "n1", role: "textbox", accessibleName: "First name" },
      { id: "n2", role: "textbox", accessibleName: "Last name" },
      { id: "n3", role: "textbox", accessibleName: "Postal code" },
      { id: "n4", role: "textbox", accessibleName: "Email" },
      { id: "n5", role: "textbox", accessibleName: "Phone" },
      { id: "n6", role: "button", accessibleName: "Login" },
    ];
    session.mutateOnClick.Login = () => {
      session.page = "detail";
      session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
      session.evidenceName = "Sauce Labs Backpack";
      session.snapshotOverride = undefined;
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        fillProposal("First name"),
        fillProposal("Last name"),
        fillProposal("Postal code"),
        fillProposal("Email"),
        fillProposal("Phone"),
        clickProposal("Login"),
      ], calls),
      { availableInputRefs: [{ ref: "search-query", description: "query" }] },
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.failureCode).toBeUndefined();
    expect(session.performCalls).toBe(6);
    expect(result.draftSteps).toHaveLength(6);
    expect(calls.count).toBe(6);
  });

  it("resets the page-level no-op streak when the 4th click makes progress", async () => {
    const calls = { count: 0 };
    const session = new InventoryNoopSession();
    let backpackClicks = 0;
    session.mutateOnClick["Sauce Labs Backpack"] = () => {
      backpackClicks += 1;
      if (backpackClicks >= 2) {
        session.page = "detail";
        session.url = "https://www.saucedemo.com/inventory-item.html?id=4";
        session.evidenceName = "Sauce Labs Backpack";
      }
    };
    const result = await runExploration(exploreOptions(
      session,
      scriptedProvider([
        clickProposal("View details for Sauce Labs Backpack"),
        clickProposal("Sauce Labs Backpack"),
        clickProposal("View details for Sauce Labs Backpack"),
        clickProposal("Sauce Labs Backpack"),
        { status: "blocked", reason: "should never be asked" },
      ], calls),
    ));
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["product.view_flow"]);
    expect(result.failureCode).toBeUndefined();
    expect(session.performCalls).toBe(4);
    expect(calls.count).toBe(4);
  });
});

describe("executed target identity", () => {
  it("ignores observation-local node ids when comparing resolved targets", () => {
    const action = {
      intent: "click backpack",
      action: { kind: "click" as const },
      target: {
        semantic: {
          role: "button",
          accessible_name: "View details for Sauce Labs Backpack",
          purpose: "open product",
        },
        locatorCandidates: [],
      },
      expectedSideEffect: "L-READ" as const,
      observedNode: "n12",
    };
    const later = { ...action, observedNode: "n44" };
    expect(executedTargetKey(action)).toBe(executedTargetKey(later));
  });
});
