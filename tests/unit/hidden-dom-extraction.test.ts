import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutionPlan, LocatorCandidate, PlanStep } from "../../packages/contracts/src/index.js";
import { AgentBrowserWebAdapter } from "../../packages/runner-web/src/index.js";
import { AgentBrowserExplorationSession } from "../../packages/explorer/src/index.js";

const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");
const COMPLETE_EXTRACT: Record<string, LocatorCandidate> = {
  order_status: { strategy: "adapter_native", value: ".complete-header" },
};

function checkoutEnv(stateDir: string, page = "inventory"): Record<string, string> {
  return {
    FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
    FAKE_AGENT_BROWSER_CATALOG_CHECKOUT: "1",
    FAKE_AGENT_BROWSER_CATALOG_CHECKOUT_PAGE: page,
  };
}

function fakeBrowserRunner(dir: string, page = "inventory") {
  return async (args: string[]) => {
    try {
      const stdout = execFileSync("node", [FAKE, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...checkoutEnv(dir, page) },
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

function step(partial: Partial<PlanStep> & { step_key: string }): PlanStep {
  return {
    index: 0, capabilityId: "checkout.complete", recipeId: "checkout.complete.web",
    recipeVersion: "1.0.0", scope: { app: "catalog-checkout" },
    semantic: { role: "heading", purpose: "extract" },
    locator_candidates: [], action: { kind: "click" },
    assertions: [{ kind: "step_visible" }], dependsOn: [], ...partial,
  };
}

function extractPlan(): ExecutionPlan {
  return {
    scenarioId: "checkout.happy_path", platform: "web",
    capabilities: ["checkout.complete"], assertions: ["order.completed"],
    steps: [
      step({
        step_key: "checkout.open_inventory",
        action: { kind: "open", path: "/" },
        semantic: { role: "heading", accessible_name: "Products", purpose: "open" },
        locator_candidates: [{
          strategy: "role_name", role: "heading", name: "Products", exact: true,
        }],
      }),
      step({
        step_key: "checkout.read_complete_header",
        action: { kind: "assert", extract: COMPLETE_EXTRACT },
        semantic: {
          role: "heading", accessible_name: "Thank you for your order!",
          purpose: "read thank-you heading",
        },
        locator_candidates: [{
          strategy: "adapter_native", value: ".complete-header",
        }],
      }),
    ].map((s, i) => ({ ...s, index: i, dependsOn: i ? [i - 1] : [] })),
    requiredCapabilities: ["semantic_locator", "screenshot"],
    provenance: {
      scenario_hash: "sha256:x", recipe_versions: [],
      compiler_version: "0.1.0", adapter_version: "0.1.0",
      environment_profile_hash: "sha256:y", generated_at: "2026-12-30T00:00:00Z",
    },
  };
}

describe("hidden DOM extraction fails closed", () => {
  it("runner-web treats a hidden .complete-header as not_found on the Products page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-hidden-extract-"));
    const adapter = new AgentBrowserWebAdapter({
      binary: FAKE, locateTimeoutMs: 400, env: checkoutEnv(dir, "inventory"),
    });
    const ctx = {
      runId: "hidden-complete", environment: "local",
      baseUrl: "http://127.0.0.1:4176/",
    };
    await adapter.initialize(ctx);
    const result = await adapter.execute(extractPlan(), ctx);
    await adapter.cleanup(ctx);
    expect(result.status).toBe("FAILED");
    expect(result.error?.code).toBe("EXTRACT_NOT_FOUND");
    expect(result.fields?.order_status).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("Thank you for your order!");
  }, 30_000);

  it("runner-web reads .complete-header only after the complete page is visible", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-visible-extract-"));
    const adapter = new AgentBrowserWebAdapter({
      binary: FAKE, locateTimeoutMs: 400, env: checkoutEnv(dir, "complete"),
    });
    const ctx = {
      runId: "visible-complete", environment: "local",
      baseUrl: "http://127.0.0.1:4176/",
    };
    await adapter.initialize(ctx);
    const plan = extractPlan();
    const open = plan.steps[0];
    if (!open) throw new Error("missing open step");
    plan.steps[0] = {
      ...open,
      semantic: {
        role: "heading", accessible_name: "Checkout: Complete!", purpose: "open",
      },
      locator_candidates: [{
        strategy: "role_name", role: "heading",
        name: "Checkout: Complete!", exact: true,
      }],
    };
    const result = await adapter.execute(plan, ctx);
    await adapter.cleanup(ctx);
    expect(result.status, JSON.stringify(result.steps)).toBe("PASSED");
    expect(result.fields).toMatchObject({
      order_status: "Thank you for your order!",
    });
  }, 30_000);

  it("explorer extractEvidence omits hidden .complete-header text until it is visible", async () => {
    const hiddenDir = mkdtempSync(join(tmpdir(), "rift-hidden-explore-"));
    const hidden = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(hiddenDir, "inventory"),
      allowedOrigins: ["http://127.0.0.1:4176"],
    });
    await hidden.start({
      explorationId: "exp-hidden-complete",
      scenarioId: "checkout.happy_path",
      environment: "local",
      baseUrl: "http://127.0.0.1:4176/",
      scenarioAuthorization: "L-WRITE",
      budget: { tokens: 1000, steps: 5, wallClockMs: 30_000 },
    });
    expect(await hidden.extractEvidence(COMPLETE_EXTRACT)).toEqual({});
    await hidden.close();

    const visibleDir = mkdtempSync(join(tmpdir(), "rift-visible-explore-"));
    const visible = new AgentBrowserExplorationSession({
      runCommand: fakeBrowserRunner(visibleDir, "complete"),
      allowedOrigins: ["http://127.0.0.1:4176"],
    });
    await visible.start({
      explorationId: "exp-visible-complete",
      scenarioId: "checkout.happy_path",
      environment: "local",
      baseUrl: "http://127.0.0.1:4176/",
      scenarioAuthorization: "L-WRITE",
      budget: { tokens: 1000, steps: 5, wallClockMs: 30_000 },
    });
    expect(await visible.extractEvidence(COMPLETE_EXTRACT)).toEqual({
      order_status: "Thank you for your order!",
    });
    await visible.close();
  }, 30_000);

  it("counts only visible matches when hidden duplicates share a selector", async () => {
    const session = new AgentBrowserExplorationSession({
      allowedOrigins: ["http://127.0.0.1:4176"],
      runCommand: async (args) => {
        const json = (data: unknown) => ({
          code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "",
        });
        if (args.includes("get") && args.includes("url")) {
          return json({ url: "http://127.0.0.1:4176/" });
        }
        if (args.includes("snapshot")) {
          return json({ refs: {}, snapshot: "- heading \"Products\"" });
        }
        if (args.includes("get") && args.includes("count")) {
          return json({ count: 2 });
        }
        if (args.includes("is") && args.includes("visible")) {
          return json({ visible: false });
        }
        if (args.includes("eval")) {
          return json({
            result: {
              riftVisibleExtract: true,
              domCount: 2,
              visibleCount: 1,
              text: "Thank you for your order!",
            },
          });
        }
        if (args.includes("get") && args.includes("text")) {
          return json({ text: "hidden decoy thank-you" });
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    await session.start({
      explorationId: "exp-visible-unique",
      scenarioId: "checkout.happy_path",
      environment: "local",
      baseUrl: "http://127.0.0.1:4176/",
      scenarioAuthorization: "L-WRITE",
      budget: { tokens: 1000, steps: 5, wallClockMs: 30_000 },
    });
    expect(await session.extractEvidence(COMPLETE_EXTRACT)).toEqual({
      order_status: "Thank you for your order!",
    });
    await session.close();
  });
});
