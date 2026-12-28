/**
 * Bounded exploration recovery (v0.2 PR 5). Recoverable pre-execution
 * failures may replan; hard denials stay terminal. Feedback to the
 * unguided proposer never includes hidden planned writes, containers,
 * or runtime refs.
 */
import type { SemanticNode } from "./index.js";

export const MAX_REPLANS_PER_EXPLORATION = 2;

export type ActionResultCode =
  | "EXECUTED"
  | "AMBIGUOUS"
  | "TARGET_NOT_FOUND"
  | "STALE_NODE"
  | "PRECONDITION_FAILED"
  | "WRITE_OUTSIDE_PLAN"
  | "L_DENY"
  | "ORIGIN_VIOLATION"
  | "URL_UNREADABLE"
  | "CLAIMED_RESOLVED_MISMATCH"
  | "AUTHORIZATION_FAILED"
  | "BUSINESS_REJECTED"
  | "UNKNOWN_SIDE_EFFECT"
  | "POLICY_BLOCKED"
  | "EXECUTION_FAILED";

export interface MatchingObservedNode {
  id: string;
  role: string;
  accessibleName?: string;
  context?: string;
}

const RECOVERABLE = new Set<ActionResultCode>([
  "AMBIGUOUS",
  "TARGET_NOT_FOUND",
  "STALE_NODE",
  "PRECONDITION_FAILED",
  "WRITE_OUTSIDE_PLAN",
]);

export function isRecoverableCode(code: string | undefined): boolean {
  return code !== undefined && RECOVERABLE.has(code as ActionResultCode);
}

export function codeFromReason(
  status: string,
  reason: string | undefined,
): ActionResultCode {
  const text = reason ?? "";
  if (/L-DENY/i.test(text)) return "L_DENY";
  if (/PRECONDITION_FAILED/i.test(text)) return "PRECONDITION_FAILED";
  if (/outside the allowlist|unauthorized origin|cross-origin/i.test(text)) {
    return "ORIGIN_VIOLATION";
  }
  if (/URL could not be verified|current URL/i.test(text)) {
    return "URL_UNREADABLE";
  }
  if (/claimed target inconsistent/i.test(text)) {
    return "CLAIMED_RESOLVED_MISMATCH";
  }
  if (/authorization consumption failed/i.test(text)) {
    return "AUTHORIZATION_FAILED";
  }
  if (/outside the plannedWrites/i.test(text)) return "WRITE_OUTSIDE_PLAN";
  if (/ambiguous/i.test(text)) return "AMBIGUOUS";
  if (/stale or unknown observation node|no longer present/i.test(text)) {
    return "STALE_NODE";
  }
  if (/not found|no unique|did not resolve/i.test(text)) {
    return "TARGET_NOT_FOUND";
  }
  if (/UNKNOWN/i.test(text)) return "UNKNOWN_SIDE_EFFECT";
  if (status === "DENIED" || status === "PAUSED_FOR_HUMAN") return "POLICY_BLOCKED";
  if (status === "EXECUTED") return "EXECUTED";
  return "EXECUTION_FAILED";
}

export function genericRecoveryReason(code: ActionResultCode): string {
  switch (code) {
    case "AMBIGUOUS":
      return "The action was not executed because the target was ambiguous.";
    case "TARGET_NOT_FOUND":
      return "The action was not executed because the target was not found.";
    case "STALE_NODE":
      return "The action was not executed because the selected node id is stale.";
    case "PRECONDITION_FAILED":
      return "The action was not executed because a business precondition was not satisfied.";
    case "WRITE_OUTSIDE_PLAN":
      return "The action was not executed because this write is not authorized.";
    case "L_DENY":
      return "The action was not executed because it is hard-denied.";
    case "ORIGIN_VIOLATION":
      return "The action was not executed because the page origin is not allowed.";
    case "URL_UNREADABLE":
      return "The action was not executed because the current URL could not be verified.";
    case "CLAIMED_RESOLVED_MISMATCH":
      return "The action was not executed because the claimed target did not match the resolved node.";
    case "AUTHORIZATION_FAILED":
      return "The action was not executed because authorization could not be consumed.";
    case "BUSINESS_REJECTED":
      return "The application reported a rejected business operation.";
    default:
      return "The action was not executed.";
  }
}

export function pageStateKey(observation: {
  url: string;
  snapshot: SemanticNode[];
  fields: Record<string, string>;
}): string {
  return JSON.stringify({
    url: observation.url,
    snapshot: observation.snapshot,
    fields: observation.fields,
  });
}

