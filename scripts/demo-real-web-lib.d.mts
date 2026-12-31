export const DEFAULT_LLM_BASE_URL: string;
export const DEFAULT_LLM_MODEL: string;

export function resolveDemoLlmConfig(env?: Record<string, string | undefined>): {
  apiKey: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
};

export function buildRealDemoReport(input: {
  mode: string;
  target: string;
  scenario: string;
  candidateId: string;
  candidateHash: string;
  exploration: {
    tokens: number;
    latencyMs: number;
    llmCalls: number;
    status: string;
  };
  verification: {
    gates: Record<string, string>;
    llmCalls?: number;
  };
  regressions: Array<{
    runId: string;
    passed: boolean;
    latencyMs: number;
    llmCalls: number;
  }>;
}): {
  schemaVersion: string;
  kind: string;
  mode: string;
  target: string;
  scenario: string;
  candidateId: string;
  candidateHash: string;
  exploration: {
    tokens: number;
    latencyMs: number;
    llmCalls: number;
    status: string;
  };
  verification: {
    gates: Record<string, string>;
    llmCalls: number;
  };
  regressions: Array<{
    runId: string;
    passed: boolean;
    latencyMs: number;
    llmCalls: number;
  }>;
  regression: {
    consecutivePasses: number;
    requested: number;
    latencyMs: number;
    llmCalls: number;
  };
};

export function validateRealDemoReport(report: unknown): {
  ok: boolean;
  errors: string[];
};

export function explorationLlmCallsFromCandidate(candidate: unknown): number;

export function checkoutFlowReachedPastProducts(candidate: unknown): boolean;

export function realModeCostFailures(report: {
  exploration?: { llmCalls?: number };
  regression?: { llmCalls?: number };
}): string[];

export function renderRealDemoMarkdown(report: {
  mode: string;
  target: string;
  scenario: string;
  candidateId: string;
  candidateHash: string;
  exploration: {
    tokens: number;
    latencyMs: number;
    llmCalls: number;
    status: string;
  };
  verification: {
    gates: Record<string, string>;
    llmCalls: number;
  };
  regression: {
    consecutivePasses: number;
    requested: number;
    latencyMs: number;
    llmCalls: number;
  };
}): string;
