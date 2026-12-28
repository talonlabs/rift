import { validate } from "@rift/schema";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { demoShopDir, templateDir, webTemplateDir } from "../lib/assets.js";
import { parseOptions } from "../lib/options.js";
import { VERSION } from "../lib/version.js";
import { loadProject } from "../project.js";
import { configurationChecks } from "./configure.js";

type CheckStatus = "ok" | "warn" | "fail";

interface DoctorCheck {
  id: string;
  status: CheckStatus;
  message: string;
}

function probeCommand(bin: string, args: string[]): { ok: boolean; detail: string } {
  const result = spawnSync(bin, args, { encoding: "utf8", timeout: 5_000 });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return { ok: false, detail: code === "ENOENT" ? "not found" : result.error.message };
  }
  if (result.status !== 0) {
    return { ok: false, detail: `exited ${result.status ?? "unknown"}` };
  }
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: true, detail: text.split("\n")[0] ?? "" };
}

function nodeMajor(): number {
  return Number(process.versions.node.split(".")[0] ?? 0);
}

function environmentChecks(): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const major = nodeMajor();
  checks.push({
    id: "node",
    status: major >= 20 ? "ok" : "fail",
    message: `Node.js ${process.versions.node} (${major >= 20 ? ">=20 supported" : "requires >=20"})`,
  });

  try {
    templateDir();
    webTemplateDir();
    demoShopDir();
    checks.push({
      id: "assets",
      status: "ok",
      message: "bundled project templates and demo-shop assets found",
    });
  } catch (e) {
    checks.push({
      id: "assets",
      status: "fail",
      message: `bundled assets missing: ${(e as Error).message}`,
    });
  }

  const browserBin = process.env.RIFT_AGENT_BROWSER_BIN ?? "agent-browser";
  const browser = probeCommand(browserBin, ["--version"]);
  checks.push({
    id: "agent-browser",
    status: browser.ok ? "ok" : "warn",
    message: browser.ok
      ? `${browser.detail || "agent-browser"} found (optional; needed for real Web runs)`
      : "agent-browser not found (optional; npm install -g agent-browser)",
  });

  const k6Bin = process.env.RIFT_K6_BIN ?? "k6";
  const k6 = probeCommand(k6Bin, ["version"]);
  checks.push({
    id: "k6",
    status: k6.ok ? "ok" : "warn",
    message: k6.ok
      ? `${k6.detail || "k6"} found (optional; needed for performance runs)`
      : "k6 not found (optional; needed for performance runs)",
  });
  return checks;
}

