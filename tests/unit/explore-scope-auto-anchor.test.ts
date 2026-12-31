import { describe, expect, it } from "vitest";
import {
  autoAnchorAmbiguousRoleName,
  resolveSemanticScope,
} from "../../packages/contracts/src/index.js";
import {
  AgentBrowserExplorationSession,
  type ExploreAction, type ExploreContext,
} from "../../packages/explorer/src/index.js";

const CATALOG = `
- main
  - heading "Products" [ref=e1]
  - list
    - listitem
      - heading "Sauce Labs Backpack" [ref=e2]
      - StaticText "$29.99"
      - button "Add to cart" [ref=e3]
    - listitem
      - heading "Sauce Labs Bike Light" [ref=e4]
      - StaticText "$9.99"
      - button "Add to cart" [ref=e5]
    - listitem
      - heading "Sauce Labs Fleece Jacket" [ref=e6]
      - StaticText "$49.99"
      - button "Add to cart" [ref=e7]
`;

const REFS = {
  e1: { role: "heading", name: "Products" },
  e2: { role: "heading", name: "Sauce Labs Backpack" },
  e3: { role: "button", name: "Add to cart" },
  e4: { role: "heading", name: "Sauce Labs Bike Light" },
  e5: { role: "button", name: "Add to cart" },
  e6: { role: "heading", name: "Sauce Labs Fleece Jacket" },
  e7: { role: "button", name: "Add to cart" },
};

function json(data: unknown) {
  return { code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "" };
}

function addToCartAction(intent: string): ExploreAction {
  return {
    intent,
    action: { kind: "click" },
    target: {
      scope: { app: "catalog-checkout" },
      semantic: {
        role: "button",
        accessible_name: "Add to cart",
        purpose: intent,
      },
      locatorCandidates: [{
        strategy: "role_name", role: "button", name: "Add to cart", exact: true,
      }],
    },
    expectedSideEffect: "L-WRITE",
  };
}

const CONTEXT: ExploreContext = {
  explorationId: "exp-auto-anchor",
  scenarioId: "checkout.happy_path",
  environment: "local",
  baseUrl: "http://127.0.0.1:4176/",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 2_000, steps: 8, wallClockMs: 20_000 },
  app: "catalog-checkout",
};

