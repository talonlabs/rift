// Shared helpers for the real-web E2E demo harness. Kept separate so
// unit tests can check config defaults, report schema, and Markdown
// without launching Chrome or calling a provider.

export const DEFAULT_LLM_BASE_URL = "https://developer.amd.com.cn/radeon/api/v1";
export const DEFAULT_LLM_MODEL = "DeepSeek-V4.1-Flash";

export function resolveDemoLlmConfig(env = process.env) {
  const apiKey = String(env.RIFT_LLM_API_KEY || env.AMD_RADEON_API_KEY || "");
  const baseUrl = String(
    env.RIFT_LLM_BASE_URL || env.OPENAI_BASE_URL || DEFAULT_LLM_BASE_URL,
  );
  const model = String(env.RIFT_LLM_MODEL || DEFAULT_LLM_MODEL);
  return {
    apiKey,
    baseUrl,
    model,
    hasKey: apiKey.length > 0,
  };
}

export function buildRealDemoReport(input) {
  const regressions = input.regressions ?? [];
  const consecutivePasses = regressions.filter((run) => run.passed).length;
  const regressionLatency = regressions.reduce(
    (sum, run) => sum + (run.latencyMs ?? 0), 0);
  return {
    schemaVersion: "1",
    kind: "rift-real-web-demo",
    mode: input.mode,
    target: input.target,
    scenario: input.scenario,
    candidateId: input.candidateId,
    candidateHash: input.candidateHash,
    exploration: {
      tokens: input.exploration.tokens,
      latencyMs: input.exploration.latencyMs,
      llmCalls: input.exploration.llmCalls,
      status: input.exploration.status,
    },
    verification: {
      gates: input.verification.gates,
      llmCalls: input.verification.llmCalls ?? 0,
    },
    regressions,
    regression: {
      consecutivePasses,
      requested: regressions.length,
      latencyMs: regressionLatency,
      llmCalls: regressions.reduce((sum, run) => sum + (run.llmCalls ?? 0), 0),
    },
  };
}

export function validateRealDemoReport(report) {
  const errors = [];
  if (!report || typeof report !== "object") {
    return { ok: false, errors: ["report must be an object"] };
  }
  if (report.kind !== "rift-real-web-demo") errors.push("kind");
  if (report.schemaVersion !== "1") errors.push("schemaVersion");
  if (!report.candidateId) errors.push("candidateId");
  if (!report.candidateHash || String(report.candidateHash).length < 16) {
    errors.push("candidateHash");
  }
  if (!report.exploration || typeof report.exploration.tokens !== "number") {
    errors.push("exploration.tokens");
  }
  if (!report.exploration || typeof report.exploration.latencyMs !== "number") {
    errors.push("exploration.latencyMs");
  }
  if (report.verification?.llmCalls !== 0) {
    errors.push("verification.llmCalls");
  }
  if (report.regression?.llmCalls !== 0) {
    errors.push("regression.llmCalls");
  }
  if (!Array.isArray(report.regressions)
    || report.regressions.some((run) => run.llmCalls !== 0)) {
    errors.push("regressions.llmCalls");
  }
  return { ok: errors.length === 0, errors };
}

export function explorationLlmCallsFromCandidate(candidate) {
  const used = candidate?.exploration?.used;
  const calls = used?.provider_calls ?? used?.providerCalls ?? candidate?.exploration?.llmCalls;
  return typeof calls === "number" && Number.isFinite(calls) ? calls : 0;
}

export function checkoutFlowReachedPastProducts(candidate) {
  const steps = candidate?.recipe?.steps;
  if (!Array.isArray(steps) || steps.length < 2) return false;
  const blob = JSON.stringify(steps).toLowerCase();
  return blob.includes("cart") && blob.includes("checkout");
}

export function realModeCostFailures(report) {
  const errors = [];
  if (!report?.exploration || !(report.exploration.llmCalls > 0)) {
    errors.push("exploration.llmCalls");
  }
  if (report?.regression?.llmCalls !== 0) {
    errors.push("regression.llmCalls");
  }
  return errors;
}

export function renderRealDemoMarkdown(report) {
  const lines = [
    "# RIFT real-web demo report",
    "",
    `- Mode: ${report.mode}`,
    `- Target: ${report.target}`,
    `- Scenario: ${report.scenario}`,
    `- Candidate: ${report.candidateId}`,
    `- Candidate hash: ${report.candidateHash}`,
    "",
    "## Exploration (LLM)",
    "",
    `- Status: ${report.exploration.status}`,
    `- Tokens: ${report.exploration.tokens}`,
    `- Latency ms: ${report.exploration.latencyMs}`,
    `- llmCalls: ${report.exploration.llmCalls}`,
    "",
    "## Verification",
    "",
    `- llmCalls: ${report.verification.llmCalls}`,
    `- Gates: ${JSON.stringify(report.verification.gates)}`,
    "",
    "## Zero-LLM regression",
    "",
    `- Consecutive passes: ${report.regression.consecutivePasses}/${report.regression.requested}`,
    `- Latency ms: ${report.regression.latencyMs}`,
    `- llmCalls: ${report.regression.llmCalls}`,
    "",
    "Exploration spends tokens and wall time to propose a candidate.",
    "After hash confirmation and G1–G6, regression reruns with llmCalls: 0.",
    "",
  ];
  return `${lines.join("\n")}\n`;
}
