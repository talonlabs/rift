import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Stage-3 fresh-repo walkthrough: a brand-new project created by
// `rift init`, with hand-authored knowledge (NOT copied from
// examples/demo-shop), must validate, compile and regress green.
// The deterministic fake agent-browser fixture stands in for the real
// CLI (same invocation pattern as phase1-loop.test.ts); the assets
// below are written from scratch against its login-page element model.
//
// Format notes (future-proofing against hardening changes):
// - every recipe step declares an explicit `action.kind`
//   (open/fill/click) — actions are never inferred from the role;
// - the assertion is a strong `business_state` contract with non-empty
//   required evidence and an explicit expected field value.
const CLI = "apps/cli/dist/main.js";
const FAKE = resolve("tests/fixtures/fake-agent-browser.mjs");

const CAPABILITY = `id: account.sign_in
name: Account sign-in
purpose: Authenticate a test user and establish a session
tags:
  - authentication
preconditions:
  - test_user_exists
postconditions:
  - session_established
inputs:
  username_ref: credentials.username
  password_ref: credentials.password
assertionContracts:
  - account.signed_in
implementations:
  - recipeId: account.sign_in.web
    platform: web
    adapter: web.agent-browser
`;

const RECIPE = `id: account.sign_in.web
capabilityId: account.sign_in
platform: web
adapter: web.agent-browser
version: 1.0.0
lifecycle: TESTED
health: HEALTHY
steps:
  - step_key: account.open_sign_in
    scope:
      app: walkthrough-web
      page: login
    semantic:
      role: heading
      accessible_name: 登录
      purpose: Open the app and confirm the login page is shown
    locator_candidates:
      - strategy: role_name
        role: heading
        name: 登录
        exact: true
    action:
      kind: open
      path: /
    assertions:
      - kind: step_visible
  - step_key: account.fill_username
    scope:
      app: walkthrough-web
      page: login
      container: login-form
    semantic:
      role: textbox
      accessible_name: 用户名
      purpose: Enter the test username
    locator_candidates:
      - strategy: role_name
        role: textbox
        name: 用户名
        exact: true
      - strategy: test_id
        value: username
    action:
      kind: fill
      value_from:
        secret: walkthrough-username
    assertions:
      - kind: step_visible
  - step_key: account.fill_password
    scope:
      app: walkthrough-web
      page: login
      container: login-form
    semantic:
      role: textbox
      accessible_name: 密码
      purpose: Enter the test password from a secret reference
    locator_candidates:
      - strategy: role_name
        role: textbox
        name: 密码
        exact: true
      - strategy: test_id
        value: password
    action:
      kind: fill
      value_from:
        secret: walkthrough-password
    assertions:
      - kind: step_visible
  - step_key: account.submit_sign_in
    scope:
      app: walkthrough-web
      page: login
      container: login-form
    preconditions:
      - credentials_filled
    semantic:
      role: button
      accessible_name: 登录
      purpose: Submit credentials and establish the session
    locator_candidates:
      - strategy: role_name
        role: button
        name: 登录
        exact: true
      - strategy: test_id
        value: login-submit
    action:
      kind: click
      extract:
        session_user_id:
          strategy: test_id
          value: session-user
    assertions:
      - kind: business_state
        contract: account.signed_in
provenance:
  source: fresh-repo-walkthrough-test
`;

const SCENARIO = `id: account.sign_in_happy_path
name: Successful sign-in
tags:
  - walkthrough
preconditions:
  - test_user_exists
capabilities:
  - account.sign_in
assertions:
  - account.signed_in
`;

const ASSERTION = `id: account.signed_in
kind: business_state
description: The session belongs to the expected test user; a visible button alone is not proof
expected:
  entity: session
  fields:
    session_user_id: demo-user
evidence:
  required:
    - session_user_id
failure_policy:
  on_missing_evidence: fail
`;

