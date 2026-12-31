/**
 * Deterministic stable locator synthesis for an observed node.
 *
 * Priority:
 *  1. unique stable role_name
 *  2. unique stable test_id
 *  3. scope_semantic with the nearest stable unique anchor
 *  4. scope_semantic plus a descendant discriminator
 *
 * Positional indexes are never persisted identity. Dynamic display
 * values and entity identifiers reuse locator-stability.ts.
 */
import type { LocatorCandidate, LocatorDiscriminator } from "./index.js";
import { checkLocatorAnchor } from "./locator-stability.js";
import {
  matchesDiscriminator, parseSnapshotTree, resolveSemanticScopeTree,
  type SnapshotTreeNode,
} from "./semantic-scope.js";

export type LocatorSynthesisResult =
  | { ok: true; locator: LocatorCandidate }
  | { ok: false; reason: string };

export interface ObservedNodeRef {
  ref: string;
  testId?: string;
}

function walk(node: SnapshotTreeNode): SnapshotTreeNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function allNodes(roots: SnapshotTreeNode[]): SnapshotTreeNode[] {
  return roots.flatMap(walk);
}

function stableName(
  text: string | undefined, kind: "name" | "description",
): boolean {
  if (!text?.trim()) return false;
  return checkLocatorAnchor(text, { kind }).ok;
}

function uniqueRoleName(
  nodes: SnapshotTreeNode[], selected: SnapshotTreeNode,
): LocatorCandidate | undefined {
  if (!selected.name || !stableName(selected.name, "name")) return undefined;
  const hits = nodes.filter((n) =>
    n.role === selected.role && n.name === selected.name);
  if (hits.length !== 1 || hits[0] !== selected) return undefined;
  return {
    strategy: "role_name",
    role: selected.role,
    name: selected.name,
    exact: true,
  };
}

