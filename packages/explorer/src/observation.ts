/**
 * Compact exploration observations (v0.2 PR 7).
 *
 * Large pages are capped before they enter the proposer prompt.
 * Actionable nodes and their surrounding item context are kept first.
 * Repeated interactive (role, accessible name) pairs are annotated
 * with duplicateRoleNameCount. Truncation is recorded on the
 * observation and in the trace; runtime browser refs never appear here.
 */
import type { Observation, SemanticNode } from "./index.js";

export type { Observation };

export const ACTIONABLE_OBSERVATION_ROLES = new Set([
  "button", "link", "textbox", "checkbox", "radio", "combobox",
  "menuitem", "tab", "switch", "searchbox", "slider", "option",
  "listbox", "spinbutton", "menuitemcheckbox", "menuitemradio",
]);

/** Soft cap on nodes kept in a proposer observation. */
export const OBSERVATION_NODE_CAP = 48;
/** Soft cap on serialized snapshot characters. */
export const OBSERVATION_CHAR_CAP = 8_000;

export interface ObservationTruncation {
  truncated: boolean;
  originalNodeCount: number;
  keptNodeCount: number;
  originalChars: number;
  keptChars: number;
  prioritizedActionable: number;
  reason?: string;
}

export interface CompactObservationResult {
  snapshot: SemanticNode[];
  truncation: ObservationTruncation;
}

interface IndexedNode {
  node: SemanticNode;
  parent?: IndexedNode;
  children: IndexedNode[];
  depth: number;
  order: number;
}

function flattenObservation(nodes: SemanticNode[]): SemanticNode[] {
  return nodes.flatMap((node) => [node, ...flattenObservation(node.children ?? [])]);
}

export function countObservationNodes(nodes: SemanticNode[]): number {
  return flattenObservation(nodes).length;
}

function snapshotChars(nodes: SemanticNode[]): number {
  return JSON.stringify(nodes).length;
}

function isActionable(node: SemanticNode): boolean {
  return ACTIONABLE_OBSERVATION_ROLES.has(node.role.toLowerCase());
}

/** Case/whitespace fold used when grouping observed (role, name)
 *  pairs. Role matching is already case-insensitive; collapsing
 *  whitespace keeps "Save  item" and "save item" in the same
 *  ambiguity group the proposer must disambiguate. */
export function normalizeObservedRoleName(
  role: string, accessibleName: string,
): string {
  const fold = (value: string): string =>
    value.trim().replace(/\s+/g, " ").toLowerCase();
  return `${fold(role)}\0${fold(accessibleName)}`;
}

