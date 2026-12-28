import { execFileSync } from "node:child_process";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CLI = "apps/cli/dist/main.js";

function run(
  args: string[], envOverrides: Record<string, string | undefined> = {},
): { code: number; out: string } {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  try {
    return {
      code: 0,
      out: execFileSync("node", [CLI, ...args], {
        encoding: "utf8",
        env: env as NodeJS.ProcessEnv,
      }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

describe("rift doctor", () => {
  it("reports environment readiness as JSON outside a project", () => {
    const r = run(["doctor", "--json"]);
    expect(r.code, r.out).toBe(0);
    const report = JSON.parse(r.out) as {
      version: string; ok: boolean;
      checks: Array<{ id: string; status: string; message: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "node")?.status).toBe("ok");
    expect(report.checks.find((c) => c.id === "assets")?.status).toBe("ok");
  }, 30_000);

  it("checks a project profile and provider state", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "rift-doctor-")), "proj");
    expect(run(["init", dir, "--name", "doctor-demo"]).code).toBe(0);
    const r = run(["doctor", "--project", dir, "--json"]);
    expect(r.code, r.out).toBe(0);
    const report = JSON.parse(r.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string; message: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "project")?.status).toBe("ok");
    expect(report.checks.find((c) => c.id === "provider")?.status).toBe("warn");

    // `--json` is a boolean flag: a following directory is positional.
    const reordered = run(["doctor", "--json", dir]);
    expect(reordered.code, reordered.out).toBe(0);
    const reorderedReport = JSON.parse(reordered.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string }>;
    };
    expect(reorderedReport.ok).toBe(true);
    expect(reorderedReport.checks.find((c) => c.id === "project")?.status).toBe("ok");
  }, 30_000);
});

