import type { LocatorCandidate, Platform, Recipe, Scenario } from "@rift/contracts";
import { checkRunnerExtraction } from "@rift/runner-protocol";
import type { Project } from "../project.js";

function candidateProblems(
  platform: Platform | string, field: string, candidate: LocatorCandidate,
  where: string,
): string[] {
  const checked = checkRunnerExtraction(platform, candidate);
  if (checked.ok) return [];
  return [`${where} extract field "${field}": ${checked.message}`];
}

function recipeExtractProblems(recipe: Recipe, file: string): string[] {
  const problems: string[] = [];
  for (const step of recipe.steps ?? []) {
    const extract = step.action?.extract ?? {};
    for (const [field, candidate] of Object.entries(extract)) {
      problems.push(...candidateProblems(
        recipe.platform, field, candidate,
        `${file} step "${step.step_key}"`));
    }
    for (const rule of step.business_preconditions ?? []) {
      for (const [field, candidate] of Object.entries(rule.extract ?? {})) {
        problems.push(...candidateProblems(
          recipe.platform, field, candidate,
          `${file} step "${step.step_key}" business_preconditions.${rule.id}`));
      }
    }
  }
  return problems;
}

function scenarioExtractProblems(scenario: Scenario, file: string): string[] {
  const problems: string[] = [];
  const platform = scenario.platform ?? "web";
  for (const [id, spec] of Object.entries(scenario.assertion_specs ?? {})) {
    for (const [field, candidate] of Object.entries(spec.extract ?? {})) {
      problems.push(...candidateProblems(
        platform, field, candidate,
        `${file} assertion_specs.${id}`));
    }
  }
  for (const rule of scenario.business_rules ?? []) {
    for (const [field, candidate] of Object.entries(rule.extract ?? {})) {
      problems.push(...candidateProblems(
        platform, field, candidate,
        `${file} business_rules.${rule.id}`));
    }
  }
  return problems;
}

/** Reject extraction locators the selected runner cannot execute. */
export function extractionPreflightProblems(
  project: Project, opts: { scenarioId?: string } = {},
): string[] {
  const problems: string[] = [];
  for (const recipe of project.recipes) {
    problems.push(...recipeExtractProblems(recipe.data, recipe.file));
  }
  for (const candidate of project.candidates) {
    const recipe = candidate.data.recipe;
    if (recipe) problems.push(...recipeExtractProblems(recipe, candidate.file));
  }
  for (const scenario of project.scenarios) {
    if (opts.scenarioId && scenario.data.id !== opts.scenarioId) continue;
    problems.push(...scenarioExtractProblems(scenario.data, scenario.file));
  }
  return problems;
}
