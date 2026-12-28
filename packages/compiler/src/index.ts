import { createHash } from "node:crypto";
import {
  checkLocatorAnchor,
  type Capability, type ExecutionPlan, type Lifecycle, type PlanStep,
  type Platform, type Recipe, type Scenario,
} from "@rift/contracts";

export const COMPILER_VERSION = "0.1.0";
export const ADAPTER_VERSION = "0.1.0";

/** Stable JSON: object keys sorted recursively, arrays keep order. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export function hashOf(value: unknown): string {
  return `sha256:${createHash("sha256").update(stableStringify(value)).digest("hex")}`;
}

export interface CompileInput {
  scenario: Scenario;
  capabilities: Map<string, Capability> | Record<string, Capability>;
  recipes: Recipe[];
  platform?: Platform;
  environment?: string;
  environmentProfile?: Record<string, unknown>;
  baseUrl?: string;
  /** Lifecycles allowed to enter the plan. Regression passes TESTED/STABLE
   *  (RFC §9.1); verify additionally allows the candidate's own recipe. */
  allowedLifecycles?: Lifecycle[];
  /** Recipe ids exempt from the lifecycle policy (the candidate under verify).
   *  The same exemption covers the health gate: verify must be able to
   *  compile a SUSPECT candidate's own recipe to re-prove it. */
  lifecycleExemptRecipeIds?: string[];
  generatedAt?: string;
}

/**
 * Hardening P1-2: actions are never inferred from the semantic role.
 * Guessing click-vs-wait_visible from `role` silently turns a knowledge
 * placeholder into a real (possibly destructive) click. An executable
 * step must declare `action` explicitly; a step without one must opt out
 * with `draft: true` or `executable: false`, in which case it is skipped
 * and never enters the plan. A recipe contributing zero executable steps
 * is a compile error (an empty plan segment would fake coverage).
 */
function isDraftStep(step: Recipe["steps"][number]): boolean {
  return step.draft === true || step.executable === false;
}

function selectRecipe(
  capability: Capability, recipes: Recipe[], platform: Platform,
): Recipe {
  const impl = (capability.implementations ?? []).find((i) => i.platform === platform);
  const byId = new Map(recipes.map((r) => [r.id, r]));
  if (impl) {
    const recipe = byId.get(impl.recipeId);
    if (!recipe) {
      throw new Error(`capability "${capability.id}" implementation references missing recipe "${impl.recipeId}"`);
    }
    return recipe;
  }
  const candidates = recipes
    .filter((r) => r.capabilityId === capability.id && r.platform === platform)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (candidates.length === 0) {
    throw new Error(`no ${platform} recipe for capability "${capability.id}"`);
  }
  if (candidates.length > 1) {
    throw new Error(
      `multiple ${platform} recipes for capability "${capability.id}": ${candidates.map((r) => r.id).join(", ")} (declare implementations to choose)`);
  }
  return candidates[0] as Recipe;
}

/**
 * Scenario + Capability + Recipe + environment -> ExecutionPlan/DAG (§5).
 * Deterministic: same inputs (incl. generatedAt) produce byte-identical JSON.
 */