describe("rift demo / quickstart", () => {
  it("runs fake explore → review gate → verify gates → 3x zero-LLM regression", () => {
    const target = join(mkdtempSync(join(tmpdir(), "rift-demo-")), "demo");
    const r = run(["demo", target]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("demo-shop serving on");
    expect(r.out).toContain("FAKE scripted provider + FAKE agent-browser fixture");
    expect(r.out).toContain("NOT real-provider/real-browser evidence");
    expect(r.out).toContain("explore candidate (FAKE scripted provider; no real LLM)");
    expect(r.out).toContain("simulated human review + confirm");
    expect(r.out).toContain("✓ confirmed");
    expect(r.out).toContain("verify gates with independent rerun");
    for (const gate of ["G1 uniqueness", "G2 independent rerun", "G4 dynamic-value rejection", "G6 assertion strength"]) {
      expect(r.out, gate).toContain(gate);
    }
    expect(r.out).toContain("✓ verify PASSED");
    expect(r.out).toContain("assertion refund.requested (business_state)");
    expect(r.out).toContain("refund_status=\"退款处理中\"");
    expect(r.out).toContain("zero-LLM regression ×3");
    expect(r.out).toContain("✓ demo complete in");
    expect(r.out).toContain("3/3 zero-LLM regressions");

    const evidencePath = join(target, "evidence", "demo-regression-1.json");
    expect(existsSync(evidencePath)).toBe(true);
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as {
      status: string; llmCalls: number; scenarioId: string;
      assertions: Array<{ id: string; status: string }>;
    };
    expect(evidence.status).toBe("PASSED");
    expect(evidence.llmCalls).toBe(0);
    expect(evidence.scenarioId).toBe("checkout.refund");
    expect(evidence.assertions.find((a) => a.id === "refund.requested")?.status)
      .toBe("PASSED");

    const summary = JSON.parse(
      readFileSync(join(target, "demo-summary.json"), "utf8")) as {
        mode: string; regressionRuns: number; regressionLlmCalls: number;
        candidateId: string; candidateLifecycle: string; evidence: string[];
      };
    expect(summary.mode).toBe("offline-fake-pipeline");
    expect(summary.regressionRuns).toBe(3);
    expect(summary.regressionLlmCalls).toBe(0);
    expect(summary.candidateLifecycle).toBe("TESTED");
    expect(summary.evidence).toHaveLength(3);
    for (const rel of summary.evidence) {
      expect(existsSync(join(target, rel))).toBe(true);
    }
    const candidates = readdirSync(join(target, "candidates"))
      .filter((f) => f.endsWith(".yaml") && f.includes("explore"));
    expect(candidates).toEqual([`${summary.candidateId}.yaml`]);
    expect(readFileSync(join(target, "recipes", "order.request_refund.web.yaml"), "utf8"))
      .toContain("lifecycle: TESTED");
    expect(existsSync(join(target, "demo-app", "agent-browser"))).toBe(true);

    const quiet = run(["validate", target, "--quiet"]);
    expect(quiet.code, quiet.out).toBe(0);
    expect(quiet.out.trim()).toBe("Validation PASSED");

    const doctor = run(["doctor", "--project", target, "--json"]);
    expect(doctor.code, doctor.out).toBe(0);
    const report = JSON.parse(doctor.out) as {
      ok: boolean;
      checks: Array<{ id: string; status: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "project")?.status).toBe("ok");
  }, 120_000);

  it("refuses a non-empty target directory without touching it", () => {
    const parent = mkdtempSync(join(tmpdir(), "rift-demo-occupied-"));
    const target = join(parent, "occupied");
    expect(run(["init", target, "--name", "occupied"]).code).toBe(0);
    const r = run(["demo", target]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("target directory is not empty");
    expect(existsSync(join(target, "rift.yaml"))).toBe(true);
  }, 30_000);

  it("fails non-zero with a readable error when the demo port is occupied", async () => {
    const server = createNetServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const target = join(mkdtempSync(join(tmpdir(), "rift-demo-port-")), "demo");
    try {
      const r = run(["demo", target, "--port", String(port)]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("demo-shop exited before becoming ready");
      expect(r.out).toContain("rift demo");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it("exposes the quickstart alias and help entries", () => {
    const help = run(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("rift demo [directory]");
    expect(help.out).toContain("rift doctor");
    expect(help.out).toContain("rift init <directory> --url <http(s)-url>");
    // Alias resolves to demo; invalid --port fails before touching disk.
    const target = join(mkdtempSync(join(tmpdir(), "rift-quickstart-")), "demo");
    const r = run(["quickstart", target, "--port", "not-a-port"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("--port must be an integer");
    expect(existsSync(target)).toBe(false);
  }, 30_000);
});

const URL_INIT_FLAGS = [
  "--url", "https://app.example.test/login",
  "--goal", "Confirm the login page is shown",
  "--expect", "The login heading is visible",
  "--evidence-field", "login_heading",
  "--evidence-value", "Sign in",
  "--extract-role", "heading",
  "--extract-name", "Sign in",
  "--non-interactive",
];

describe("rift init --url", () => {
  it("generates a valid read-only web project and leaves default init unchanged", () => {
    const parent = mkdtempSync(join(tmpdir(), "rift-url-init-"));
    const urlDir = join(parent, "from-url");
    const init = run(["init", urlDir, "--name", "url-project", ...URL_INIT_FLAGS]);
    expect(init.code, init.out).toBe(0);
    expect(init.out).toContain("origin allowlist: https://app.example.test");
    expect(init.out).toContain("writes: disabled");
    expect(init.out).toContain("cross-origin access: disabled");
    expect(init.out).toContain("exploration: disabled until the policy draft is confirmed");
    expect(init.out).toContain("rift configure --project");
    expect(init.out).toContain("rift doctor --project");
    expect(init.out).toContain("rift explore app.goal_flow --project");
    expect(init.out).toContain("--execute --unguided");
    expect(init.out).toContain("rift explore --confirm <candidate-id>");
    expect(init.out).toContain("rift verify <candidate-id>");
    expect(init.out).toContain("rift regression app.goal_flow");

    const validate = run(["validate", urlDir]);
    expect(validate.code, validate.out).toBe(0);
    expect(validate.out).toContain("Validation PASSED");

    const profile = readFileSync(join(urlDir, "rift.yaml"), "utf8");
    expect(profile).toContain('baseUrl: "https://app.example.test/login"');
    expect(profile).toContain("allowed: false");
    expect(profile).toContain("write_terms:");
    expect(profile).not.toMatch(/allowedOrigins|allowed_origins|crossOrigin:\s*true/);
    expect(existsSync(join(urlDir, "capabilities/app.explore_goal.yaml"))).toBe(true);
    expect(existsSync(join(urlDir, "scenarios/app.goal_flow.yaml"))).toBe(true);
    expect(existsSync(join(urlDir, "recipes/identity.login.web.yaml"))).toBe(false);
    expect(readFileSync(join(urlDir, "scenarios/app.goal_flow.yaml"), "utf8"))
      .not.toContain("planned_writes");

    const dry = run(["explore", "app.goal_flow", "--project", urlDir]);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain("environment exploration.allowed: false");
    expect(dry.out).toContain("authorization: L-READ");

    const execute = run([
      "explore", "app.goal_flow", "--project", urlDir, "--execute",
    ]);
    expect(execute.code).not.toBe(0);
    expect(execute.out).toContain("does not declare exploration.allowed: true");

    const defaultDir = join(parent, "default");
    const classic = run(["init", defaultDir, "--name", "classic-project"]);
    expect(classic.code, classic.out).toBe(0);
    expect(classic.out).toContain("Initialized RIFT project test repository");
    expect(classic.out).toContain("next: rift validate");
    expect(readFileSync(join(defaultDir, "rift.yaml"), "utf8"))
      .toContain("https://staging.example.test");
    expect(existsSync(join(defaultDir, "capabilities/identity.login.yaml"))).toBe(true);
  }, 30_000);

  it("enables only read-only exploration after explicit confirmation", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "rift-url-confirm-")), "proj");
    const init = run([
      "init", dir, "--name", "confirmed", ...URL_INIT_FLAGS, "--confirm-exploration",
    ]);
    expect(init.code, init.out).toBe(0);
    expect(init.out).toContain("exploration: enabled after explicit confirmation (read-only)");
    expect(readFileSync(join(dir, "rift.yaml"), "utf8")).toContain("allowed: true");
    const dry = run(["explore", "app.goal_flow", "--project", dir]);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain("authorization: L-READ");
    expect(dry.out).toContain("plannedWrites (0");
  }, 30_000);

  it("accepts local http URLs and rejects unsafe or incomplete URL init", () => {
    const parent = mkdtempSync(join(tmpdir(), "rift-url-validate-"));
    const local = join(parent, "local");
    const ok = run([
      "init", local,
      "--url", "http://127.0.0.1:4173/",
      "--goal", "Confirm the login page is shown",
      "--expect", "The login heading is visible",
      "--evidence-field", "login_heading",
      "--evidence-value", "登录",
      "--extract-role", "heading",
      "--extract-name", "登录",
      "--non-interactive",
    ]);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain("origin allowlist: http://127.0.0.1:4173");

    const badScheme = run([
      "init", join(parent, "ftp"),
      "--url", "ftp://example.test",
      "--goal", "Nope",
      "--non-interactive",
    ]);
    expect(badScheme.code).not.toBe(0);
    expect(badScheme.out).toContain("http or https");
    expect(existsSync(join(parent, "ftp"))).toBe(false);

    const creds = run([
      "init", join(parent, "creds"),
      "--url", "https://user:pass@example.test",
      "--goal", "Nope",
      "--non-interactive",
    ]);
    expect(creds.code).not.toBe(0);
    expect(creds.out).toContain("must not embed credentials");

    const missingGoal = run([
      "init", join(parent, "nogoal"),
      "--url", "https://app.example.test",
      "--non-interactive",
    ]);
    expect(missingGoal.code).not.toBe(0);
    expect(missingGoal.out).toContain("--goal");
  }, 30_000);

  it("refuses a non-empty directory and leaves its contents untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "rift-url-occupied-"));
    writeFileSync(join(dir, "keep.txt"), "stay");
    const r = run(["init", dir, ...URL_INIT_FLAGS, "--confirm-exploration"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("target directory is not empty");
    expect(readFileSync(join(dir, "keep.txt"), "utf8")).toBe("stay");
    expect(existsSync(join(dir, "rift.yaml"))).toBe(false);
  }, 30_000);
});
