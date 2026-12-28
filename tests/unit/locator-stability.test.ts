import { describe, expect, it } from "vitest";
import {
  checkLocatorAnchor,
  isDynamicDisplayValue,
  isEntityIdentifierAnchor,
} from "../../packages/contracts/src/locator-stability.js";

describe("shared locator stability (RFC §4.2 / G4)", () => {
  it("detects prefix currency values such as $29.99", () => {
    expect(isDynamicDisplayValue("$29.99")).toBe(true);
    expect(isDynamicDisplayValue("¥99.00")).toBe(true);
    expect(checkLocatorAnchor("$29.99", { kind: "description" }).ok)
      .toBe(false);
  });

  it("rejects order ids as direct target names", () => {
    expect(isEntityIdentifierAnchor("ORD-HISTORY-001")).toBe(true);
    expect(checkLocatorAnchor("ORD-HISTORY-001", { kind: "name" }).ok)
      .toBe(false);
    expect(checkLocatorAnchor("ORD-HISTORY-001", {
      kind: "accessible_name",
    }).ok).toBe(false);
  });

  it("allows an entity identifier as a scope_semantic description of the item itself", () => {
    expect(checkLocatorAnchor("ORD-HISTORY-001 待支付", {
      kind: "description",
    }).ok).toBe(true);
    expect(checkLocatorAnchor("ORD-HISTORY-001", {
      kind: "description",
    }).ok).toBe(true);
  });

  it("still rejects a dynamic price used as a scope_semantic description", () => {
    expect(checkLocatorAnchor("$29.99", { kind: "description" }).why)
      .toMatch(/currency/i);
  });
});
