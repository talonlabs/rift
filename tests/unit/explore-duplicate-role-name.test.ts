import { describe, expect, it } from "vitest";
import {
  compactObservation,
  compactObservationSnapshot,
  runExploration,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
  type SemanticNode,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-dup-role-name",
  scenarioId: "product.view_flow",
  environment: "local",
  baseUrl: "https://www.saucedemo.com",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 20_000, steps: 8, wallClockMs: 60_000 },
  app: "saucedemo",
};

function flatten(nodes: SemanticNode[]): SemanticNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

function inventorySnapshot(): SemanticNode[] {
  return [
    {
      role: "listitem",
      children: [
        {
          id: "n1",
          role: "button",
          accessibleName: "View details for Sauce Labs Backpack",
          children: [{ role: "img", accessibleName: "Sauce Labs Backpack" }],
        },
        {
          id: "n2",
          role: "button",
          accessibleName: "View details for Sauce Labs Backpack",
          children: [{ role: "text", accessibleName: "Sauce Labs Backpack" }],
        },
        { id: "n3", role: "button", accessibleName: "Add to cart" },
      ],
    },
    { id: "n4", role: "link", accessibleName: "Open Menu" },
  ];
}

describe("duplicate role+name compact observation annotation", () => {
  it("annotates duplicate (role, name) nodes with an accurate count and leaves unique nodes clean", () => {
    const compacted = compactObservationSnapshot(inventorySnapshot());
    const nodes = flatten(compacted.snapshot);
    const backpack = nodes.filter((node) =>
      node.role === "button"
      && node.accessibleName === "View details for Sauce Labs Backpack");
    expect(backpack).toHaveLength(2);
    expect(backpack.every((node) => node.duplicateRoleNameCount === 2)).toBe(true);

    const unique = nodes.filter((node) =>
      node.accessibleName === "Add to cart"
      || node.accessibleName === "Open Menu"
      || node.accessibleName === "Sauce Labs Backpack");
    expect(unique.length).toBeGreaterThan(0);
    for (const node of unique) {
      expect(node).not.toHaveProperty("duplicateRoleNameCount");
    }
  });

  it("groups case and whitespace variants the same way locator matching treats role names", () => {
    const snapshot: SemanticNode[] = [
      { id: "n1", role: "Button", accessibleName: "  Save  item " },
      { id: "n2", role: "button", accessibleName: "save item" },
      { id: "n3", role: "button", accessibleName: "Cancel" },
    ];
    const compacted = compactObservationSnapshot(snapshot);
    const nodes = flatten(compacted.snapshot);
    expect(nodes.find((node) => node.id === "n1")?.duplicateRoleNameCount).toBe(2);
    expect(nodes.find((node) => node.id === "n2")?.duplicateRoleNameCount).toBe(2);
    expect(nodes.find((node) => node.id === "n3")).not.toHaveProperty(
      "duplicateRoleNameCount");
  });

  it("annotates even when the observation is already under the compact caps", () => {
    const observation: Observation = {
      url: "https://www.saucedemo.com/inventory.html",
      snapshot: inventorySnapshot(),
      fields: {},
      observedAt: "2026-12-29T00:00:00.000Z",
      observationId: 1,
    };
    const compacted = compactObservation(observation);
    const backpack = flatten(compacted.snapshot).filter((node) =>
      node.accessibleName === "View details for Sauce Labs Backpack");
    expect(backpack).toHaveLength(2);
    expect(backpack.every((node) => node.duplicateRoleNameCount === 2)).toBe(true);
    expect(flatten(compacted.snapshot).find((node) => node.id === "n3"))
      .not.toHaveProperty("duplicateRoleNameCount");
  });

  it("does not leak runtime refs or hidden extraction selectors into the serialized observation", () => {
    const observation: Observation = {
      url: "https://www.saucedemo.com/inventory.html",
      snapshot: inventorySnapshot(),
      fields: {},
      observedAt: "2026-12-29T00:00:00.000Z",
    };
    const serialized = JSON.stringify(compactObservation(observation));
    expect(serialized).toContain("duplicateRoleNameCount");
    expect(serialized).not.toMatch(/@e\d+|\[ref=|"ref"|agent-browser/i);
    expect(serialized).not.toContain("inventory-item-name");
    expect(serialized).not.toContain("data-testid");
    expect(serialized).not.toContain("extraction");
  });
});

describe("proposer prompt duplicate role+name guidance", () => {
  it("tells the proposer to disambiguate marked duplicate (role, name) nodes on the first attempt", async () => {
    const seen = { prompts: [] as string[] };
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() {
        return {
          url: "https://www.saucedemo.com/inventory.html",
          snapshot: inventorySnapshot(),
          fields: {},
          observedAt: "2026-12-29T00:00:00.000Z",
          observationId: 1,
        };
      },
      async performAction() {
        return { status: "EXECUTED" as const };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        seen.prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        return {
          content: JSON.stringify({ status: "blocked", reason: "stop" }),
          structured: { status: "blocked", reason: "stop" },
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Open the Sauce Labs Backpack product details.",
      gaps: ["product.view_flow"],
      exposePlannedWritesToProposer: false,
    });

    const prompt = seen.prompts.join("\n");
    expect(prompt).toContain("duplicateRoleNameCount");
    expect(prompt).toMatch(/do not emit a bare \(role, name\)/i);
    expect(prompt).toMatch(/disambiguate on the first attempt/i);
    expect(prompt).toMatch(/observedNode|discriminator|description|context/i);
    expect(prompt).toMatch(/compact node selection/i);
    expect(prompt).toContain("<observation node id>");
    expect(prompt).not.toMatch(/@e\d+|\[ref=/);
    expect(prompt).not.toContain("plannedWrites");
    expect(prompt).not.toContain("inventory-item-name");
  });

  it("leads the turn-1 proposer prompt with compact node selection before the verbose action object", async () => {
    const seen = { prompts: [] as string[], userContents: [] as string[] };
    const session: ExplorationSession = {
      async start() { /* noop */ },
      async observe() {
        return {
          url: "https://www.saucedemo.com/inventory.html",
          snapshot: inventorySnapshot(),
          fields: {},
          observedAt: "2026-12-29T00:00:00.000Z",
          observationId: 1,
        };
      },
      async performAction() {
        return { status: "EXECUTED" as const };
      },
      async collectTrace() {
        return { explorationId: CONTEXT.explorationId, events: [] };
      },
      async close() { /* noop */ },
    };
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        seen.prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        seen.userContents.push(request.messages.map((m) => m.content).join("\n"));
        return {
          content: JSON.stringify({ status: "blocked", reason: "stop" }),
          structured: { status: "blocked", reason: "stop" },
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Open the Sauce Labs Backpack product details.",
      gaps: ["product.view_flow"],
      exposePlannedWritesToProposer: false,
    });

    const prompt = seen.prompts[0] ?? "";
    const turn = JSON.parse(seen.userContents[0] ?? "{}") as {
      responseRequirements?: string;
    };
    const requirements = turn.responseRequirements ?? "";
    const compactShape =
      '{"status":"action","gap":"<remainingGaps id>","node":"<observation node id>","kind":"click"|"fill"|...}';
    const compactIdx = requirements.indexOf(compactShape);
    const verboseIdx = requirements.indexOf("top-level action {");
    expect(requirements.length).toBeGreaterThan(0);
    expect(compactIdx).toBeGreaterThanOrEqual(0);
    expect(verboseIdx).toBeGreaterThan(compactIdx);
    expect(requirements).toMatch(/primary default/i);
    expect(requirements).toMatch(/fallback when no observed node id applies/i);
    expect(prompt).toMatch(/duplicateRoleNameCount/i);
    expect(prompt).toMatch(/compact node selection/i);
    expect(prompt).not.toMatch(/@e\d+|\[ref=/);
  });
});
