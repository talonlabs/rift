import { describe, expect, it } from "vitest";
import {
  parseSnapshotTree,
  resolveSemanticScope,
  synthesizeStableLocator,
} from "../../packages/contracts/src/index.js";

const SAUCE_INVENTORY = `
- main
  - heading "Products" [ref=e1]
  - list
    - listitem
      - button "View details for Sauce Labs Backpack" [ref=e2]
        - img "Sauce Labs Backpack"
      - button "View details for Sauce Labs Backpack" [ref=e3]
        - StaticText "Sauce Labs Backpack"
      - StaticText "$29.99"
      - button "Add to cart" [ref=e4]
    - listitem
      - button "View details for Sauce Labs Bike Light" [ref=e5]
        - img "Sauce Labs Bike Light"
      - button "View details for Sauce Labs Bike Light" [ref=e6]
        - StaticText "Sauce Labs Bike Light"
      - StaticText "$9.99"
      - button "Add to cart" [ref=e7]
`;

const INDISTINGUISHABLE = `
- main
  - button "Save" [ref=e1]
  - button "Save" [ref=e2]
`;

describe("stable locator synthesis", () => {
  it("synthesizes a unique locator for the Sauce Demo image control", () => {
    const result = synthesizeStableLocator(SAUCE_INVENTORY, { ref: "e2" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.locator.strategy).toBe("scope_semantic");
    expect(result.locator.description).toBe("Sauce Labs Backpack");
    expect(result.locator.discriminator).toMatchObject({ role: "img" });
    expect(JSON.stringify(result.locator)).not.toMatch(/"n\d+"/);
    expect(result.locator).not.toHaveProperty("index");
    expect(result.locator).not.toHaveProperty("nth");
    const resolved = resolveSemanticScope(SAUCE_INVENTORY, result.locator);
    expect(resolved).toMatchObject({ matches: 1, ref: "e2" });
  });

  it("synthesizes a unique locator for the Sauce Demo title control", () => {
    const result = synthesizeStableLocator(SAUCE_INVENTORY, { ref: "e3" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const resolved = resolveSemanticScope(SAUCE_INVENTORY, result.locator);
    expect(resolved).toMatchObject({ matches: 1, ref: "e3" });
    expect(result.locator.discriminator?.role).not.toBe("img");
  });

  it("does not persist a positional index when two controls are indistinguishable", () => {
    const result = synthesizeStableLocator(INDISTINGUISHABLE, { ref: "e1" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/unique stable locator|indistinguishable|no unique/i);
  });

  it("prefers unique stable role_name over weaker strategies", () => {
    const snapshot = `
- main
  - button "Open Menu" [ref=e1]
  - button "Add to cart" [ref=e2]
`;
    const result = synthesizeStableLocator(snapshot, { ref: "e1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.locator).toMatchObject({
      strategy: "role_name", role: "button", name: "Open Menu", exact: true,
    });
  });

  it("rejects a dynamic price as a synthesized anchor", () => {
    const snapshot = `
- main
  - listitem
    - heading "$29.99" [ref=e1]
    - button "Open" [ref=e2]
`;
    const result = synthesizeStableLocator(snapshot, { ref: "e2" });
    if (result.ok) {
      expect(result.locator.description).not.toBe("$29.99");
      expect(result.locator.name).not.toBe("$29.99");
    }
    const tree = parseSnapshotTree(snapshot);
    expect(tree.length).toBeGreaterThan(0);
  });
});
