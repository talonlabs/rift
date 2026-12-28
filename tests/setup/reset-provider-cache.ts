import { beforeEach } from "vitest";
import { resetStructuredOutputCompatibilityCache } from "../../packages/explorer/src/provider.js";

beforeEach(() => {
  resetStructuredOutputCompatibilityCache();
});
