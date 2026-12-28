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
