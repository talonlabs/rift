import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutionPlan, LocatorCandidate } from "../../packages/contracts/src/index.js";
import {
  AgentBrowserExplorationSession,
  type ExploreContext,
  type Observation,
  type SemanticNode,
} from "../../packages/explorer/src/index.js";
import { AgentBrowserWebAdapter } from "../../packages/runner-web/src/index.js";

const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");

const CONTEXT: ExploreContext = {
  explorationId: "exp-sauce-replay",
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

function runner(stateDir: string, extraEnv: Record<string, string> = {}) {
  const env = {
    ...process.env,
    FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
    FAKE_AGENT_BROWSER_SAUCEDEMO: "1",
    RIFT_AGENT_BROWSER_BIN: FAKE,
    RIFT_LOCATE_TIMEOUT_MS: "800",
    ...extraEnv,
  };
  return {
    env,
    session: new AgentBrowserExplorationSession({
      env,
      runCommand: async (args) => {
        try {
          const stdout = execFileSync(FAKE, args, { encoding: "utf8", env });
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
      },
    }),
  };
}

function findBackpack(
  observation: Observation, kind: "img" | "title",
): SemanticNode {
  const hit = flatten(observation.snapshot).find((n) =>
    n.role === "button"
    && n.accessibleName === "View details for Sauce Labs Backpack"
    && (kind === "img"
      ? (n.children ?? []).some((c) => c.role === "img")
      : (n.children ?? []).some((c) => c.role !== "img"
        && (c.accessibleName ?? "") === "Sauce Labs Backpack")));
  if (!hit?.id) throw new Error(`missing ${kind} node`);
  return hit;
}

async function synthesizeBySelecting(
  kind: "img" | "title",
): Promise<LocatorCandidate> {
  const stateDir = mkdtempSync(join(tmpdir(), `rift-sauce-syn-${kind}-`));
  const { session } = runner(stateDir);
  await session.start(CONTEXT);
  const observation = await session.observe();
  const node = findBackpack(observation, kind);
  const result = await session.performAction({
    intent: "open backpack",
    action: { kind: "click" },
    target: {
      semantic: { role: "button", purpose: "open product" },
      locatorCandidates: [],
    },
    expectedSideEffect: "L-READ",
    observedNode: node.id,
  });
  await session.close();
  expect(result.status).toBe("EXECUTED");
  if (!result.resolvedLocator) throw new Error("missing resolved locator");
  return result.resolvedLocator;
}

function planFor(locator: LocatorCandidate): ExecutionPlan {
  return {
    scenarioId: "product.view_flow",
    platform: "web",
    capabilities: ["product.view"],
    assertions: [],
    requiredCapabilities: [],
    steps: [{
      index: 0,
      step_key: "product.open_inventory",
      capabilityId: "product.view",
      recipeId: "product.view.web",
      recipeVersion: "0.1.0",
      platform: "web",
      adapter: "web.agent-browser",
      scope: { app: "saucedemo" },
      semantic: { role: "heading", accessible_name: "Products", purpose: "open inventory" },
      locator_candidates: [{ strategy: "role_name", role: "heading", name: "Products", exact: true }],
      action: { kind: "open", path: "/" },
      assertions: [],
      dependsOn: [],
    }, {
      index: 1,
      step_key: "product.open_backpack",
      capabilityId: "product.view",
      recipeId: "product.view.web",
      recipeVersion: "0.1.0",
      platform: "web",
      adapter: "web.agent-browser",
      scope: { app: "saucedemo" },
      semantic: {
        role: "button",
        accessible_name: "View details for Sauce Labs Backpack",
        purpose: "open product",
      },
      locator_candidates: [locator],
      action: { kind: "click" },
      assertions: [],
      dependsOn: [0],
    }],
    provenance: {
      scenario_hash: "test",
      recipe_versions: [{ id: "product.view.web", version: "0.1.0" }],
      compiler_version: "0.1.0",
      adapter_version: "0.1.0",
      environment_profile_hash: "test",
      generated_at: "2026-12-28T00:00:00.000Z",
    },
  };
}

describe("Sauce Demo observed-node replay (fake-tested)", () => {
  it.each(["img", "title"] as const)(
    "reordering products and changing the price still opens Sauce Labs Backpack via the %s locator",
    async (kind) => {
      const locator = await synthesizeBySelecting(kind);
      const stateDir = mkdtempSync(join(tmpdir(), `rift-sauce-replay-${kind}-`));
      const env = {
        ...process.env,
        FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
        FAKE_AGENT_BROWSER_SAUCEDEMO: "1",
        FAKE_AGENT_BROWSER_SAUCE_ORDER: "bike,backpack,fleece",
        FAKE_AGENT_BROWSER_SAUCE_PRICE_BACKPACK: "$19.99",
        RIFT_AGENT_BROWSER_BIN: FAKE,
        RIFT_LOCATE_TIMEOUT_MS: "800",
      };
      const adapter = new AgentBrowserWebAdapter({
        binary: FAKE,
        env,
        locateTimeoutMs: 800,
      });
      await adapter.initialize({
        runId: `sauce-replay-${kind}`,
        environment: "local",
        baseUrl: "https://www.saucedemo.com/",
      });
      const ctx = {
        runId: `sauce-replay-${kind}`,
        environment: "local",
        baseUrl: "https://www.saucedemo.com/",
      };
      const result = await adapter.execute(planFor(locator), ctx);
      expect(result.status, JSON.stringify(result.steps)).toBe("PASSED");
      expect(result.url ?? "").toMatch(/inventory-item|backpack/i);
      await adapter.cleanup(ctx);
    },
  );
});