function run(
  args: string[], stateDir: string,
): { code: number; out: string } {
  const env = {
    ...process.env,
    RIFT_AGENT_BROWSER_BIN: FAKE,
    FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
    // Values for the walkthrough-* secret references above. The fake
    // fixture accepts exactly these fixture credentials.
    RIFT_SECRET_WALKTHROUGH_USERNAME: "demo-user",
    RIFT_SECRET_WALKTHROUGH_PASSWORD: "demo-pass",
    RIFT_LOCATE_TIMEOUT_MS: "800",
  };
  try {
    return {
      code: 0,
      out: execFileSync("node", [CLI, ...args], { encoding: "utf8", env }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

describe("fresh-repo walkthrough (init -> author -> validate/compile/regression)", () => {
  it("brand-new project with hand-authored knowledge passes end to end", () => {
    const base = mkdtempSync(join(tmpdir(), "rift-walkthrough-"));
    const project = join(base, "project");
    const stateDir = join(base, "fake-state");

    const init = run(["init", project, "--name", "walkthrough-project"], stateDir);
    expect(init.code, init.out).toBe(0);
    expect(readFileSync(join(project, "rift.yaml"), "utf8"))
      .toContain("walkthrough-project");

    // Replace the template's EXAMPLE knowledge with our own assets, so
    // nothing in this walkthrough depends on the template example or
    // on examples/demo-shop.
    for (const example of [
      "capabilities/identity.login.yaml",
      "recipes/identity.login.web.yaml",
      "scenarios/example.login.yaml",
      "assertions/identity.authenticated.yaml",
    ]) {
      rmSync(join(project, example), { force: true });
    }
    // Point the default environment at the (fake-served) app and rename
    // the credential secret references to this project's own.
    const profile = readFileSync(join(project, "rift.yaml"), "utf8")
      .replace("https://staging.example.test", "http://127.0.0.1:4173")
      .replaceAll("example-test-username", "walkthrough-username")
      .replaceAll("example-test-password", "walkthrough-password");
    writeFileSync(join(project, "rift.yaml"), profile);

    writeFileSync(join(project, "capabilities/account.sign_in.yaml"), CAPABILITY);
    writeFileSync(join(project, "recipes/account.sign_in.web.yaml"), RECIPE);
    writeFileSync(
      join(project, "scenarios/account.sign_in_happy_path.yaml"), SCENARIO);
    writeFileSync(join(project, "assertions/account.signed_in.yaml"), ASSERTION);

    const validate = run(["validate", project], stateDir);
    expect(validate.code, validate.out).toBe(0);
    expect(validate.out).toContain("Validation PASSED");

    // Knowledge resolution: the authored recipe is reusable, zero gaps.
    const resolveRun = run(
      ["knowledge", "resolve", "account.sign_in_happy_path",
        "--project", project],
      stateDir);
    expect(resolveRun.code, resolveRun.out).toBe(0);
    expect(resolveRun.out).toContain("zero gaps");

    const compile = run(
      ["compile", "account.sign_in_happy_path", "--project", project],
      stateDir);
    expect(compile.code, compile.out).toBe(0);
    const plan = JSON.parse(readFileSync(
      join(project, "generated/account.sign_in_happy_path.plan.json"),
      "utf8")) as {
        provenance: { scenario_hash: string };
        steps: Array<{ action: { kind: string } }>;
      };
    expect(plan.provenance.scenario_hash).toMatch(/^sha256:/);
    // Explicit action kinds survive compilation, in order.
    expect(plan.steps.map((s) => s.action.kind))
      .toEqual(["open", "fill", "fill", "click"]);

    const regression = run(
      ["regression", "account.sign_in_happy_path", "--project", project,
        "--run-id", "walkthrough-run-1"],
      stateDir);
    expect(regression.code, regression.out).toBe(0);
    expect(regression.out).toContain("regression PASSED");
    expect(regression.out).toContain("assertion account.signed_in");
    expect(regression.out).toContain("evidence index:");

    const indexPath = join(project, "evidence/walkthrough-run-1.json");
    expect(existsSync(indexPath)).toBe(true);
    const index = JSON.parse(readFileSync(indexPath, "utf8")) as {
      status: string;
      fields: Record<string, string>;
      evidence: Array<{ kind: string; sha256: string; uri: string }>;
    };
    expect(index.status).toBe("PASSED");
    // Required business evidence was really extracted, not assumed.
    expect(index.fields.session_user_id).toBe("demo-user");
    expect(index.evidence.map((e) => e.kind).sort())
      .toEqual(["dom_snapshot", "screenshot"]);
    for (const e of index.evidence) {
      expect(e.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(existsSync(join(project, e.uri))).toBe(true);
    }
  }, 60_000);
});

async function freePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else if (port > 0) resolvePort(port);
        else reject(new Error("could not allocate a local port"));
      });
    });
  });
}

