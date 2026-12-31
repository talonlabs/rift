import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  buildRealDemoReport,
  renderRealDemoMarkdown,
  resolveDemoLlmConfig,
  validateRealDemoReport,
  explorationLlmCallsFromCandidate,
  checkoutFlowReachedPastProducts,
  realModeCostFailures,
} from "../../scripts/demo-real-web-lib.mjs";

describe("catalog-checkout fixture", () => {
  it("repeats Add to cart on product cards and has no data-testid", () => {
    const html = readFileSync(
      resolve("tests/fixtures/catalog-checkout/index.html"), "utf8");
    const app = readFileSync(
      resolve("tests/fixtures/catalog-checkout/app.js"), "utf8");
    expect(html).not.toMatch(/\sdata-testid=/);
    expect(app).toContain("Add to cart");
    expect(app).toContain("Sauce Labs Backpack");
    expect(html).toContain("Thank you for your order!");
    expect(html).toContain("complete-header");
  });
});

describe("real-web demo LLM config", () => {
  it("defaults to the AMD Radeon OpenAI-compatible endpoint and model when a key is present", () => {
    const config = resolveDemoLlmConfig({
      AMD_RADEON_API_KEY: "amd-test-key",
    });
    expect(config.baseUrl).toBe(DEFAULT_LLM_BASE_URL);
    expect(config.baseUrl).toBe("https://developer.amd.com.cn/radeon/api/v1");
    expect(config.model).toBe(DEFAULT_LLM_MODEL);
    expect(config.model).toBe("DeepSeek-V4.1-Flash");
    expect(config.hasKey).toBe(true);
    expect(config.apiKey).toBe("amd-test-key");
  });

  it("prefers RIFT_LLM_* overrides and never invents a key", () => {
    const missing = resolveDemoLlmConfig({});
    expect(missing.hasKey).toBe(false);
    expect(missing.apiKey).toBe("");

    const overridden = resolveDemoLlmConfig({
      RIFT_LLM_API_KEY: "rift-key",
      AMD_RADEON_API_KEY: "amd-key",
      RIFT_LLM_BASE_URL: "https://llm.example.test/v1",
      RIFT_LLM_MODEL: "custom-model",
    });
    expect(overridden.apiKey).toBe("rift-key");
    expect(overridden.baseUrl).toBe("https://llm.example.test/v1");
    expect(overridden.model).toBe("custom-model");
  });
});

describe("real-web demo report schema", () => {
  const report = buildRealDemoReport({
    mode: "real",
    target: "http://127.0.0.1:4176/",
    scenario: "checkout.happy_path",
    candidateId: "checkout-complete-explore-exp-1",
    candidateHash: "b".repeat(64),
    exploration: {
      tokens: 4200,
      latencyMs: 18000,
      llmCalls: 6,
      status: "completed",
    },
    verification: {
      gates: { G1: "PASS", G2: "PASS", G4: "PASS", G6: "PASS" },
      llmCalls: 0,
    },
    regressions: [
      { runId: "real-demo-regression-1", passed: true, latencyMs: 900, llmCalls: 0 },
      { runId: "real-demo-regression-2", passed: true, latencyMs: 880, llmCalls: 0 },
      { runId: "real-demo-regression-3", passed: true, latencyMs: 910, llmCalls: 0 },
    ],
  });

  it("emits a structured report contrasting exploration cost with zero-LLM regression", () => {
    expect(validateRealDemoReport(report).ok).toBe(true);
    expect(report.exploration.tokens).toBe(4200);
    expect(report.exploration.llmCalls).toBe(6);
    expect(report.regressions.every((run: { llmCalls: number }) => run.llmCalls === 0))
      .toBe(true);
    expect(report.regression.llmCalls).toBe(0);
    expect(report.regression.consecutivePasses).toBe(3);
    expect(report.verification.llmCalls).toBe(0);
  });

  it("rejects a report that claims regression LLM calls or a missing candidate hash", () => {
    const leaked = {
      ...report,
      regression: { ...report.regression, llmCalls: 2 },
    };
    expect(validateRealDemoReport(leaked).ok).toBe(false);

    const noHash = { ...report, candidateHash: "" };
    expect(validateRealDemoReport(noHash).ok).toBe(false);
  });

  it("renders a Markdown summary that contrasts exploration tokens/latency with regression llmCalls 0", () => {
    const markdown = renderRealDemoMarkdown(report);
    expect(markdown).toContain("4200");
    expect(markdown).toContain("18000");
    expect(markdown).toMatch(/llmCalls:\s*0/);
    expect(markdown).toMatch(/exploration/i);
    expect(markdown).toMatch(/regression/i);
    expect(markdown).toContain(report.candidateHash);
  });
});

describe("real-web demo exploration cost and checkout flow", () => {
  it("reads llmCalls from candidate exploration.used.provider_calls", () => {
    expect(explorationLlmCallsFromCandidate({
      exploration: { used: { tokens: 6246, steps: 8, wall_clock_ms: 12000, provider_calls: 2 } },
    })).toBe(2);
    expect(explorationLlmCallsFromCandidate({
      exploration: { used: { tokens: 6246, steps: 8, wall_clock_ms: 12000 } },
    })).toBe(0);
  });

  it("rejects a one-step premature Products-page exit and accepts cart/checkout steps", () => {
    expect(checkoutFlowReachedPastProducts({
      recipe: {
        steps: [{
          semantic: { accessible_name: "Add to cart" },
          intent: "Add Sauce Labs Backpack to the cart",
        }],
      },
    })).toBe(false);
    expect(checkoutFlowReachedPastProducts({
      recipe: {
        steps: [
          { semantic: { accessible_name: "Add to cart" } },
          { semantic: { accessible_name: "Cart" } },
          { semantic: { accessible_name: "Checkout" } },
          { semantic: { accessible_name: "Finish" } },
        ],
      },
    })).toBe(true);
  });

  it("fails closed in real mode when exploration llmCalls is 0 or regression llmCalls is not 0", () => {
    expect(realModeCostFailures({
      exploration: { llmCalls: 0 },
      regression: { llmCalls: 0 },
    }).length).toBeGreaterThan(0);
    expect(realModeCostFailures({
      exploration: { llmCalls: 2 },
      regression: { llmCalls: 1 },
    }).length).toBeGreaterThan(0);
    expect(realModeCostFailures({
      exploration: { llmCalls: 2 },
      regression: { llmCalls: 0 },
    })).toEqual([]);
  });
});
