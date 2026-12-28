/**
 * Shared locator-anchor stability (RFC §4.2 / G4).
 *
 * Dynamic display values (prices, counts, dates, times) must not
 * anchor a locator unless a business_anchor is declared. Entity
 * identifiers such as ORD-* are rejected as direct target names
 * because they identify a record, not the control being actuated.
 * The same identifier is allowed as a scope_semantic description
 * when it identifies the item/row that contains the target.
 *
 * Prefix currency values such as "$29.99" are dynamic even when the
 * digits follow the symbol.
 */

export type LocatorAnchorKind = "name" | "description" | "accessible_name";

export interface LocatorAnchorCheck {
  ok: boolean;
  why?: string;
}

const DYNAMIC_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /[¥$€£]\s*\d/, why: "currency amount" },
  { re: /\d+(\.\d+)?\s*(元|¥|\$)/, why: "currency amount" },
  { re: /\d+(\.\d+)?\s*%/, why: "percentage" },
  { re: /\b\d{1,2}:\d{2}(:\d{2})?\b/, why: "time of day" },
  { re: /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/, why: "date" },
  { re: /^\s*\d+(\.\d+)?\s*$/, why: "bare number" },
  // Conduit favorite button: accessible name "( 0 )" -> "( 1 )" after
  // favoriting; the count is mutable state, not identity.
  { re: /\(\s*\d+\s*\)/, why: "parenthesised mutable count" },
  { re: /(余额|价格|金额|总价|balance|price|amount|total)[^\d]{0,6}\d/i, why: "labelled dynamic amount" },
  { re: /共\s*\d+\s*[件个条]/, why: "mutable quantity" },
];

/** Order / record identifiers used as labels, not control names. */
const ENTITY_IDENTIFIER = /ORD[-_]\w+/;

export function isDynamicDisplayValue(text: string): boolean {
  return DYNAMIC_PATTERNS.some(({ re }) => re.test(text));
}

export function isEntityIdentifierAnchor(text: string): boolean {
  return ENTITY_IDENTIFIER.test(text);
}

export function dynamicAnchorWhy(text: string): string | undefined {
  for (const { re, why } of DYNAMIC_PATTERNS) {
    if (re.test(text)) return why;
  }
  return undefined;
}

/**
 * Check one locator anchor. `kind: "description"` is the
 * scope_semantic item anchor: an entity identifier may identify
 * that item. Direct target names and accessible names may not.
 */
export function checkLocatorAnchor(
  text: string,
  options: { kind: LocatorAnchorKind; businessAnchor?: boolean },
): LocatorAnchorCheck {
  if (!text || options.businessAnchor) return { ok: true };
  const dynamic = dynamicAnchorWhy(text);
  if (dynamic) return { ok: false, why: dynamic };
  if (options.kind !== "description" && isEntityIdentifierAnchor(text)) {
    return { ok: false, why: "entity identifier" };
  }
  return { ok: true };
}