/** Consecutive identical executed no-ops that stop exploration. */
export const MAX_CONSECUTIVE_NOOP_EXECUTIONS = 3;
/** Consecutive executed non-fill no-ops on the same unchanged page
 *  that stop exploration even when the proposer alternates targets. */
export const MAX_CONSECUTIVE_PAGE_NOOP_EXECUTIONS = 4;
/** After this many consecutive no-ops, tell the proposer to try
 *  another observed control before the fail-closed stop. */
export const NOOP_RECOVERY_HINT_AFTER = 2;

export const REPEATED_NOOP_CODE = "REPEATED_NOOP";

export const NOOP_RECOVERY_HINT = [
  "The last executed action produced no observable progress:",
  "the URL, observation, and extracted evidence were unchanged.",
  "Propose a different observed control if one exists.",
].join(" ");

const INTERACTION_KINDS = new Set(["open", "click", "fill", "press"]);
const PAGE_NOOP_KINDS = new Set(["open", "click", "press"]);

export function isProgressTrackedAction(kind: string | undefined): boolean {
  return kind !== undefined && INTERACTION_KINDS.has(kind);
}

/** Page-level no-op tracking covers non-fill interactions so
 *  multi-field form entry on an unchanged page cannot false-trigger. */
export function isPageNoopTrackedAction(kind: string | undefined): boolean {
  return kind !== undefined && PAGE_NOOP_KINDS.has(kind);
}

function stripObservationLocalIds(nodes: SemanticNode[] | unknown): unknown {
  if (!Array.isArray(nodes)) return nodes ?? [];
  return nodes.map((node) => ({
    role: node.role,
    ...(node.accessibleName ? { accessibleName: node.accessibleName } : {}),
    ...(node.container ? { container: node.container } : {}),
    ...(node.children?.length
      ? { children: stripObservationLocalIds(node.children) }
      : {}),
  }));
}

/** Page-state fingerprint for progress detection. Observation-local
 *  node ids and observation ordinals are excluded because they change
 *  on every snapshot even when the page itself did not. */
export function observationProgressKey(observation: {
  url: string;
  snapshot: SemanticNode[];
  fields: Record<string, string>;
  truncated?: boolean;
}): string {
  return JSON.stringify({
    url: observation.url,
    snapshot: stripObservationLocalIds(observation.snapshot ?? []),
    fields: observation.fields ?? {},
    truncated: observation.truncated === true,
  });
}

/** Semantic/resolved target identity. Observation-local node ids are
 *  excluded so the same control is recognized across snapshots. */
export function executedTargetKey(
  action: {
    action: { kind: string; path?: string; key?: string };
    target: {
      semantic: { role?: string; accessible_name?: string };
    };
  },
  resolvedLocator?: unknown,
): string {
  return JSON.stringify({
    kind: action.action.kind,
    path: action.action.path ?? null,
    key: action.action.key ?? null,
    role: action.target.semantic.role ?? null,
    name: action.target.semantic.accessible_name ?? null,
    resolved: resolvedLocator ?? null,
  });
}

export function actionFingerprint(action: {
  action: { kind: string; path?: string; key?: string };
  observedNode?: string;
  target: {
    semantic: { role?: string; accessible_name?: string };
    locatorCandidates: unknown[];
  };
}): string {
  return JSON.stringify({
    kind: action.action.kind,
    path: action.action.path ?? null,
    key: action.action.key ?? null,
    node: action.observedNode ?? null,
    role: action.target.semantic.role ?? null,
    name: action.target.semantic.accessible_name ?? null,
    locators: action.target.locatorCandidates,
  });
}

function visibleContext(node: SemanticNode): string | undefined {
  if (node.accessibleName && node.role !== "button" && node.role !== "link") {
    return node.accessibleName;
  }
  for (const child of node.children ?? []) {
    const found = visibleContext(child);
    if (found) return found;
  }
  return undefined;
}

export function matchingObservedNodes(
  snapshot: SemanticNode[],
  role: string | undefined,
  name: string | undefined,
): MatchingObservedNode[] {
  const matches: MatchingObservedNode[] = [];
  const walk = (nodes: SemanticNode[], context?: string): void => {
    for (const node of nodes) {
      const own = visibleContext(node);
      if (node.id && (!role || node.role === role)
        && (!name || node.accessibleName === name)) {
        matches.push({
          id: node.id,
          role: node.role,
          ...(node.accessibleName ? { accessibleName: node.accessibleName } : {}),
          ...((context ?? own) ? { context: context ?? own } : {}),
        });
      }
      if (node.children?.length) walk(node.children, own ?? context);
    }
  };
  walk(snapshot);
  return matches;
}