async function waitForHttp(url: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch { /* retry until the local app is ready */ }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`local app did not become ready: ${url}`);
}

function runPacked(
  bin: string, args: string[], env: NodeJS.ProcessEnv,
): { code: number; out: string } {
  try {
    return {
      code: 0,
      out: execFileSync(bin, args, { encoding: "utf8", env }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

describe("packed CLI URL-init walkthrough", () => {
  it("reaches a confirmed verified read-only test without hand-writing YAML", async () => {
    const base = mkdtempSync(join(tmpdir(), "rift-url-walkthrough-"));
    const packDir = join(base, "pack");
    const prefix = join(base, "prefix");
    const project = join(base, "project");
    const stateDir = join(base, "fake-state");
    execFileSync("mkdir", ["-p", packDir, prefix]);

    const packed = execFileSync(
      "npm", ["pack", resolve("apps/cli/dist/package"), "--pack-destination", packDir],
      { encoding: "utf8" },
    ).trim().split("\n").pop() as string;
    execFileSync("npm", [
      "install", "--global", "--prefix", prefix, join(packDir, packed),
      "--no-audit", "--no-fund",
    ]);
    const riftBin = join(prefix, "bin", "rift");
    expect(existsSync(riftBin)).toBe(true);
    const packedRoot = join(prefix, "lib", "node_modules", "@talonlabs", "rift");
    const fakeBrowser = join(packedRoot, "assets", "fixtures", "fake-agent-browser.mjs");
    expect(existsSync(join(packedRoot, "templates", "web", "README.md"))).toBe(true);
    expect(existsSync(fakeBrowser)).toBe(true);

    const appPort = await freePort();
    const demoShop = spawn(
      process.execPath,
      [resolve("examples/demo-shop/serve.mjs"), String(appPort)],
      { stdio: "ignore" },
    );
    const headingTarget = {
      scope: { app: "app" },
      semantic: {
        role: "heading",
        accessible_name: "登录",
        purpose: "Confirm the login page heading is shown",
      },
      locatorCandidates: [{
        strategy: "role_name", role: "heading", name: "登录", exact: true,
      }],
    };
    const script = [
      {
        status: "action",
        gap: "app.explore_goal",
        step: {
          stepKey: "app.open_start",
          assertionContracts: ["app.start_url"],
        },
        action: {
          intent: "open the declared application URL",
          action: { kind: "open", path: "/" },
          target: {
            ...headingTarget,
            semantic: {
              ...headingTarget.semantic,
              purpose: "Open the declared application origin",
            },
          },
          expectedSideEffect: "L-READ",
        },
      },
      {
        status: "action",
        gap: "app.explore_goal",
        gapCompleted: true,
        step: {
          stepKey: "app.observe_login_heading",
          assertionContracts: ["app.goal_met"],
        },
        action: {
          intent: "confirm the login heading is visible",
          action: { kind: "wait_visible" },
          target: headingTarget,
          expectedSideEffect: "L-READ",
        },
      },
    ];
    // Run the fake provider out of process: execFileSync blocks this
    // test's event loop, so an in-process HTTP server cannot answer.
    const providerScript = join(base, "fake-provider.mjs");
    writeFileSync(providerScript, `import { createServer } from "node:http";
const script = ${JSON.stringify(script)};
let calls = 0;
const server = createServer((req, res) => {
  req.resume();
  if (!req.url?.endsWith("/chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
    return;
  }
  const proposal = script[calls] ?? { status: "blocked", reason: "script exhausted" };
  calls += 1;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    model: "url-init-fake",
    choices: [{ message: { content: JSON.stringify(proposal) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 80, completion_tokens: 40 },
  }));
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(String(address && typeof address === "object" ? address.port : 0));
});
`);
    const provider = spawn(process.execPath, [providerScript], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const providerPort = await new Promise<number>((resolvePort, reject) => {
      let buf = "";
      const timer = setTimeout(() => {
        reject(new Error("fake provider did not bind a port"));
      }, 5_000);
      provider.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      provider.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString();
        const port = Number(buf);
        if (Number.isInteger(port) && port > 0) {
          clearTimeout(timer);
          resolvePort(port);
        }
      });
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      RIFT_AGENT_BROWSER_BIN: fakeBrowser,
      FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
      RIFT_SECRET_PROVIDER_KEY: "url-init-fake-key-not-a-secret",
      RIFT_LOCATE_TIMEOUT_MS: "800",
    };

    try {
      await waitForHttp(`http://127.0.0.1:${appPort}/`);
      const appUrl = `http://127.0.0.1:${appPort}/`;

      const init = runPacked(riftBin, [
        "init", project,
        "--name", "url-walkthrough",
        "--url", appUrl,
        "--goal", "Confirm the login page is shown",
        "--expect", "The login heading is visible",
        "--evidence-field", "login_heading",
        "--evidence-value", "登录",
        "--extract-role", "heading",
        "--extract-name", "登录",
        "--confirm-exploration",
        "--non-interactive",
      ], env);
      expect(init.code, init.out).toBe(0);
      expect(init.out).toContain("writes: disabled");
      expect(init.out).toContain("cross-origin access: disabled");

      const validate = runPacked(riftBin, ["validate", project], env);
      expect(validate.code, validate.out).toBe(0);

      const configure = runPacked(riftBin, [
        "configure", "--project", project, "--enable",
        "--provider", "openai-compatible",
        "--model", "url-init-fake",
        "--api-key-secret", "provider-key",
        "--base-url", `http://127.0.0.1:${providerPort}/v1`,
      ], env);
      expect(configure.code, configure.out).toBe(0);

      const doctor = runPacked(riftBin, ["doctor", "--project", project], env);
      expect(doctor.code, doctor.out).toBe(0);

      const dry = runPacked(
        riftBin, ["explore", "app.goal_flow", "--project", project], env);
      expect(dry.code, dry.out).toBe(0);
      expect(dry.out).toContain("dry-run");
      expect(dry.out).toContain("authorization: L-READ");

      const explore = runPacked(riftBin, [
        "explore", "app.goal_flow", "--project", project,
        "--execute", "--unguided",
      ], env);
      expect(explore.code, explore.out).toBe(0);
      const candidateMatch = explore.out.match(/candidate (\S+) written/);
      expect(candidateMatch?.[1], explore.out).toBeTruthy();
      const candidateId = candidateMatch?.[1] as string;

      const confirm = runPacked(riftBin, [
        "explore", "--confirm", candidateId, "--by", "url-walkthrough",
        "--project", project,
      ], env);
      expect(confirm.code, confirm.out).toBe(0);
      expect(confirm.out).toContain("✓ confirmed");

      const verify = runPacked(riftBin, [
        "verify", candidateId, "--project", project, "--run-id", "url-verify-1",
      ], env);
      expect(verify.code, verify.out).toBe(0);
      expect(verify.out).toContain("verify PASSED");

      const promote = runPacked(riftBin, [
        "knowledge", "promote", candidateId, "--project", project,
      ], env);
      expect(promote.code, promote.out).toBe(0);

      const regression = runPacked(riftBin, [
        "regression", "app.goal_flow", "--project", project,
        "--run-id", "url-regression-1",
      ], env);
      expect(regression.code, regression.out).toBe(0);
      expect(regression.out).toContain("regression PASSED");

      const evidence = JSON.parse(readFileSync(
        join(project, "evidence", "url-regression-1.json"), "utf8")) as {
          status: string; llmCalls: number;
          fields: Record<string, string>;
        };
      expect(evidence.status).toBe("PASSED");
      expect(evidence.llmCalls).toBe(0);
      expect(evidence.fields.login_heading).toBe("登录");
      expect(readdirSync(join(project, "recipes")).some((name) =>
        name.endsWith(".yaml"))).toBe(true);
    } finally {
      demoShop.kill("SIGTERM");
      provider.kill("SIGTERM");
      await stopChild(demoShop);
      await stopChild(provider);
    }
  }, 180_000);
});

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveStop) => {
    child.once("exit", () => resolveStop(undefined));
    setTimeout(() => resolveStop(undefined), 1_000);
  });
}
