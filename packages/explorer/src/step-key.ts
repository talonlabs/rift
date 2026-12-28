/**
 * Recipe schema identifier rule used by step_key, recipe id,
 * capabilityId, and related fields: `^[a-z0-9][a-z0-9._-]+$`.
 * Model-supplied step keys are untrusted; exploration must emit
 * only schema-valid keys so verify/promote never see uppercase or
 * otherwise illegal identifiers.
 */
export const RECIPE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]+$/;

export function isValidRecipeId(value: unknown): value is string {
  return typeof value === "string" && RECIPE_ID_PATTERN.test(value);
}

function sanitizeRecipeId(raw: string): string {
  const lowered = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, ".");
  const stripped = lowered.replace(/^[^a-z0-9]+/, "");
  return stripped.replace(/[._-]{2,}/g, (run) => run[0] ?? ".");
}

/**
 * Deterministic recipe-schema identifier. Lowercases, replaces
 * characters outside `[a-z0-9._-]` with `.`, strips leading
 * non-`[a-z0-9]` characters, collapses repeated separators, and
 * falls back to the normalized `fallback` when the result is
 * shorter than 2 characters or still fails the recipe pattern.
 */
export function normalizeStepKey(raw: string, fallback: string): string {
  const candidate = sanitizeRecipeId(raw);
  if (candidate.length >= 2 && RECIPE_ID_PATTERN.test(candidate)) {
    return candidate;
  }
  const normalizedFallback = sanitizeRecipeId(fallback);
  if (normalizedFallback.length >= 2
    && RECIPE_ID_PATTERN.test(normalizedFallback)) {
    return normalizedFallback;
  }
  return "explore.step";
}
