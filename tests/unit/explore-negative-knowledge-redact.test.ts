import { describe, expect, it } from "vitest";
import { normalizePriorNegativeKnowledge } from "../../packages/explorer/src/index.js";

describe("prior negative-knowledge redaction before truncation", () => {
  it("redacts a URL userinfo secret that straddles the 240-character cap", () => {
    const prefix = "n".repeat(225);
    const secretUrl = "https://alice:s3cret-token@checkout.example.test/orders";
    const raw = `${prefix}${secretUrl} trailing notes that exceed the cap`;
    expect(raw.length).toBeGreaterThan(240);
    expect(raw.slice(0, 240)).toContain("alice");

    const [record] = normalizePriorNegativeKnowledge([{
      gap: `${prefix}${secretUrl}`,
      reason: `${prefix}${secretUrl}`,
      tried: [`${prefix}${secretUrl}`],
    }]);

    expect(record).toBeDefined();
    expect(record?.gap).not.toContain("alice");
    expect(record?.gap).not.toContain("s3cret-token");
    expect(record?.reason).not.toContain("alice");
    expect(record?.reason).not.toContain("s3cret-token");
    expect(record?.tried?.[0]).not.toContain("alice");
    expect(record?.tried?.[0]).not.toContain("s3cret-token");
  });

  it("redacts a ghp_ token that straddles the 240-character cap", () => {
    const prefix = "n".repeat(210);
    const token = `ghp_${"A".repeat(40)}`;
    const raw = `${prefix}${token} leftover`;
    expect(raw.slice(0, 240)).toContain("ghp_");
    expect(raw.slice(0, 240)).not.toContain(token);

    const [record] = normalizePriorNegativeKnowledge([{
      gap: "checkout.complete",
      reason: raw,
      tried: [raw],
    }]);

    expect(record?.reason).not.toContain("ghp_");
    expect(record?.reason).not.toContain(token);
    expect(record?.tried?.[0]).not.toContain("ghp_");
    expect(record?.tried?.[0]).not.toContain(token);
    expect(record?.reason).toContain("<redacted>");
  });
});