function descendantDiscriminators(
  selected: SnapshotTreeNode,
): LocatorDiscriminator[] {
  const out: LocatorDiscriminator[] = [];
  const seen = new Set<string>();
  for (const child of selected.children.flatMap(walk)) {
    const role = child.role === "statictext" ? "text"
      : child.role === "image" ? "img" : child.role;
    const candidates: LocatorDiscriminator[] = [];
    if (role) candidates.push({ role });
    if (role && child.name && stableName(child.name, "name")) {
      candidates.push({ role, name: child.name });
    }
    for (const disc of candidates) {
      const key = `${disc.role ?? ""}:${disc.name ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(disc);
    }
  }
  return out;
}

function nearestAnchors(
  selected: SnapshotTreeNode,
): string[] {
  const names: string[] = [];
  const consider = (text: string | undefined) => {
    if (!text || !stableName(text, "description")) return;
    if (!names.includes(text)) names.push(text);
  };
  for (const child of selected.children.flatMap(walk)) consider(child.name);
  for (let parent = selected.parent; parent; parent = parent.parent) {
    consider(parent.name);
    for (const sibling of parent.children) {
      consider(sibling.name);
      for (const nested of sibling.children.flatMap(walk)) {
        consider(nested.name);
      }
    }
  }
  return names;
}

function roleNameHits(
  roots: SnapshotTreeNode[], candidate: LocatorCandidate,
): SnapshotTreeNode[] {
  return allNodes(roots).filter((n) => {
    if (candidate.role && n.role !== candidate.role.toLowerCase()) return false;
    if (candidate.name !== undefined && n.name !== candidate.name) return false;
    return matchesDiscriminator(n, candidate);
  });
}

function resolvesTo(
  roots: SnapshotTreeNode[], candidate: LocatorCandidate, ref: string,
): boolean {
  if (candidate.strategy === "role_name") {
    const hits = roleNameHits(roots, candidate);
    return hits.length === 1 && hits[0]?.ref === ref;
  }
  if (candidate.strategy === "scope_semantic") {
    const resolved = resolveSemanticScopeTree(roots, candidate);
    return resolved.matches === 1 && resolved.ref === ref;
  }
  return candidate.strategy === "test_id";
}

/**
 * Synthesize a persisted locator for one snapshot ref. Returns
 * fail-closed when no unique stable identity exists.
 */
export function synthesizeStableLocator(
  snapshotText: string, selected: ObservedNodeRef,
): LocatorSynthesisResult {
  const roots = parseSnapshotTree(snapshotText);
  const nodes = allNodes(roots);
  const target = nodes.find((n) => n.ref === selected.ref);
  if (!target) {
    return { ok: false, reason: "selected node is not in the current snapshot" };
  }

  const roleName = uniqueRoleName(nodes, target);
  if (roleName && resolvesTo(roots, roleName, selected.ref)) {
    return { ok: true, locator: roleName };
  }

  if (selected.testId && stableName(selected.testId, "name")) {
    return {
      ok: true,
      locator: { strategy: "test_id", value: selected.testId },
    };
  }

  for (const description of nearestAnchors(target)) {
    const base: LocatorCandidate = {
      strategy: "scope_semantic",
      role: target.role,
      description,
      ...(target.name && stableName(target.name, "name")
        ? { name: target.name, exact: true } : {}),
    };
    if (resolvesTo(roots, base, selected.ref)) {
      return { ok: true, locator: base };
    }
    for (const discriminator of descendantDiscriminators(target)) {
      const withDisc: LocatorCandidate = { ...base, discriminator };
      if (resolvesTo(roots, withDisc, selected.ref)) {
        return { ok: true, locator: withDisc };
      }
    }
  }

  return {
    ok: false,
    reason: "no unique stable locator for the selected node; "
      + "indistinguishable controls cannot be persisted by position",
  };
}

export interface AutoAnchorInput {
  role: string;
  name: string;
  /** Intent, purpose, and any declared descriptions from the proposal.
   *  Used only to choose among already-matching repeated controls. */
  contextText: string;
}

function contextNamesAnchor(contextText: string, anchor: string): boolean {
  const haystack = contextText.trim();
  const needle = anchor.trim();
  if (!haystack || !needle) return false;
  return haystack.includes(needle);
}

/**
 * When a global role+name matches multiple card/list controls, try to
 * persist a unique `scope_semantic` locator anchored to the product
 * title / card container named in the action context.
 *
 * Fail-closed:
 *  - context names zero or several card anchors
 *  - the named card still contains more than one matching target
 *  - the only available anchors are dynamic values (prices, counts)
 * Never picks the first match.
 */
export function autoAnchorAmbiguousRoleName(
  snapshotText: string, input: AutoAnchorInput,
): LocatorSynthesisResult {
  const roots = parseSnapshotTree(snapshotText);
  const nodes = allNodes(roots);
  const role = input.role.toLowerCase();
  const hits = nodes.filter((node) =>
    node.role === role && node.name === input.name);
  if (hits.length <= 1) {
    return {
      ok: false,
      reason: "role_name is not ambiguous; container auto-anchor is unnecessary",
    };
  }

  const synthesized: Array<{
    ref: string; description: string; locator: LocatorCandidate;
  }> = [];
  for (const hit of hits) {
    if (!hit.ref) continue;
    const result = synthesizeStableLocator(snapshotText, { ref: hit.ref });
    if (!result.ok || result.locator.strategy !== "scope_semantic") continue;
    const description = result.locator.description ?? "";
    if (!stableName(description, "description")) continue;
    synthesized.push({
      ref: hit.ref, description, locator: result.locator,
    });
  }

  const named = synthesized.filter((entry) =>
    contextNamesAnchor(input.contextText, entry.description));
  const uniqueDescriptions = [...new Set(named.map((entry) => entry.description))];
  if (uniqueDescriptions.length !== 1) {
    return {
      ok: false,
      reason: "action context does not uniquely name one card or container anchor",
    };
  }
  const description = uniqueDescriptions[0] as string;
  const matched = named.filter((entry) => entry.description === description);
  const uniqueRefs = [...new Set(matched.map((entry) => entry.ref))];
  if (uniqueRefs.length !== 1 || !matched[0]) {
    return {
      ok: false,
      reason: "named card still resolves to multiple matching controls",
    };
  }
  const locator = matched[0].locator;
  if (!resolvesTo(roots, locator, matched[0].ref)) {
    return {
      ok: false,
      reason: "synthesized scope_semantic locator did not uniquely resolve",
    };
  }
  return { ok: true, locator };
}
