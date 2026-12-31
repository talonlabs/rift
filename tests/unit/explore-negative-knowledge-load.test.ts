import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { selectPriorNegativeKnowledge } from "../../apps/cli/src/commands/explore.js";
import { loadProject } from "../../apps/cli/src/project.js";

function projectCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "rift-nk-load-"));
  cpSync("examples/catalog-checkout/project", dir, { recursive: true });
  mkdirSync(join(dir, "knowledge/negative"), { recursive: true });
  return dir;
}

describe("prior negative-knowledge loading", () => {
  it("skips a 0-byte knowledge/negative yaml instead of throwing", () => {
    const dir = projectCopy();
    writeFileSync(join(dir, "knowledge/negative/empty.yaml"), "");
    const project = loadProject(dir);
    expect(project.negativeKnowledge.some((record) => record.data == null)).toBe(true);
    expect(() => selectPriorNegativeKnowledge(
      project.negativeKnowledge, "checkout.happy_path",
    )).not.toThrow();
    expect(selectPriorNegativeKnowledge(
      project.negativeKnowledge, "checkout.happy_path",
    )).toEqual([]);
  });

  it("normalizes a non-array tried field and drops unusable records", () => {
    const dir = projectCopy();
    writeFileSync(join(dir, "knowledge/negative/malformed.yaml"), [
      "id: nk.checkout.happy-path.ambiguous-locator",
      "scenario: checkout.happy_path",
      "gap: checkout.complete",
      "reason: AMBIGUOUS_LOCATOR",
      "tried: not-an-array",
      "first_seen_at: \"2026-12-30T00:00:00.000Z\"",
      "last_seen_at: \"2026-12-30T00:00:00.000Z\"",
      "occurrence_count: 1",
      "status: open",
      "trace:",
      "  storage: local",
      "  manifest: traces/x/manifest.json",
      `  manifest_sha256: "${"c".repeat(64)}"`,
      "",
    ].join("\n"));
    const project = loadProject(dir);
    const selected = selectPriorNegativeKnowledge(
      project.negativeKnowledge, "checkout.happy_path");
    expect(selected).toEqual([{
      gap: "checkout.complete",
      reason: "AMBIGUOUS_LOCATOR",
    }]);
  });
});
