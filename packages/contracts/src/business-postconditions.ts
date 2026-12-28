/**
 * Trusted business postconditions (v0.2 PR 5).
 *
 * Evaluated after an executed action and before a gap may be marked
 * complete. The unguided proposer sees only `{ id, condition }`.
 * Missing evidence fails closed. A declared rejected value stops
 * exploration as BUSINESS_REJECTED.
 */
import type { LocatorCandidate } from "./index.js";
import type { BusinessRuleCondition } from "./business-preconditions.js";

export const BUSINESS_REJECTED = "BUSINESS_REJECTED";

export interface BusinessPostcondition {
  id: string;
  condition: string;
  extract: Record<string, LocatorCandidate>;
  success?: BusinessRuleCondition[];
  rejected?: BusinessRuleCondition[];
}

export interface VisibleBusinessPostcondition {
  id: string;
  condition: string;
}

export function visibleBusinessPostconditions(
  rules: BusinessPostcondition[] | undefined,
): VisibleBusinessPostcondition[] {
  return (rules ?? []).map((rule) => ({
    id: rule.id,
    condition: rule.condition,
  }));
}

function allowedValues(condition: BusinessRuleCondition): string[] {
  if (condition.one_of?.length) return condition.one_of;
  if (condition.equals !== undefined) return [condition.equals];
  return [];
}

function matchesCondition(
  condition: BusinessRuleCondition,
  evidence: Record<string, string | undefined>,
): boolean | "missing" {
  const actual = evidence[condition.field];
  if (actual === undefined || actual.trim() === "") return "missing";
  const allowed = allowedValues(condition);
  if (allowed.length === 0) return false;
  return allowed.includes(actual);
}

export function extractFieldsForPostconditions(
  rules: BusinessPostcondition[] | undefined,
): Record<string, LocatorCandidate> {
  const extract: Record<string, LocatorCandidate> = {};
  for (const rule of rules ?? []) {
    for (const [field, locator] of Object.entries(rule.extract)) {
      extract[field] = locator;
    }
  }
  return extract;
}

export function evaluateBusinessPostconditions(
  rules: BusinessPostcondition[] | undefined,
  evidence: Record<string, string | undefined>,
): {
  rejected: boolean;
  succeeded: boolean;
  missing: boolean;
  reason?: string;
} {
  if (!rules?.length) {
    return { rejected: false, succeeded: true, missing: false };
  }
  let missing = false;
  let succeeded = true;
  for (const rule of rules) {
    for (const condition of rule.rejected ?? []) {
      const matched = matchesCondition(condition, evidence);
      if (matched === "missing") {
        missing = true;
        continue;
      }
      if (matched) {
        return {
          rejected: true,
          succeeded: false,
          missing: false,
          reason: `${BUSINESS_REJECTED}: ${condition.field} is `
            + `${JSON.stringify(evidence[condition.field])} (rule ${rule.id})`,
        };
      }
    }
    for (const condition of rule.success ?? []) {
      const matched = matchesCondition(condition, evidence);
      if (matched === "missing") {
        missing = true;
        succeeded = false;
        continue;
      }
      if (!matched) succeeded = false;
    }
  }
  if (missing) {
    return {
      rejected: false,
      succeeded: false,
      missing: true,
      reason: "business postcondition evidence is missing",
    };
  }
  return { rejected: false, succeeded, missing: false };
}