function projectChecks(root: string, explicit: boolean): DoctorCheck[] {
  const profilePath = join(root, "rift.yaml");
  if (!existsSync(profilePath)) {
    if (explicit) {
      return [{
        id: "project",
        status: "fail",
        message: `rift.yaml not found in ${root}`,
      }];
    }
    return [{
      id: "project",
      status: "warn",
      message: "no rift.yaml in the current directory (run inside a project or pass --project <directory>)",
    }];
  }

  let profile: Record<string, unknown>;
  try {
    const parsed = parseYaml(readFileSync(profilePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("rift.yaml must be a YAML mapping");
    }
    profile = parsed as Record<string, unknown>;
  } catch (e) {
    return [{
      id: "project",
      status: "fail",
      message: `rift.yaml could not be parsed: ${(e as Error).message}`,
    }];
  }

  const checks: DoctorCheck[] = [];
  const validation = validate("project", profile);
  if (!validation.valid) {
    checks.push({
      id: "project",
      status: "fail",
      message: `rift.yaml schema invalid: ${validation.errors.slice(0, 3).join("; ")}`,
    });
    return checks;
  }
  checks.push({
    id: "project",
    status: "ok",
    message: `rift.yaml matches project schema (${root})`,
  });
  try {
    const project = loadProject(root);
    checks.push({
      id: "project-assets",
      status: "ok",
      message: `project loaded: ${project.capabilities.length} capabilities, `
        + `${project.scenarios.length} scenarios, ${project.recipes.length} recipes`,
    });
  } catch (e) {
    checks.push({
      id: "project-assets",
      status: "fail",
      message: `project assets could not be loaded: ${(e as Error).message}`,
    });
  }

  const ai = ((profile.framework as Record<string, unknown> | undefined)
    ?.ai) as Record<string, unknown> | undefined;
  if (ai?.enabled !== true) {
    checks.push({
      id: "provider",
      status: "warn",
      message: "provider not enabled (optional; needed only for rift explore — run rift configure)",
    });
  } else {
    const failures = configurationChecks(profile).filter((check) => !check.ok);
    checks.push({
      id: "provider",
      status: failures.length === 0 ? "ok" : "fail",
      message: failures.length === 0
        ? "provider ready (BYOK configuration checks passed)"
        : `provider NOT READY: ${failures.map((f) => f.message).join("; ")}`,
    });
  }
  return checks;
}

function printHuman(checks: DoctorCheck[]): void {
  console.log(`rift doctor ${VERSION}\n`);
  const icons: Record<CheckStatus, string> = { ok: "✓", warn: "!", fail: "✗" };
  for (const check of checks) console.log(`${icons[check.status]} ${check.message}`);
  const warnings = checks.filter((c) => c.status === "warn").length;
  const failures = checks.filter((c) => c.status === "fail").length;
  console.log(
    `\n${warnings} warning${warnings === 1 ? "" : "s"}, `
    + `${failures} failure${failures === 1 ? "" : "s"} — `
    + (failures === 0 ? "core CLI is ready." : "fix the items marked ✗."));
}

function chromeRuntimeCheck(): DoctorCheck {
  const candidates = [
    process.env.RIFT_CHROME_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "chrome",
  ].filter((value): value is string => Boolean(value));
  for (const bin of candidates) {
    const probed = probeCommand(bin, ["--version"]);
    if (probed.ok) {
      return {
        id: "chrome",
        status: "ok",
        message: `${probed.detail || bin} found`,
      };
    }
  }
  return {
    id: "chrome",
    status: "fail",
    message: "Chrome/Chromium runtime not found (install Chrome, then run agent-browser install)",
  };
}

function realReadinessChecks(root: string, explicit: boolean): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const browserBin = process.env.RIFT_AGENT_BROWSER_BIN ?? "agent-browser";
  const browser = probeCommand(browserBin, ["--version"]);
  if (!browser.ok) {
    checks.push({
      id: "agent-browser-real",
      status: "fail",
      message: "agent-browser not found — next: npm install -g agent-browser && agent-browser install",
    });
  } else if (!process.env.RIFT_AGENT_BROWSER_BIN) {
    checks.push(chromeRuntimeCheck());
  } else {
    checks.push({
      id: "agent-browser-real",
      status: "ok",
      message: `${browser.detail || browserBin} runtime found`,
    });
  }

  const profilePath = join(root, "rift.yaml");
  if (!existsSync(profilePath)) {
    checks.push({
      id: "real-project",
      status: "fail",
      message: explicit
        ? `rift.yaml not found in ${root} — next: rift init ${root}`
        : "no rift.yaml in the current directory — next: rift init <directory> or pass --project <directory>",
    });
    return checks;
  }

  let profile: Record<string, unknown>;
  try {
    const parsed = parseYaml(readFileSync(profilePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("rift.yaml must be a YAML mapping");
    }
    profile = parsed as Record<string, unknown>;
  } catch (e) {
    checks.push({
      id: "real-project",
      status: "fail",
      message: `rift.yaml could not be parsed: ${(e as Error).message}`,
    });
    return checks;
  }

  const environments = profile.environments;
  let explorationAllowed = false;
  if (environments && typeof environments === "object" && !Array.isArray(environments)) {
    for (const env of Object.values(environments as Record<string, unknown>)) {
      if (!env || typeof env !== "object" || Array.isArray(env)) continue;
      const exploration = (env as Record<string, unknown>).exploration;
      if (exploration && typeof exploration === "object" && !Array.isArray(exploration)
        && (exploration as Record<string, unknown>).allowed === true) {
        explorationAllowed = true;
        break;
      }
    }
  }
  if (!explorationAllowed) {
    checks.push({
      id: "exploration",
      status: "fail",
      message: "exploration.allowed is false — next: set environments.<env>.exploration.allowed: true in rift.yaml after reviewing the exploration policy",
    });
  } else {
    checks.push({
      id: "exploration",
      status: "ok",
      message: "exploration.allowed is true for at least one environment",
    });
  }

  const ai = ((profile.framework as Record<string, unknown> | undefined)
    ?.ai) as Record<string, unknown> | undefined;
  if (ai?.enabled !== true) {
    checks.push({
      id: "provider-real",
      status: "fail",
      message: `AI provider is not configured — next: rift configure --project ${root} --enable --preset openai --model <model-id>`,
    });
  } else {
    const failures = configurationChecks(profile).filter((check) => !check.ok);
    checks.push({
      id: "provider-real",
      status: failures.length === 0 ? "ok" : "fail",
      message: failures.length === 0
        ? "provider ready for real exploration"
        : `provider NOT READY: ${failures.map((f) => f.message).join("; ")} — next: rift configure --check --project ${root}`,
    });
  }
  return checks;
}

export function cmdDoctor(args: string[]): number {
  const { positional, flags } = parseOptions(args, ["json", "real"]);
  if (positional.length > 1) {
    throw new Error("unexpected extra arguments (usage: rift doctor [directory] [--project <directory>] [--json] [--real])");
  }
  const rootArg = flags.project ?? positional[0] ?? ".";
  const explicitProject = flags.project !== undefined || positional.length === 1;
  const root = resolve(rootArg);
  const json = flags.json === "true";
  const real = flags.real === "true";
  const checks = [
    ...environmentChecks(),
    ...projectChecks(root, explicitProject),
    ...(real ? realReadinessChecks(root, explicitProject) : []),
  ];
  const failures = checks.filter((check) => check.status === "fail").length;
  if (json) {
    console.log(JSON.stringify({
      version: VERSION,
      ok: failures === 0,
      node: process.versions.node,
      checks,
    }, null, 2));
  } else {
    printHuman(checks);
  }
  return failures === 0 ? 0 : 1;
}