export function compileScenario(input: CompileInput): ExecutionPlan {
  const platform = input.platform ?? input.scenario.platform ?? "web";
  const caps = input.capabilities instanceof Map
    ? input.capabilities : new Map(Object.entries(input.capabilities));
  const allowed = input.allowedLifecycles ?? ["TESTED", "STABLE"];
  const exempt = new Set(input.lifecycleExemptRecipeIds ?? []);
  const capabilityRefs = input.scenario.capabilities.map((c) =>
    typeof c === "string" ? { id: c } : c);
  const capabilityIds = capabilityRefs.map((c) => c.id);
  const steps: PlanStep[] = [];
  const recipeVersions: Array<{ id: string; version: string }> = [];
  for (const ref of capabilityRefs) {
    const capabilityId = ref.id;
    // Phase 4: a capability ref may pin its platform (Web + API evidence
    // cross-validation, RFC §7.2); otherwise the scenario default applies.
    const stepPlatform = ref.platform ?? platform;
    const capability = caps.get(capabilityId);
    if (!capability) throw new Error(`scenario references missing capability "${capabilityId}"`);
    const recipe = selectRecipe(capability, input.recipes, stepPlatform);
    if (!allowed.includes(recipe.lifecycle) && !exempt.has(recipe.id)) {
      throw new Error(
        `recipe "${recipe.id}" is ${recipe.lifecycle}; only ${allowed.join("/")} recipes may run unattended (RFC §9.1) — verify the candidate first`);
    }
    // Health gate (RFC-0002 §3.6 reuse policy, same decision as
    // KnowledgeRegistry.resolve): lifecycle STABLE/TESTED does not imply
    // currently healthy. SUSPECT/BROKEN recipes never enter an ordinary
    // Execution Plan, on either selection path (explicit implementations
    // or auto-select) — compile must not bypass what resolve refused.
    // Compat policy: a missing `health` field means HEALTHY. This is the
    // pre-existing convention (schema health is optional; healthReport
    // defaults missing to HEALTHY; resolve treats missing as usable) and
    // is now stated explicitly rather than assumed. Any health degradation
    // must be recorded explicitly as AGING/SUSPECT/BROKEN to take effect.
    const health = recipe.health ?? "HEALTHY";
    if ((health === "SUSPECT" || health === "BROKEN") && !exempt.has(recipe.id)) {
      throw new Error(
        `recipe "${recipe.id}" is ${recipe.lifecycle} but health ${health}; `
        + "unhealthy knowledge must not enter an Execution Plan "
        + "(repair or re-verify first)");
    }
    if (!recipeVersions.some((r) => r.id === recipe.id)) {
      recipeVersions.push({ id: recipe.id, version: recipe.version });
    }
    let contributed = 0;
    for (const step of recipe.steps) {
      // Draft / non-executable steps are skipped (see isDraftStep).
      if (isDraftStep(step)) continue;
      if (!step.action) {
        throw new Error(
          `recipe "${recipe.id}" step "${step.step_key}" has no explicit action; `
          + "action inference from the semantic role is not allowed — declare "
          + "action, or mark the step draft: true / executable: false");
      }
      const index = steps.length;
      contributed += 1;
      steps.push({
        index, step_key: step.step_key, capabilityId,
        recipeId: recipe.id, recipeVersion: recipe.version,
        platform: recipe.platform, adapter: recipe.adapter,
        scope: step.scope, semantic: step.semantic,
        locator_candidates: step.locator_candidates,
        ...(step.disambiguation ? { disambiguation: step.disambiguation } : {}),
        ...(step.business_preconditions?.length
          ? { business_preconditions: step.business_preconditions } : {}),
        action: step.action, assertions: step.assertions,
        dependsOn: index === 0 ? [] : [index - 1],
      });
    }
    if (contributed === 0) {
      throw new Error(
        `recipe "${recipe.id}" contributes no executable steps (all steps are `
        + "draft/non-executable or the recipe has no steps); refusing to "
        + "compile an empty plan segment");
    }
  }
  const platformsUsed = [...new Set(steps.map((s) => s.platform))];
  const requiredCapabilities = [
    ...(platformsUsed.includes("web") ? ["semantic_locator", "screenshot"] : []),
    ...(platformsUsed.includes("ios") || platformsUsed.includes("android")
      ? ["semantic_locator", "screenshot", "device"] : []),
    ...(platformsUsed.includes("api") ? ["http"] : []),
    ...(platformsUsed.includes("performance") ? ["load_test"] : []),
  ];
  // Phase 5: aggregate the performance load profile/thresholds declared on
  // recipe steps (first declaration wins; thresholds merge, later wins).
  const loadSteps = steps.filter((s) => s.action.load);
  const performance = platformsUsed.includes("performance") ? {
    load: loadSteps[0]?.action.load ?? {},
    thresholds: Object.assign({}, ...loadSteps.map((s) => s.action.load?.thresholds ?? {})),
  } : undefined;
  return {
    scenarioId: input.scenario.id, platform,
    ...(input.environment ? { environment: input.environment } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    capabilities: capabilityIds,
    assertions: [...input.scenario.assertions],
    steps,
    requiredCapabilities,
    ...(performance ? { performance } : {}),
    provenance: {
      scenario_hash: hashOf(input.scenario),
      recipe_versions: recipeVersions,
      compiler_version: COMPILER_VERSION,
      adapter_version: ADAPTER_VERSION,
      environment_profile_hash: hashOf(input.environmentProfile ?? {}),
      generated_at: input.generatedAt ?? new Date().toISOString(),
    },
  };
}

/** G4 (RFC §10.5): reject locators anchored on dynamic display values —
 *  prices, balances, percentages, times, dates, bare numbers — unless the
 *  candidate declares an explicit business_anchor (§4.3). Shared with
 *  exploration proposal validation via @rift/contracts. Entity
 *  identifiers (ORD-*) are rejected as direct target names and allowed
 *  as a scope_semantic description of the item itself. */
export interface DynamicAnchorFinding { step_key: string; anchor: string; why: string; }
export function checkDynamicValueAnchors(recipe: Recipe): {
  ok: boolean; findings: DynamicAnchorFinding[];
} {
  const findings: DynamicAnchorFinding[] = [];
  for (const step of recipe.steps) {
    const anchors: Array<{
      text: string; declared: boolean;
      kind: "name" | "description" | "accessible_name";
    }> = [];
    for (const cand of step.locator_candidates) {
      if (cand.name) {
        anchors.push({
          text: cand.name, declared: Boolean(cand.business_anchor), kind: "name",
        });
      }
      if (cand.description) {
        anchors.push({
          text: cand.description, declared: Boolean(cand.business_anchor),
          kind: cand.strategy === "scope_semantic" ? "description" : "name",
        });
      }
      if (cand.discriminator?.name) {
        anchors.push({
          text: cand.discriminator.name,
          declared: Boolean(cand.business_anchor),
          kind: "name",
        });
      }
    }
    if (step.semantic.accessible_name) {
      anchors.push({
        text: step.semantic.accessible_name, declared: false,
        kind: "accessible_name",
      });
    }
    for (const { text, declared, kind } of anchors) {
      const checked = checkLocatorAnchor(text, {
        kind, businessAnchor: declared,
      });
      if (!checked.ok && checked.why
        && !findings.some((f) => f.step_key === step.step_key && f.anchor === text)) {
        findings.push({ step_key: step.step_key, anchor: text, why: checked.why });
      }
    }
  }
  return { ok: findings.length === 0, findings };
}
