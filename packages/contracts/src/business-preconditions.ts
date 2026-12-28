/**
 * Trusted business preconditions (v0.2 PR 4).
 *
 * Scenario `business_rules` are human-declared. The unguided proposer
 * sees only `{ id, condition }` — never extract locators, planned
 * write targets, or containers. Exploration, independent verify, and
 * zero-LLM regression evaluate the same conditions against live page
 * evidence. Missing evidence fails closed.
 */
import type { LocatorCandidate } from "./index.js";

export const PRECONDITION_FAILED = "PRECONDITION_FAILED";

export interface BusinessRuleApplyTo {
  action_kind?: string;
  accessible_name?: string;
  role?: string;
  step_key?: string;
}

export interface BusinessRuleCondition {
  field: string;
  equals?: string;
  one_of?: string[];
}

/** Human-declared scenario business rule. Extract locators and
 *  applies_to stay inside the trusted framework path. */
export interface BusinessRule {
  id: string;
  /** Model-visible business condition. Must not contain target labels
   *  or container names. */
  condition: string;
  applies_to?: BusinessRuleApplyTo[];
  conditions: BusinessRuleCondition[];
  extract: Record<string, LocatorCandidate>;
}

/** Persisted on a candidate/recipe step so verify and regression
 *  enforce the same rule without consulting the original scenario. */
export interface BusinessPrecondition {
  id: string;
  conditions: BusinessRuleCondition[];
  extract: Record<string, LocatorCandidate>;
}

export interface VisibleBusinessRule {
  id: string;
  condition: string;
}

export interface BusinessActionIdentity {
  kind: string;
  accessibleName?: string;
  role?: string;
  stepKey?: string;
}

const WRITE_KINDS = new Set(["click", "fill", "press"]);

export function visibleBusinessRules(
  rules: BusinessRule[] | undefined,
): VisibleBusinessRule[] {
  return (rules ?? []).map((rule) => ({
    id: rule.id,
    condition: rule.condition,
  }));
}

export function persistedPreconditions(
  rules: BusinessRule[],
): BusinessPrecondition[] {
  return rules.map((rule) => ({
    id: rule.id,
    conditions: rule.conditions.map((condition) => ({ ...condition })),
    extract: Object.fromEntries(
      Object.entries(rule.extract).map(([field, locator]) => [
        field, { ...locator },
      ]),
    ),
  }));
}

function applyToMatches(
  apply: BusinessRuleApplyTo,
  action: BusinessActionIdentity,
): boolean {
  if (apply.action_kind && apply.action_kind !== action.kind) return false;
  if (apply.accessible_name
    && apply.accessible_name !== action.accessibleName) {
    return false;
  }
  if (apply.role
    && apply.role.toLowerCase() !== (action.role ?? "").toLowerCase()) {
    return false;
  }
  // step_key is an additional constraint only when the caller knows it
  // (candidate generation / compiled steps). Unguided exploration
  // matches on resolved accessible name, role, and action kind.
  if (apply.step_key && action.stepKey && apply.step_key !== action.stepKey) {
    return false;
  }
  return true;
}

/** Rules that apply to this action. A rule with no applies_to covers
 *  every write. Reads never consume write preconditions. */
export function businessRulesForAction(
  rules: BusinessRule[] | undefined,
  action: BusinessActionIdentity,
): BusinessRule[] {
  if (!rules?.length) return [];
  return rules.filter((rule) => {
    const applies = rule.applies_to;
    if (!applies || applies.length === 0) return WRITE_KINDS.has(action.kind);
    return applies.some((entry) => applyToMatches(entry, action));
  });
}

export function preconditionsForStep(
  rules: BusinessRule[] | undefined,
  action: BusinessActionIdentity,
): BusinessPrecondition[] {
  return persistedPreconditions(businessRulesForAction(rules, action));
}

function allowedValues(condition: BusinessRuleCondition): string[] {
  if (condition.one_of?.length) return condition.one_of;
  if (condition.equals !== undefined) return [condition.equals];
  return [];
}

export function evaluateBusinessPreconditions(
  rules: Array<Pick<BusinessPrecondition, "id" | "conditions">>,
  evidence: Record<string, string | undefined>,
): { ok: true } | { ok: false; code: typeof PRECONDITION_FAILED; reason: string } {
  for (const rule of rules) {
    for (const condition of rule.conditions) {
      const actual = evidence[condition.field];
      if (actual === undefined || actual.trim() === "") {
        return {
          ok: false,
          code: PRECONDITION_FAILED,
          reason: `${PRECONDITION_FAILED}: missing evidence for `
            + `"${condition.field}" (rule ${rule.id})`,
        };
      }
      const allowed = allowedValues(condition);
      if (allowed.length === 0) {
        return {
          ok: false,
          code: PRECONDITION_FAILED,
          reason: `${PRECONDITION_FAILED}: rule ${rule.id} field `
            + `"${condition.field}" declares no eligible value`,
        };
      }
      if (!allowed.includes(actual)) {
        return {
          ok: false,
          code: PRECONDITION_FAILED,
          reason: `${PRECONDITION_FAILED}: ${condition.field} is `
            + `${JSON.stringify(actual)}; eligible `
            + `${allowed.map((value) => JSON.stringify(value)).join(" or ")} `
            + `(rule ${rule.id})`,
        };
      }
    }
  }
  return { ok: true };
}

export function extractFieldsForPreconditions(
  rules: Array<Pick<BusinessPrecondition, "extract" | "conditions">>,
): Record<string, LocatorCandidate> {
  const extract: Record<string, LocatorCandidate> = {};
  for (const rule of rules) {
    for (const condition of rule.conditions) {
      const locator = rule.extract[condition.field];
      if (locator) extract[condition.field] = locator;
    }
  }
  return extract;
}