function copySemanticNode(
  node: SemanticNode,
  children: SemanticNode[] | undefined,
  duplicateRoleNameCount?: number,
): SemanticNode {
  return {
    ...(node.id ? { id: node.id } : {}),
    role: node.role,
    ...(node.accessibleName ? { accessibleName: node.accessibleName } : {}),
    ...(node.container ? { container: node.container } : {}),
    ...(duplicateRoleNameCount !== undefined && duplicateRoleNameCount >= 2
      ? { duplicateRoleNameCount } : {}),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

/**
 * Mark interactive nodes whose normalized (role, accessible name)
 * repeats in this snapshot. Unique nodes stay unannotated. Runtime
 * refs and extraction selectors never enter this copy.
 */
export function annotateDuplicateRoleNames(
  nodes: SemanticNode[],
): SemanticNode[] {
  const counts = new Map<string, number>();
  const countWalk = (list: SemanticNode[]): void => {
    for (const node of list) {
      const name = node.accessibleName?.trim();
      if (isActionable(node) && name) {
        const key = normalizeObservedRoleName(node.role, node.accessibleName ?? "");
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (node.children?.length) countWalk(node.children);
    }
  };
  countWalk(nodes);

  const annotateWalk = (list: SemanticNode[]): SemanticNode[] =>
    list.map((node) => {
      const children = node.children?.length
        ? annotateWalk(node.children) : undefined;
      const name = node.accessibleName?.trim();
      const count = isActionable(node) && name
        ? counts.get(normalizeObservedRoleName(
          node.role, node.accessibleName ?? "")) ?? 0
        : 0;
      return copySemanticNode(
        node, children, count >= 2 ? count : undefined);
    });
  return annotateWalk(nodes);
}

const MAIN_LANDMARK_ROLES = new Set(["main", "article"]);
const NAV_LANDMARK_ROLES = new Set([
  "navigation", "nav", "complementary", "banner", "contentinfo",
]);

type LandmarkKind = "main" | "nav" | "other";

function landmarkKind(item: IndexedNode): LandmarkKind {
  let current: IndexedNode | undefined = item;
  let sawNav = false;
  while (current) {
    const role = current.node.role.toLowerCase();
    if (MAIN_LANDMARK_ROLES.has(role)) return "main";
    if (NAV_LANDMARK_ROLES.has(role)) sawNav = true;
    current = current.parent;
  }
  return sawNav ? "nav" : "other";
}

function keepActionable(
  keep: Set<IndexedNode>,
  items: IndexedNode[],
  roots: IndexedNode[],
  nodeCap: number,
  charCap: number,
): void {
  for (const item of items) {
    if (tryAddBatch(keep, itemContext(item), roots, nodeCap, charCap)) {
      continue;
    }
    tryAddBatch(keep, ancestorsAndSelf(item), roots, nodeCap, charCap);
  }
}

function indexTree(nodes: SemanticNode[]): IndexedNode[] {
  const roots: IndexedNode[] = [];
  let order = 0;
  const visit = (
    node: SemanticNode, parent: IndexedNode | undefined, depth: number,
  ): IndexedNode => {
    const indexed: IndexedNode = {
      node, parent, children: [], depth, order: order++,
    };
    indexed.children = (node.children ?? []).map((child) =>
      visit(child, indexed, depth + 1));
    return indexed;
  };
  for (const node of nodes) roots.push(visit(node, undefined, 0));
  return roots;
}

function walkIndexed(roots: IndexedNode[]): IndexedNode[] {
  const out: IndexedNode[] = [];
  const visit = (node: IndexedNode): void => {
    out.push(node);
    for (const child of node.children) visit(child);
  };
  for (const root of roots) visit(root);
  return out;
}

function rebuild(nodes: IndexedNode[], keep: Set<IndexedNode>): SemanticNode[] {
  const out: SemanticNode[] = [];
  for (const indexed of nodes) {
    if (!keep.has(indexed)) {
      out.push(...rebuild(indexed.children, keep));
      continue;
    }
    const children = rebuild(indexed.children, keep);
    out.push(copySemanticNode(
      indexed.node,
      children.length > 0 ? children : undefined,
    ));
  }
  return out;
}

function underCaps(
  snapshot: SemanticNode[],
  nodeCap: number,
  charCap: number,
): boolean {
  return countObservationNodes(snapshot) <= nodeCap
    && snapshotChars(snapshot) <= charCap;
}

function ancestorsAndSelf(item: IndexedNode): IndexedNode[] {
  const batch: IndexedNode[] = [];
  let current: IndexedNode | undefined = item;
  while (current) {
    batch.push(current);
    current = current.parent;
  }
  return batch;
}

function itemContext(item: IndexedNode): IndexedNode[] {
  const batch = ancestorsAndSelf(item);
  if (item.parent) {
    for (const sibling of item.parent.children) batch.push(sibling);
  }
  return batch;
}

/** Add a batch of nodes, then roll the whole batch back if either cap
 *  is exceeded. Returns whether the batch was kept. */
function tryAddBatch(
  keep: Set<IndexedNode>,
  batch: IndexedNode[],
  roots: IndexedNode[],
  nodeCap: number,
  charCap: number,
): boolean {
  const added: IndexedNode[] = [];
  for (const node of batch) {
    if (keep.has(node)) continue;
    keep.add(node);
    added.push(node);
  }
  if (added.length === 0) return true;
  if (underCaps(rebuild(roots, keep), nodeCap, charCap)) return true;
  for (const node of added) keep.delete(node);
  return false;
}

function fillGreedy(
  keep: Set<IndexedNode>,
  candidates: IndexedNode[],
  roots: IndexedNode[],
  nodeCap: number,
  charCap: number,
): void {
  for (const item of candidates) {
    tryAddBatch(keep, ancestorsAndSelf(item), roots, nodeCap, charCap);
  }
}

/**
 * Cap a large observation, keeping actionable nodes and the item
 * context around them (ancestors and siblings) before other nodes.
 * Every kept snapshot stays within both caps whenever at least one
 * node fits. A large read-only page with no actionable nodes keeps
 * leading content instead of collapsing to an empty snapshot.
 */
export function compactObservationSnapshot(
  snapshot: SemanticNode[],
  options: { nodeCap?: number; charCap?: number } = {},
): CompactObservationResult {
  const nodes = Array.isArray(snapshot) ? snapshot : [];
  const nodeCap = options.nodeCap ?? OBSERVATION_NODE_CAP;
  const charCap = options.charCap ?? OBSERVATION_CHAR_CAP;
  const originalNodeCount = countObservationNodes(nodes);
  const originalChars = snapshotChars(nodes);
  if (originalNodeCount <= nodeCap && originalChars <= charCap) {
    const annotated = annotateDuplicateRoleNames(nodes);
    return {
      snapshot: annotated,
      truncation: {
        truncated: false,
        originalNodeCount,
        keptNodeCount: originalNodeCount,
        originalChars,
        keptChars: snapshotChars(annotated),
        prioritizedActionable: flattenObservation(annotated)
          .filter(isActionable).length,
      },
    };
  }

  const roots = indexTree(nodes);
  const all = walkIndexed(roots);
  const actionable = all.filter((item) => isActionable(item.node));
  const keep = new Set<IndexedNode>();
  const mainActionable = actionable.filter((item) => landmarkKind(item) === "main");
  const navActionable = actionable.filter((item) => landmarkKind(item) === "nav");
  const otherActionable = actionable.filter((item) => landmarkKind(item) === "other");
  const hasMainLandmark = all.some((item) =>
    MAIN_LANDMARK_ROLES.has(item.node.role.toLowerCase()));

  // Keep catalog/main-content controls before a long sidebar of nav
  // links can exhaust the node cap. Hidden selectors never enter this
  // snapshot; prioritization uses accessibility landmark roles only.
  if (hasMainLandmark) {
    keepActionable(keep, mainActionable, roots, nodeCap, charCap);
    keepActionable(keep, otherActionable, roots, nodeCap, charCap);
    fillGreedy(
      keep,
      all.filter((item) =>
        !isActionable(item.node) && landmarkKind(item) === "main"),
      roots,
      nodeCap,
      charCap,
    );
    keepActionable(keep, navActionable, roots, nodeCap, charCap);
  } else if (actionable.length > nodeCap) {
    // Landmark-free pages still must not spend the whole cap on the
    // first screen of links when later content holds the goal target.
    const earlyBudget = Math.max(4, Math.floor(nodeCap / 3));
    keepActionable(
      keep, actionable.slice(0, earlyBudget), roots, nodeCap, charCap);
    keepActionable(
      keep, actionable.slice(earlyBudget), roots, nodeCap, charCap);
  } else {
    keepActionable(keep, actionable, roots, nodeCap, charCap);
  }

  fillGreedy(
    keep,
    all.filter((item) => !isActionable(item.node)),
    roots,
    nodeCap,
    charCap,
  );

  if (keep.size === 0) {
    fillGreedy(keep, all, roots, nodeCap, charCap);
  }

  let compacted = rebuild(roots, keep);
  if (!underCaps(compacted, nodeCap, charCap) || compacted.length === 0) {
    keep.clear();
    fillGreedy(keep, all, roots, nodeCap, charCap);
    compacted = rebuild(roots, keep);
  }

  const annotated = annotateDuplicateRoleNames(compacted);
  const keptNodeCount = countObservationNodes(annotated);
  const keptChars = snapshotChars(annotated);
  return {
    snapshot: annotated,
    truncation: {
      truncated: keptNodeCount < originalNodeCount || keptChars < originalChars,
      originalNodeCount,
      keptNodeCount,
      originalChars,
      keptChars,
      prioritizedActionable: flattenObservation(annotated)
        .filter(isActionable).length,
      reason: "observation exceeded size cap; kept actionable nodes "
        + "and surrounding item context",
    },
  };
}

export function compactObservation(
  observation: Observation,
  options: { nodeCap?: number; charCap?: number } = {},
): Observation {
  const compacted = compactObservationSnapshot(observation.snapshot, options);
  if (!compacted.truncation.truncated) {
    return {
      ...observation,
      snapshot: compacted.snapshot,
    };
  }
  return {
    ...observation,
    snapshot: compacted.snapshot,
    truncated: true,
    truncation: compacted.truncation,
  };
}

export interface CompactActionHistoryEntry {
  step: number;
  kind: string;
  target?: string;
  result: string;
  executed: boolean;
  url?: string;
}

export function summarizeActionHistory(
  entries: CompactActionHistoryEntry[],
): CompactActionHistoryEntry[] {
  return entries.map((entry) => ({
    step: entry.step,
    kind: entry.kind,
    ...(entry.target ? { target: entry.target } : {}),
    result: entry.result,
    executed: entry.executed,
    ...(entry.url ? { url: entry.url } : {}),
  }));
}
