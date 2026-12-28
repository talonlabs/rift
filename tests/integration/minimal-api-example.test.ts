import { execFileSync } from "node:child_process";
import {
  cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CLI = "apps/cli/dist/main.js";
const EXAMPLE = resolve("examples/minimal-api");

function run(args: string[]): { code: number; out: string } {
  try {
    return {
      code: 0,
      out: execFileSync("node", [CLI, ...args], { encoding: "utf8" }),
    };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

function copyExample(): string {
  const dir = mkdtempSync(join(tmpdir(), "rift-minimal-api-"));
  cpSync(EXAMPLE, dir, { recursive: true });
  return dir;
}

describe("examples/minimal-api", () => {
  it("passes validate, api check, and compile --check offline", () => {
    const validate = run(["validate", EXAMPLE]);
    expect(validate.code, validate.out).toBe(0);
    expect(validate.out).toContain("Validation PASSED");

    const api = run(["api", "check", "--project", EXAMPLE]);
    expect(api.code, api.out).toBe(0);
    expect(api.out).toContain("API check PASSED");

    const compile = run(["compile", "--check", "--project", EXAMPLE]);
    expect(compile.code, compile.out).toBe(0);
    expect(compile.out).toContain("Compile check PASSED");
  });

  it("fails api check and validate when the recipe path is not in OpenAPI", () => {
    const project = copyExample();
    try {
      const recipe = join(project, "recipes/service.health.api.yaml");
      writeFileSync(recipe, readFileSync(recipe, "utf8")
        .replace("path: /health", "path: /unknown"));
      const api = run(["api", "check", "--project", project]);
      expect(api.code).toBe(1);
      expect(api.out).toContain("not declared in OpenAPI spec");
      expect(run(["validate", project]).code).toBe(1);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("fails compile --check when the committed plan is missing", () => {
    const project = copyExample();
    try {
      rmSync(join(project, "generated/service.health_check.plan.json"));
      const compile = run(["compile", "--check", "--project", project]);
      expect(compile.code).toBe(1);
      expect(compile.out).toContain("generated/service.health_check.plan.json is missing");
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
