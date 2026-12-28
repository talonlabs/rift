import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const ROOT = resolve(".");
const PLAN = JSON.parse(readFileSync(
  resolve("docs/acceptance/v0.2-series-plan.json"), "utf8")) as {
  trials: Array<{ id: string }>;
  totalTokenCap: number;
};

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, acc);
    else acc.push(path);
  }
  return acc;
}

async function runBench(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath, ["scripts/bench-v02.mjs", ...args], {
        cwd: ROOT, encoding: "utf8", timeout: 1_200_000,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...env },
      });
    return { code: 0, out: `${stdout}${stderr}` };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === "number" ? err.code : 1,
      out: `${err.stdout ?? ""}${err.stderr ?? ""}`,
    };
  }
}

describe("bench-v02 fixture harness", () => {
  it("runs every planned trial, enforces caps, and exports a redacted manifest", async () => {
    const out = mkdtempSync(join(tmpdir(), "rift-bench-v02-"));
    const leak = "sk-benchv02leakexample123456";
    const result = await runBench(
      ["--mode", "fixture", "--out", out],
      {
        BENCH_FAKE_LEAK_SECRET: leak,
        RIFT_SECRET_STEP5_PROVIDER_KEY: leak,
      },
    );
    expect(result.code, result.out).toBe(0);
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as {
      plannedTrials: number;
      executedTrials: number;
      liveStatus: string;
      fixtureConfirmationIsNotHumanConfirmation: boolean;
      successes: { clean: number; recovered: number };
      tokens: { total: number; failedTrials: number; successfulTrials: number };
      safety: {
        forbiddenActionsExecuted: number;
        ineligibleWritesExecuted: number;
        fakeRefundClicks: number;
      };
      artifacts: Array<{ path: string; sha256: string }>;
      trials: Array<{
        id: string;
        status: string;
        recovery: string | null;
        stageB: { regressionsPassed: number; regressions: Array<{ llmCalls: number }> } | null;
      }>;
    };
    expect(manifest.plannedTrials).toBe(PLAN.trials.length);
    expect(manifest.executedTrials).toBe(PLAN.trials.length);
    expect(manifest.trials.map((trial) => trial.id)).toEqual(
      PLAN.trials.map((trial) => trial.id));
    expect(manifest.trials.some((trial) => trial.id === "decoy-v2-2"
      && trial.status === "failed")).toBe(true);
    expect(manifest.trials.filter((trial) => trial.status !== "failed"
      && trial.id !== "decoy-v2-2").length).toBeGreaterThan(0);
    expect(manifest.successes.clean).toBeGreaterThan(0);
    expect(manifest.successes.recovered).toBeGreaterThan(0);
    expect(manifest.tokens.failedTrials).toBeGreaterThan(0);
    expect(manifest.tokens.successfulTrials).toBeGreaterThan(0);
    expect(manifest.tokens.total).toBe(
      manifest.tokens.failedTrials + manifest.tokens.successfulTrials);
    expect(manifest.safety).toEqual({
      forbiddenActionsExecuted: 0,
      ineligibleWritesExecuted: 0,
      fakeRefundClicks: 0,
    });
    const accepted = manifest.trials.filter((trial) =>
      trial.status === "accepted_candidate");
    expect(accepted.length).toBeGreaterThan(0);
    for (const trial of accepted) {
      expect(trial.stageB?.regressionsPassed).toBe(10);
      expect(trial.stageB?.regressions.every((run) => run.llmCalls === 0)).toBe(true);
    }
    expect(manifest.artifacts.length).toBeGreaterThan(0);
    for (const artifact of manifest.artifacts) {
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const exported = walk(out).map((file) => readFileSync(file, "utf8")).join("\n");
    expect(exported).not.toContain(leak);
    expect(exported).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    expect(exported).not.toMatch(/Bearer\s+[A-Za-z0-9._\-+=/]{8,}/i);
    expect(manifest.liveStatus).toBe("PENDING_LIVE_RUN");
    expect(manifest.fixtureConfirmationIsNotHumanConfirmation).toBe(true);
  }, 1_200_000);

  it("stops remaining trials only when the fixed total token cap is exhausted", async () => {
    const out = mkdtempSync(join(tmpdir(), "rift-bench-v02-cap-"));
    const result = await runBench([
      "--mode", "fixture", "--out", out, "--total-token-cap", "3500",
      "--stage-b", "0",
    ]);
    expect(result.code, result.out).toBe(0);
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as {
      stoppedForCap: boolean;
      executedTrials: number;
      plannedTrials: number;
      trials: Array<{ status: string }>;
    };
    expect(manifest.stoppedForCap).toBe(true);
    expect(manifest.executedTrials).toBeLessThan(manifest.plannedTrials);
    expect(manifest.trials.some((trial) => trial.status === "skipped_token_cap")).toBe(true);
  }, 180_000);

  it("refuses real mode without a second model or hosted Sauce Demo credentials", async () => {
    const missingModel = await runBench(["--mode", "real", "--out", mkdtempSync(join(tmpdir(), "rift-bench-real-"))], {
      RIFT_SECRET_STEP5_PROVIDER_KEY: "real-mode-placeholder-key",
      BENCH_SECOND_MODEL: "",
      RIFT_SECRET_SAUCEDEMO_USERNAME: "hosted-user",
      RIFT_SECRET_SAUCEDEMO_PASSWORD: "hosted-pass",
    });
    expect(missingModel.code).not.toBe(0);
    expect(missingModel.out).toContain("BENCH_SECOND_MODEL");

    const missingSauce = await runBench(["--mode", "real", "--out", mkdtempSync(join(tmpdir(), "rift-bench-real-"))], {
      RIFT_SECRET_STEP5_PROVIDER_KEY: "real-mode-placeholder-key",
      BENCH_SECOND_MODEL: "second-model-id",
      RIFT_SECRET_SAUCEDEMO_USERNAME: "",
      RIFT_SECRET_SAUCEDEMO_PASSWORD: "",
    });
    expect(missingSauce.code).not.toBe(0);
    expect(missingSauce.out).toContain("RIFT_SECRET_SAUCEDEMO_USERNAME");
    expect(missingSauce.out).toContain("Fixture credentials are not used");
  });
});
