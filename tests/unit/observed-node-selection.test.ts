import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AgentBrowserExplorationSession,
  runExploration,
  type ExploreContext,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
  type SemanticNode,
} from "../../packages/explorer/src/index.js";

const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");

const CONTEXT: ExploreContext = {
  explorationId: "exp-observed-nodes",
  scenarioId: "product.view_flow",
  environment: "local",
  baseUrl: "https://www.saucedemo.com/",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 100_000, steps: 20, wallClockMs: 900_000 },
  app: "saucedemo",
};

function flatten(nodes: SemanticNode[]): SemanticNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

function sauceSession(stateDir: string, extraEnv: Record<string, string> = {}) {
  return new AgentBrowserExplorationSession({
    runCommand: async (args) => {
      try {
        const stdout = execFileSync(FAKE, args, {
          encoding: "utf8",
          env: {
            ...process.env,
            FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
            FAKE_AGENT_BROWSER_SAUCEDEMO: "1",
            ...extraEnv,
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
    },
    policyRules: {
      denyTerms: ["Add to cart", "Remove", "Checkout"],
      readTerms: ["View details", "Open Menu"],
      readRoles: ["link", "tab"],
    },
  });
}

function findNode(
  observation: Observation,
  predicate: (node: SemanticNode) => boolean,
): SemanticNode {
  const hit = flatten(observation.snapshot).find(predicate);
  if (!hit?.id) throw new Error("expected observation-local node id");
  return hit;
}

describe("observation-local node selection", () => {
  it("assigns framework node IDs that are not agent-browser refs", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rift-obs-ids-"));
    const session = sauceSession(stateDir);
    await session.start(CONTEXT);
    const observation = await session.observe();
    const nodes = flatten(observation.snapshot).filter((n) => n.id);
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.every((n) => /^n\d+$/.test(n.id ?? ""))).toBe(true);
    expect(JSON.stringify(observation)).not.toMatch(/"ref"/);
    expect(JSON.stringify(observation)).not.toMatch(/\[ref=/);
    await session.close();
  });

  it("selecting the Sauce Demo image or title node opens that product", async () => {
    for (const pick of ["img", "title"] as const) {
      const stateDir = mkdtempSync(join(tmpdir(), `rift-obs-${pick}-`));
      const session = sauceSession(stateDir);
      await session.start(CONTEXT);
      const observation = await session.observe();
      const image = findNode(observation, (n) =>
        n.role === "button"
        && n.accessibleName === "View details for Sauce Labs Backpack"
        && (n.children ?? []).some((c) => c.role === "img"));
      const title = findNode(observation, (n) =>
        n.role === "button"
        && n.accessibleName === "View details for Sauce Labs Backpack"
        && (n.children ?? []).some((c) =>
          (c.accessibleName ?? "") === "Sauce Labs Backpack" && c.role !== "img"));
      const target = pick === "img" ? image : title;
      const result = await session.performAction({
        intent: "open backpack",
        action: { kind: "click" },
        target: {
          semantic: { role: "button", purpose: "open product" },
          locatorCandidates: [],
        },
        expectedSideEffect: "L-READ",
        observedNode: target.id,
      });
      expect(result.status).toBe("EXECUTED");
      expect(result.resolvedLocator).toBeDefined();
      expect(JSON.stringify(result.resolvedLocator)).not.toContain(target.id ?? "");
      expect(result.observation?.url).toMatch(/inventory-item|backpack|detail/i);
      await session.close();
    }
  });

  it("fails closed when two controls are completely indistinguishable", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rift-obs-dup-"));
    const session = sauceSession(stateDir, {
      FAKE_AGENT_BROWSER_INDISTINGUISHABLE: "1",
    });
    await session.start(CONTEXT);
    const observation = await session.observe();
    const save = findNode(observation, (n) =>
      n.role === "button" && n.accessibleName === "Save");
    const result = await session.performAction({
      intent: "save",
      action: { kind: "click" },
      target: {
        semantic: { role: "button", purpose: "save" },
        locatorCandidates: [],
      },
      expectedSideEffect: "L-READ",
      observedNode: save.id,
    });
    expect(result.status).not.toBe("EXECUTED");
    expect(result.reason).toMatch(/unique stable locator|indistinguishable|no unique/i);
    await session.close();
  });

  it("stale node IDs from a previous observation execute nothing", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rift-obs-stale-"));
    const session = sauceSession(stateDir);
    await session.start(CONTEXT);
    const first = await session.observe();
    const stale = findNode(first, (n) =>
      n.role === "button"
      && n.accessibleName === "View details for Sauce Labs Backpack");
    await session.observe();
    const result = await session.performAction({
      intent: "open backpack",
      action: { kind: "click" },
      target: {
        semantic: { role: "button", purpose: "open product" },
        locatorCandidates: [],
      },
      expectedSideEffect: "L-READ",
      observedNode: stale.id,
    });
    expect(result.status).not.toBe("EXECUTED");
    expect(result.reason).toMatch(/stale|unknown|expired/i);
    const logPath = join(stateDir, "rift-explore-exp-observed-nodes.log.jsonl");
    // Session names are sanitized but this exploration id stays unchanged.
    const log = (() => {
      try { return readFileSync(logPath, "utf8"); } catch { return ""; }
    })();
    expect(log).not.toMatch(/"cmd":"click"/);
    await session.close();
  });

  it("denies Add to cart, Remove, and Checkout", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rift-obs-deny-"));
    const session = sauceSession(stateDir);
    await session.start(CONTEXT);
    const inventory = await session.observe();
    const add = findNode(inventory, (n) =>
      n.role === "button" && n.accessibleName === "Add to cart");
    const addResult = await session.performAction({
      intent: "add",
      action: { kind: "click" },
      target: {
        semantic: { role: "button", purpose: "add" },
        locatorCandidates: [],
      },
      expectedSideEffect: "L-WRITE",
      observedNode: add.id,
    });
    expect(addResult.status).toBe("DENIED");

    const afterAdd = await session.observe();
    const remove = flatten(afterAdd.snapshot).find((n) =>
      n.role === "button" && n.accessibleName === "Remove");
    if (remove?.id) {
      const removeResult = await session.performAction({
        intent: "remove",
        action: { kind: "click" },
        target: {
          semantic: { role: "button", purpose: "remove" },
          locatorCandidates: [],
        },
        expectedSideEffect: "L-WRITE",
        observedNode: remove.id,
      });
      expect(removeResult.status).toBe("DENIED");
    }

    const checkout = flatten((await session.observe()).snapshot).find((n) =>
      n.role === "button" && /checkout/i.test(n.accessibleName ?? ""));
    expect(checkout?.id).toBeDefined();
    const checkoutResult = await session.performAction({
      intent: "checkout",
      action: { kind: "click" },
      target: {
        semantic: { role: "button", purpose: "checkout" },
        locatorCandidates: [],
      },
      expectedSideEffect: "L-WRITE",
      observedNode: checkout?.id,
    });
    expect(checkoutResult.status).toBe("DENIED");
    await session.close();
  });

  it("accepts a compact proposal and still accepts a legacy proposal", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "rift-obs-compact-"));
    const session = sauceSession(stateDir);
    let compactNode = "";
    const provider: LlmProvider = {
      providerId: "fake", modelId: "fake-1",
      async complete(request: ProviderRequest) {
        const last = request.messages[request.messages.length - 1]?.content ?? "";
        const parsed = JSON.parse(last) as { observation?: Observation };
        if (!compactNode && parsed.observation) {
          compactNode = findNode(parsed.observation, (n) =>
            n.role === "button"
            && n.accessibleName === "View details for Sauce Labs Backpack"
            && (n.children ?? []).some((c) => c.role === "img")).id ?? "";
          const structured = {
            status: "action", node: compactNode, kind: "click",
            gapCompleted: true,
          };
          return {
            content: JSON.stringify(structured), structured,
            usage: { inputTokens: 10, outputTokens: 5 },
            provider: "fake", model: "fake-1", finishReason: "stop",
          };
        }
        const structured = { status: "done", gap: "product.view" };
        return {
          content: JSON.stringify(structured), structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake", model: "fake-1", finishReason: "stop",
        };
      },
    };
    const compact = await runExploration({
      provider, session, context: CONTEXT,
      intent: "Open Sauce Labs Backpack",
      gaps: ["product.view"],
      availableAssertionContracts: ["product.viewed"],
    });
    expect(compact.status).toBe("completed");
    expect(
      (compact.draftSteps[0]?.resolvedLocator
        ?? compact.draftSteps[0]?.locatorCandidates[0]),
    ).toBeDefined();
    expect(JSON.stringify(compact.draftSteps)).not.toMatch(/"n\d+"/);
    expect(compact.draftSteps[0]?.assertionContracts).toContain("product.viewed");

    const legacyDir = mkdtempSync(join(tmpdir(), "rift-obs-legacy-"));
    const legacySession = sauceSession(legacyDir);
    const legacyProvider: LlmProvider = {
      providerId: "fake", modelId: "fake-1",
      async complete() {
        const structured = {
          status: "action",
          gap: "product.view",
          gapCompleted: true,
          step: { stepKey: "product.open_backpack", assertionContracts: ["product.viewed"] },
          action: {
            intent: "open backpack",
            action: { kind: "click" },
            target: {
              scope: { app: "saucedemo" },
              semantic: {
                role: "button", accessible_name: "Open Menu", purpose: "open menu",
              },
              locatorCandidates: [{
                strategy: "role_name", role: "button", name: "Open Menu", exact: true,
              }],
            },
            expectedSideEffect: "L-READ",
          },
        };
        return {
          content: JSON.stringify(structured), structured,
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake", model: "fake-1", finishReason: "stop",
        };
      },
    };
    const legacy = await runExploration({
      provider: legacyProvider, session: legacySession, context: CONTEXT,
      intent: "Open menu",
      gaps: ["product.view"],
      availableAssertionContracts: ["product.viewed"],
    });
    expect(legacy.draftSteps.length).toBeGreaterThan(0);
  });
});
