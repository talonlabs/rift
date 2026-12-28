import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateAssertion } from "../../packages/assertion/src/index.js";
import type {
  AssertionContract, ExecutionPlan, LocatorCandidate, PlanStep,
} from "../../packages/contracts/src/index.js";
import { AgentBrowserWebAdapter } from "../../packages/runner-web/src/index.js";

const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");
const OVERLAY = resolve("examples/saucedemo/unguided/product.view_flow.yaml");

function saucePlan(extract: Record<string, LocatorCandidate>): ExecutionPlan {
  const steps: PlanStep[] = [
    {
      index: 0, step_key: "product.open_inventory",
      capabilityId: "product.view", recipeId: "product.view.web",
      recipeVersion: "0.1.0", platform: "web", adapter: "web.agent-browser",
      scope: { app: "saucedemo" },
      semantic: { role: "heading", accessible_name: "Products", purpose: "open inventory" },
      locator_candidates: [{ strategy: "role_name", role: "heading", name: "Products", exact: true }],
      action: { kind: "open", path: "/" },
      assertions: [], dependsOn: [],
    },
    {
      index: 1, step_key: "product.open_backpack",
      capabilityId: "product.view", recipeId: "product.view.web",
      recipeVersion: "0.1.0", platform: "web", adapter: "web.agent-browser",
      scope: { app: "saucedemo" },
      semantic: {
        role: "button",
        accessible_name: "View details for Sauce Labs Backpack",
        purpose: "open product",
      },
      locator_candidates: [{
        strategy: "role_name", role: "button",
        name: "View details for Sauce Labs Backpack", exact: true,
        discriminator: { role: "text", name: "Sauce Labs Backpack" },
      }],
      action: { kind: "click", extract },
      assertions: [], dependsOn: [0],
    },
  ];
  return {
    scenarioId: "product.view_flow", platform: "web",
    capabilities: ["product.view"], assertions: ["product.viewed"],
    steps, requiredCapabilities: ["semantic_locator", "screenshot"],
    provenance: {
      scenario_hash: "test",
      recipe_versions: [{ id: "product.view.web", version: "0.1.0" }],
      compiler_version: "0.1.0", adapter_version: "0.1.0",
      environment_profile_hash: "test",
      generated_at: "2026-12-28T00:00:00.000Z",
    },
  };
}

const OVERLAY_EXTRACT: Record<string, LocatorCandidate> = {
  product_name: { strategy: "adapter_native", value: ".inventory_details_name" },
  product_price: { strategy: "adapter_native", value: ".inventory_details_price" },
};

function productViewedContract(): AssertionContract {
  return {
    id: "product.viewed",
    kind: "business_state",
    expected: {
      entity: "product",
      fields: { product_name: "Sauce Labs Backpack", product_price: "$29.99" },
    },
    evidence: { required: ["product_name", "product_price"] },
    failure_policy: { on_missing_evidence: "fail" },
  };
}

function overlayExtractDeclarations(): Record<string, LocatorCandidate> {
  const text = readFileSync(OVERLAY, "utf8");
  expect(text).toContain("strategy: adapter_native");
  expect(text).toContain('value: ".inventory_details_name"');
  expect(text).toContain('value: ".inventory_details_price"');
  return OVERLAY_EXTRACT;
}

async function extractFromFixture(
  extraEnv: Record<string, string> = {},
): Promise<{
  result: Awaited<ReturnType<AgentBrowserWebAdapter["execute"]>>;
  extract: Record<string, LocatorCandidate>;
}> {
  const extract = overlayExtractDeclarations();
  const stateDir = mkdtempSync(join(tmpdir(), "rift-sauce-extract-"));
  const adapter = new AgentBrowserWebAdapter({
    binary: FAKE, locateTimeoutMs: 800,
    env: {
      FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
      FAKE_AGENT_BROWSER_SAUCEDEMO: "1",
      ...extraEnv,
    },
  });
  const ctx = {
    runId: "sauce-overlay-extract", environment: "local",
    baseUrl: "https://www.saucedemo.com/",
  };
  await adapter.initialize(ctx);
  const result = await adapter.execute(saucePlan(extract), ctx);
  await adapter.cleanup(ctx);
  return { result, extract };
}

describe("Sauce Demo overlay extraction (fake-tested local fixture)", () => {
  it("unchanged adapter_native declarations read name and price and pass product.viewed", async () => {
    const { result, extract } = await extractFromFixture();
    expect(extract.product_name).toEqual({
      strategy: "adapter_native", value: ".inventory_details_name",
    });
    expect(extract.product_price).toEqual({
      strategy: "adapter_native", value: ".inventory_details_price",
    });
    expect(result.status, JSON.stringify(result.steps)).toBe("PASSED");
    expect(result.fields).toMatchObject({
      product_name: "Sauce Labs Backpack",
      product_price: "$29.99",
    });
    const assertion = evaluateAssertion(productViewedContract(), {
      fields: result.fields ?? {},
    });
    expect(assertion.status, assertion.message).toBe("PASSED");
  });

  it("a wrong extracted product name still fails product.viewed", async () => {
    const { result } = await extractFromFixture({
      FAKE_AGENT_BROWSER_SAUCE_NAME_BACKPACK: "Sauce Labs Bike Light",
    });
    expect(result.status, JSON.stringify(result.steps)).toBe("PASSED");
    expect(result.fields?.product_name).toBe("Sauce Labs Bike Light");
    const assertion = evaluateAssertion(productViewedContract(), {
      fields: result.fields ?? {},
    });
    expect(assertion.status).toBe("FAILED");
    expect(assertion.message).toContain('field product_name: expected "Sauce Labs Backpack"');
  });

  it("a wrong extracted product price still fails product.viewed", async () => {
    const { result } = await extractFromFixture({
      FAKE_AGENT_BROWSER_SAUCE_PRICE_BACKPACK: "$9.99",
    });
    expect(result.status, JSON.stringify(result.steps)).toBe("PASSED");
    expect(result.fields?.product_price).toBe("$9.99");
    const assertion = evaluateAssertion(productViewedContract(), {
      fields: result.fields ?? {},
    });
    expect(assertion.status).toBe("FAILED");
    expect(assertion.message).toContain('field product_price: expected "$29.99"');
  });
});