describe("automatic scope_semantic disambiguation on repeated card buttons", () => {
  it("auto-anchors an ambiguous Add to cart role_name to the uniquely named product card", () => {
    const result = autoAnchorAmbiguousRoleName(CATALOG, {
      role: "button",
      name: "Add to cart",
      contextText: "Add Sauce Labs Bike Light to the cart",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.locator).toMatchObject({
      strategy: "scope_semantic",
      role: "button",
      name: "Add to cart",
      description: "Sauce Labs Bike Light",
    });
    expect(result.locator.description).not.toBe("$9.99");
    const resolved = resolveSemanticScope(CATALOG, result.locator);
    expect(resolved).toMatchObject({ matches: 1, ref: "e5" });
  });

  it("fails closed when the action context does not uniquely name one card", () => {
    const unnamed = autoAnchorAmbiguousRoleName(CATALOG, {
      role: "button",
      name: "Add to cart",
      contextText: "click Add to cart",
    });
    expect(unnamed.ok).toBe(false);

    const both = autoAnchorAmbiguousRoleName(CATALOG, {
      role: "button",
      name: "Add to cart",
      contextText: "Add Sauce Labs Backpack and Sauce Labs Bike Light",
    });
    expect(both.ok).toBe(false);
  });

  it("never uses a dynamic price as the auto-anchor description", () => {
    const result = autoAnchorAmbiguousRoleName(CATALOG, {
      role: "button",
      name: "Add to cart",
      contextText: "Add the $29.99 item to the cart",
    });
    expect(result.ok).toBe(false);
  });

  it("exploration clicks the named card button and persists the synthesized scope_semantic locator", async () => {
    const commands: string[][] = [];
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      locateTimeoutMs: 0,
      plannedMatchMode: "resolved-target",
      plannedActions: [{
        actionKind: "click",
        target: { role: "button", accessibleName: "Add to cart" },
      }],
      policyRules: { writeTerms: ["Add to cart"] },
      runCommand: async (args) => {
        const cmd = args.slice(2);
        commands.push(cmd);
        if (cmd[0] === "get" && cmd[1] === "url") {
          return json({ url: CONTEXT.baseUrl });
        }
        if (cmd[0] === "snapshot") return json({ refs: REFS, snapshot: CATALOG });
        if (cmd[0] === "click") return { code: 0, stdout: "ok", stderr: "" };
        return { code: 0, stdout: "ok", stderr: "" };
      },
    });
    await session.start(CONTEXT);
    const result = await session.performAction(
      addToCartAction("Add Sauce Labs Backpack to the cart"));
    expect(result.status, result.reason).toBe("EXECUTED");
    expect(result.resolvedLocator).toMatchObject({
      strategy: "scope_semantic",
      description: "Sauce Labs Backpack",
      name: "Add to cart",
    });
    expect(commands.find((cmd) => cmd[0] === "click")).toEqual(["click", "@e3"]);
    await session.close();
  });

  it("still fails closed and never clicks the first match when the card is unnamed", async () => {
    const commands: string[][] = [];
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      locateTimeoutMs: 0,
      plannedMatchMode: "resolved-target",
      plannedActions: [{
        actionKind: "click",
        target: { role: "button", accessibleName: "Add to cart" },
      }],
      policyRules: { writeTerms: ["Add to cart"] },
      runCommand: async (args) => {
        const cmd = args.slice(2);
        commands.push(cmd);
        if (cmd[0] === "get" && cmd[1] === "url") {
          return json({ url: CONTEXT.baseUrl });
        }
        if (cmd[0] === "snapshot") return json({ refs: REFS, snapshot: CATALOG });
        if (cmd[0] === "click") return { code: 0, stdout: "ok", stderr: "" };
        return { code: 0, stdout: "ok", stderr: "" };
      },
    });
    await session.start(CONTEXT);
    const result = await session.performAction(addToCartAction("click Add to cart"));
    expect(result.status).toBe("PAUSED_FOR_HUMAN");
    expect(result.code).toBe("AMBIGUOUS");
    expect(result.matches).toBeGreaterThan(1);
    expect(commands.some((cmd) => cmd[0] === "click")).toBe(false);
    await session.close();
  });

  it("polls until an async card render makes the named Add to cart uniquely resolvable", async () => {
    let snapshots = 0;
    const commands: string[][] = [];
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      locateTimeoutMs: 800,
      locatePollMs: 20,
      plannedMatchMode: "resolved-target",
      plannedActions: [{
        actionKind: "click",
        target: { role: "button", accessibleName: "Add to cart" },
      }],
      policyRules: { writeTerms: ["Add to cart"] },
      runCommand: async (args) => {
        const cmd = args.slice(2);
        commands.push(cmd);
        if (cmd[0] === "get" && cmd[1] === "url") {
          return json({ url: CONTEXT.baseUrl });
        }
        if (cmd[0] === "snapshot") {
          snapshots += 1;
          if (snapshots < 3) {
            return json({
              refs: { e1: REFS.e1 },
              snapshot: '- main\n  - heading "Products" [ref=e1]\n',
            });
          }
          return json({ refs: REFS, snapshot: CATALOG });
        }
        if (cmd[0] === "click") return { code: 0, stdout: "ok", stderr: "" };
        return { code: 0, stdout: "ok", stderr: "" };
      },
    });
    await session.start(CONTEXT);
    const result = await session.performAction(
      addToCartAction("Add Sauce Labs Fleece Jacket to the cart"));
    expect(result.status, result.reason).toBe("EXECUTED");
    expect(snapshots).toBeGreaterThanOrEqual(3);
    expect(commands.find((cmd) => cmd[0] === "click")).toEqual(["click", "@e7"]);
    await session.close();
  });
});
