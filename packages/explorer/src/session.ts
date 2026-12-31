/**
 * RFC-0002 §3.5 / Step 3: ExplorationSession over the agent-browser
 * CLI. The frozen Phase 1 RunnerAdapter is untouched; this session
 * reuses the same CLI session mechanics (named session, snapshot
 * count-before-act) behind the independent explore protocol.
 *
 * Discipline: every action is adjudicated by the Policy Engine
 * (evaluate -> ALLOW -> consumeAuthorization -> execute); snapshot
 * refs are runtime handles for the resolved element only and never
 * enter Observation semantics, proposer prompts, or draft knowledge.
 * Executed-action traces may record the matched ref for diagnostics.
 */
import { execFile } from "node:child_process";
import {
  browserSessionName, businessRulesForAction, cssStringEscape,
  evaluateBusinessPreconditions, evaluateBusinessPostconditions,
  extractFieldsForPostconditions, extractFieldsForPreconditions,
  autoAnchorAmbiguousRoleName, isCssSelector, matchesDiscriminator,
  parseSnapshotTree, PRECONDITION_FAILED, resolveSemanticScope,
  stripIconGlyphs, synthesizeStableLocator, testIdSelector,
  type BusinessPostcondition, type BusinessRule, type LocatorCandidate,
} from "@rift/contracts";
import {
  EXPLORE_ACTION_CATEGORIES,
  type ActionResult, type ExploreAction, type ExploreContext,
  type ExplorationPolicyEngine, type ExplorationPolicyRules,
  type ExplorationSession,
  type ExplorationTrace, type Observation, type PlannedAction,
  type SemanticNode, type TrustedExplorationContext,
} from "./index.js";
import {
  DefaultExplorationPolicyEngine, classifySideEffect,
  trustedEffectiveSideEffect,
} from "./policy.js";
import { redactUrl, redactUrlsInText } from "./redact.js";
import {
  codeFromReason, matchingObservedNodes, type ActionResultCode,
} from "./recovery.js";
import { compactObservationSnapshot } from "./observation.js";
import type { TraceRecorder } from "./trace.js";

export interface BrowserCommandResult {
  code: number; stdout: string; stderr: string;
}
export type BrowserCommandRunner = (
  args: string[],
) => Promise<BrowserCommandResult>;

export interface AgentBrowserSessionOptions {
  binary?: string;
  env?: Record<string, string>;
  commandTimeoutMs?: number;
  policy?: ExplorationPolicyEngine;
  /** Origins exploration may touch; default: baseUrl origin only. */
  allowedOrigins?: string[];
  plannedActions?: PlannedAction[];
  /** Trusted scenario business rules. Evaluated against the live page
   *  after policy ALLOW and before write authorization is consumed. */
  businessRules?: BusinessRule[];
  /** Trusted business postconditions evaluated after an executed action. */
  businessPostconditions?: BusinessPostcondition[];
  /** Forwarded to the policy context; see TrustedExplorationContext. */
  plannedMatchMode?: "strict" | "resolved-target";
  /** Project-declared policy rules (environment profile
   *  exploration.policy); forwarded to the policy context. */
  policyRules?: ExplorationPolicyRules;
  /** Secret reference -> env var name (default RIFT_SECRET_<REF>). */
  secretRefs?: Record<string, string>;
  /** Scenario-declared input valueRef allowlist; fill valueRefs not
   *  listed are refused fail-closed (never resolve arbitrary env). */
  allowedInputRefs?: string[];
  traceRecorder?: TraceRecorder;
  /** Human UNKNOWN classification for a paused action, when available. */
  humanClassification?: (
    action: ExploreAction,
    context: TrustedExplorationContext,
  ) => TrustedExplorationContext["humanClassification"];
  /** Step 5: deterministic setup (reused recipes) already drove this
   *  named browser session to the gap's starting page. start() then
   *  resumes it without re-opening baseUrl — a reload would destroy
   *  the authenticated SPA state the reuse setup established. The
   *  current URL/origin is still verified before any observation. */
  resumeExistingSession?: boolean;
  /** Injectable command runner (tests use the fake agent-browser). */
  runCommand?: BrowserCommandRunner;
  now?: () => Date;
  /** Poll locate() until a unique match or this timeout. 0 keeps the
   *  historical single-snapshot behavior used by unit tests. */
  locateTimeoutMs?: number;
  locatePollMs?: number;
  /** After click/fill/open, wait until URL or snapshot changes, or
   *  this timeout. 0 disables the wait. */
  settleTimeoutMs?: number;
}

interface SnapshotNode extends SemanticNode {
  ref: string;
  testId?: string;
}

function decodeSnapshotQuoted(raw: string): string {
  try { return JSON.parse(`"${raw}"`) as string; } catch { return raw; }
}

/**
 * Static visible text is not in agent-browser's JSON refs map (only
 * referenced/interactive ancestors are), but it is present in the
 * snapshot text tree. Surface those lines as read-only observation
 * nodes so the proposer can see business state such as
 * "退款状态：退款处理中"; keep them out of locator nodes so they are
 * never treated as actuation targets.
 */
function parseStaticTextNodes(text: string): SnapshotNode[] {
  const nodes: SnapshotNode[] = [];
  for (const line of text.split("\n")) {
    if (/\[ref=/.test(line)) continue;
    const match = /^\s*-\s+([A-Za-z][\w-]*)\s+"((?:\\.|[^"\\])*)"(.*)$/.exec(line);
    if (!match) continue;
    const rawRole = (match[1] ?? "").toLowerCase();
    if (rawRole !== "statictext" && rawRole !== "text") continue;
    const name = stripIconGlyphs(decodeSnapshotQuoted(match[2] ?? ""));
    if (!name.trim()) continue;
    const hint = /data-testid:([^\s"']+)/.exec(match[3] ?? "")?.[1];
    nodes.push({
      ref: "",
      role: "text",
      accessibleName: name,
      ...(hint ? { testId: hint } : {}),
    });
  }
  return nodes;
}

function parseJsonData(stdout: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const data = parsed.data;
    return typeof data === "object" && data !== null
      ? data as Record<string, unknown> : parsed;
  } catch { return undefined; }
}

function visibleExtractScript(selector: string): string {
  return `(() => { const selector = ${JSON.stringify(selector)}; const visible = (el) => { if (!el) return false; try { if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false; } catch { try { if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return false; } catch {} } const style = el.ownerDocument?.defaultView?.getComputedStyle(el); if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) return false; const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; }; let nodes = []; try { nodes = selector.startsWith("@") ? [] : [...document.querySelectorAll(selector)]; } catch { nodes = []; } const matches = nodes.filter(visible); const text = matches.length === 1 ? String(matches[0].innerText || matches[0].textContent || "").trim() : ""; return { riftVisibleExtract: true, domCount: nodes.length, visibleCount: matches.length, text }; })()`;
}

/** Convert the agent-browser indentation tree into the ref-free
 *  Observation hierarchy. Wrapper nodes (list/listitem/section) are kept
 *  when they carry children so the proposer can see which controls belong
 *  to the same item; visual-only list markers are dropped. Refs/testids
 *  never enter Observation (RFC §2/§3.5). */
interface ObservedNodeRecord {
  ref: string;
  role: string;
  name?: string;
  testId?: string;
}

function assignObservationIds(
  snapshotText: string, startAt: number,
): {
  idsByRef: Map<string, string>;
  records: Map<string, ObservedNodeRecord>;
  nextId: number;
} {
  const idsByRef = new Map<string, string>();
  const records = new Map<string, ObservedNodeRecord>();
  let next = startAt;
  const visit = (nodes: ReturnType<typeof parseSnapshotTree>): void => {
    for (const node of nodes) {
      if (node.ref) {
        const id = `n${next++}`;
        idsByRef.set(node.ref, id);
        records.set(id, {
          ref: node.ref,
          role: node.role === "statictext" ? "text" : node.role,
          ...(node.name ? { name: node.name } : {}),
        });
      }
      visit(node.children);
    }
  };
  visit(parseSnapshotTree(snapshotText));
  return { idsByRef, records, nextId: next };
}

function observationTreeFromSnapshot(
  snapshotText: string, fallback: SemanticNode[],
  idsByRef: Map<string, string> = new Map(),
): SemanticNode[] {
  const mapNodes = (nodes: ReturnType<typeof parseSnapshotTree>): SemanticNode[] => {
    const out: SemanticNode[] = [];
    for (const node of nodes) {
      if (node.role === "listmarker") continue;
      const children = mapNodes(node.children);
      if (!node.name && children.length === 0) continue;
      const id = node.ref ? idsByRef.get(node.ref) : undefined;
      out.push({
        ...(id ? { id } : {}),
        role: node.role === "statictext" ? "text" : node.role,
        ...(node.name ? { accessibleName: node.name } : {}),
        ...(children.length > 0 ? { children } : {}),
      });
    }
    return out;
  };
  const tree = mapNodes(parseSnapshotTree(snapshotText));
  return tree.length > 0 ? tree : fallback;
}

function countSemanticNodes(nodes: SemanticNode[]): number {
  return nodes.reduce((count, node) =>
    count + 1 + countSemanticNodes(node.children ?? []), 0);
}

// CSS selector construction is shared with runner-web via
// @rift/contracts (css-selector.ts) so exploration and deterministic
// regression build byte-identical selectors. Re-exported here for the
// existing explorer surface/tests.
export { cssStringEscape, testIdSelector };

/** Action detail safe for trace: no literal input, no refs. */
function sanitizedAction(action: ExploreAction): Record<string, unknown> {
  return {
    intent: action.intent,
    kind: action.action.kind,
    ...(action.action.path ? { path: redactUrl(action.action.path) } : {}),
    ...(action.action.key ? { key: action.action.key } : {}),
    target: {
      scope: action.target.scope ?? null,
      semantic: action.target.semantic,
      locatorCandidates: action.target.locatorCandidates,
    },
    input: action.input
      ? {
          ...(action.input.valueRef ? { valueRef: action.input.valueRef } : {}),
          ...(action.input.literal !== undefined ? { literal: "<redacted>" } : {}),
        }
      : null,
    expectedSideEffect: action.expectedSideEffect,
  };
}

export class AgentBrowserExplorationSession implements ExplorationSession {
  private readonly options: AgentBrowserSessionOptions;
  private readonly policy: ExplorationPolicyEngine;
  private readonly now: () => Date;
  private context: ExploreContext | undefined;
  private sessionName = "rift-explore";
  private currentUrl = "";
  private observationCount = 0;
  private nextObservationNodeId = 1;
  private observedNodes = new Map<string, ObservedNodeRecord>();
  private lastObservation: Observation | undefined;
  private readonly events: ExplorationTrace["events"] = [];
  private secrets: string[] = [];

  constructor(options: AgentBrowserSessionOptions = {}) {
    this.options = options;
    this.policy = options.policy ?? new DefaultExplorationPolicyEngine();
    this.now = options.now ?? (() => new Date());
  }

  private run(args: string[]): Promise<BrowserCommandResult> {
    if (this.options.runCommand) {
      return this.options.runCommand(["--session", this.sessionName, ...args]);
    }
    const binary = this.options.binary
      ?? process.env.RIFT_AGENT_BROWSER_BIN ?? "agent-browser";
    return new Promise((resolve) => {
      execFile(binary, ["--session", this.sessionName, ...args], {
        timeout: this.options.commandTimeoutMs ?? 30_000,
        env: { ...process.env, ...(this.options.env ?? {}) },
        maxBuffer: 4 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        const code = error
          ? (typeof (error as { code?: unknown }).code === "number"
            ? (error as { code: number }).code : 1)
          : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    });
  }

  private scrub(text: string): string {
    let out = redactUrlsInText(text);
    for (const secret of this.secrets) {
      if (secret) out = out.replaceAll(secret, "<redacted>");
    }
    return out.trim().slice(0, 500);
  }

  private record(
    type: ExplorationTrace["events"][number]["type"],
    detail: Record<string, unknown>,
  ): void {
    this.events.push({ at: this.now().toISOString(), type, detail });
    this.options.traceRecorder?.record(type, detail);
  }

  /** Origin allowlist check on the framework-read current URL. */
  private originAllowed(url: string): boolean {
    let origin: string | undefined;
    try { origin = new URL(url).origin; } catch { origin = undefined; }
    return origin !== undefined && this.allowedOrigins().includes(origin);
  }

  private allowedOrigins(): string[] {
    if (this.options.allowedOrigins?.length) return this.options.allowedOrigins;
    const base = this.context?.baseUrl ?? "";
    try { return [new URL(base).origin]; } catch { return []; }
  }

  async start(context: ExploreContext): Promise<void> {
    this.context = context;
    this.sessionName = browserSessionName(
      `rift-explore-${context.explorationId}`);
    const origins = this.allowedOrigins();
    let baseOrigin: string | undefined;
    try { baseOrigin = new URL(context.baseUrl).origin; } catch { baseOrigin = undefined; }
    if (!baseOrigin || !origins.includes(baseOrigin)) {
      throw new Error(
        `exploration baseUrl origin ${baseOrigin ?? redactUrl(context.baseUrl)} `
        + "is not in the environment allowlist");
    }
    if (!this.options.resumeExistingSession) {
      const r = await this.run(["open", context.baseUrl]);
      if (r.code !== 0) {
        throw new Error(`open ${redactUrl(context.baseUrl)} failed: ${this.scrub(r.stderr || r.stdout)}`);
      }
    }
    this.currentUrl = await this.readUrl();
    if (!this.originAllowed(this.currentUrl)) {
      throw new Error(
        `exploration landed on unauthorized origin ${redactUrl(this.currentUrl)}; `
        + "refusing to observe or collect page content");
    }
    this.record("observation", {
      phase: this.options.resumeExistingSession ? "resume" : "start",
      url: redactUrl(this.currentUrl), environment: context.environment,
    });
  }

  private async readUrl(): Promise<string> {
    const r = await this.run(["get", "url", "--json"]);
    if (r.code !== 0) {
      throw new Error("browser current URL could not be verified");
    }
    const data = parseJsonData(r.stdout);
    if (typeof data?.url !== "string") {
      throw new Error("browser current URL response is invalid");
    }
    let url: URL;
    try { url = new URL(data.url); } catch {
      throw new Error("browser current URL response is invalid");
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:")
      || url.origin === "null") {
      throw new Error("browser current URL response is invalid");
    }
    return data.url;
  }

  /**
   * Semantic snapshot: role + accessible name (+ container when the
   * snapshot was container-scoped). Refs stay in the returned internal
   * nodes for actuation and are stripped before Observation/trace.
   */
  private async snapshot(container?: string): Promise<{
    nodes: SnapshotNode[]; text: string;
  }> {
    const args = ["snapshot", "--json"];
    if (container) args.push("-s", testIdSelector(container));
    const r = await this.run(args);
    if (r.code !== 0) {
      throw new Error(`snapshot failed: ${this.scrub(r.stderr || r.stdout)}`);
    }
    const data = parseJsonData(r.stdout);
    const refsObj = (data?.refs ?? {}) as Record<string, { role?: string; name?: string }>;
    const text = String(data?.snapshot ?? "");
    // Opportunistic testid hints from snapshot text (fake + real CLI
    // shapes); absence simply means test_id probing falls back to count.
    const testIdByRef = new Map<string, string>();
    for (const line of text.split("\n")) {
      const ref = /\[ref=([^\]]+)\]/.exec(line)?.[1];
      const hint = /data-testid:([^\s"']+)/.exec(line)?.[1];
      if (ref && hint) testIdByRef.set(ref, hint);
    }
    const nodes = Object.entries(refsObj).map(([ref, v]) => {
      const name = v.name ? stripIconGlyphs(String(v.name)) : "";
      return {
        ref,
        role: String(v.role ?? ""),
        ...(name ? { accessibleName: name } : {}),
        ...(container ? { container } : {}),
        ...(testIdByRef.get(ref) ? { testId: testIdByRef.get(ref) } : {}),
      };
    });
    return { nodes, text };
  }

  /** Container-scoped snapshot fail-closed: a model-guessed or stale
   *  container selector that agent-browser rejects yields undefined,
   *  never a thrown error that aborts the exploration loop. Callers
   *  treat it as zero matches / unresolved scope. */
  private async scopedSnapshot(
    container: string,
  ): Promise<{ nodes: SnapshotNode[]; text: string } | undefined> {
    try {
      return await this.snapshot(container);
    } catch {
      return undefined;
    }
  }

  async observe(): Promise<Observation> {
    if (!this.context) throw new Error("exploration session not started");
    // Origin first: an unauthorized page (e.g. cross-origin redirect)
    // must not be observed, snapshotted, or screenshotted (PR #10).
    this.currentUrl = await this.readUrl();
    if (!this.originAllowed(this.currentUrl)) {
      throw new Error(
        `current origin is outside the allowlist (${redactUrl(this.currentUrl)}); `
        + "refusing to collect page content");
    }
    this.observationCount += 1;
    const { nodes, text } = await this.snapshot();
    const assigned = assignObservationIds(text, this.nextObservationNodeId);
    this.nextObservationNodeId = assigned.nextId;
    this.observedNodes = assigned.records;
    for (const node of nodes) {
      const id = assigned.idsByRef.get(node.ref);
      const record = id ? this.observedNodes.get(id) : undefined;
      if (record && node.testId) record.testId = node.testId;
    }
    const observationNodes = [...nodes, ...parseStaticTextNodes(text)];
    const fields: Record<string, string> = {};
    for (const node of observationNodes) {
      if (node.testId && node.accessibleName
        && (node.role === "generic" || node.role === "text")) {
        fields[node.testId] = node.accessibleName;
      }
    }
    let screenshotRef: Observation["screenshotRef"];
    const recorder = this.options.traceRecorder;
    if (recorder) {
      const n = String(this.observationCount).padStart(2, "0");
      recorder.addEvidence(
        "dom_snapshot", "snapshots", `obs-${n}.snapshot.txt`, text);
      const shotName = `obs-${n}.png`;
      const shot = await this.run(
        ["screenshot", recorder.evidencePath("screenshots", shotName), "--json"]);
      if (shot.code === 0) {
        screenshotRef = recorder.registerEvidenceFile(
          "screenshot", "screenshots", shotName);
      }
    }
    // Refs/testids stripped: semantics only (RFC §2/§3.5). Keep the
    // observable accessibility hierarchy (children) so repeating rows /
    // containers are visible to the proposer for scope_semantic anchor
    // selection instead of a flat node bag.
    const flatObservation = observationNodes.map((node) => ({
      role: node.role === "statictext" ? "text" : node.role,
      ...(node.accessibleName ? { accessibleName: node.accessibleName } : {}),
      ...(node.container ? { container: node.container } : {}),
    }));
    const rawSnapshot = observationTreeFromSnapshot(
      text, flatObservation, assigned.idsByRef);
    const compacted = compactObservationSnapshot(rawSnapshot);
    const snapshot = compacted.snapshot;
    if (compacted.truncation.truncated) {
      const keptIds = new Set(
        snapshot.flatMap(function collect(node: SemanticNode): string[] {
          return [
            ...(node.id ? [node.id] : []),
            ...(node.children ?? []).flatMap(collect),
          ];
        }),
      );
      this.observedNodes = new Map(
        [...this.observedNodes.entries()].filter(([id]) => keptIds.has(id)),
      );
    }
    const observation: Observation = {
      // Display/prompt URL is redacted; this.currentUrl stays real
      // for internal policy/allowlist decisions only.
      url: redactUrl(this.currentUrl),
      snapshot,
      fields,
      ...(screenshotRef ? { screenshotRef } : {}),
      observedAt: this.now().toISOString(),
      observationId: this.observationCount,
      ...(compacted.truncation.truncated
        ? { truncated: true, truncation: compacted.truncation } : {}),
    };
    this.record("observation", {
      url: observation.url,
      nodeCount: countSemanticNodes(observation.snapshot),
      fields: Object.keys(fields),
      truncated: compacted.truncation.truncated,
      ...(compacted.truncation.truncated
        ? { truncation: compacted.truncation } : {}),
    });
    this.lastObservation = observation;
    return observation;
  }

  private resultCode(
    status: ActionResult["status"], reason: string | undefined,
    fallback?: ActionResultCode,
  ): ActionResultCode {
    return fallback ?? codeFromReason(status, reason);
  }

  private observedMatches(
    action: ExploreAction,
  ): ActionResult["matchingNodes"] {
    const snapshot = this.lastObservation?.snapshot ?? [];
    const role = action.target.semantic.role;
    const name = action.target.semantic.accessible_name
      ?? action.target.locatorCandidates.find((c) => c.name)?.name;
    const matches = matchingObservedNodes(snapshot, role, name);
    return matches.length > 0 ? matches : undefined;
  }

  /**
   * Unguided writes may omit scope.container (the declaration is hidden
   * from the proposer). Confirm the resolved target inside the declared
   * planned container so policy can match on a framework-resolved
   * container, never a model guess. Only planned targets with the same
   * action kind/name (and declared role) are considered.
   */
  private async resolveDeclaredContainer(
    action: ExploreAction, node: SnapshotNode, candidate: LocatorCandidate,
  ): Promise<{ node?: SnapshotNode; matches: number }> {
    if (action.target.scope?.container
      || this.options.plannedMatchMode !== "resolved-target") {
      return { node, matches: 1 };
    }
    const name = node.accessibleName ?? action.target.semantic.accessible_name;
    if (!name) return { node, matches: 1 };
    const containers = [...new Set(
      (this.options.plannedActions ?? [])
        .filter((planned) => planned.actionKind === action.action.kind
          && planned.target?.accessibleName === name
          && (planned.target.role === undefined
            || planned.target.role.toLowerCase() === node.role.toLowerCase())
          && planned.target.scope?.container !== undefined)
        .flatMap((planned) => {
          const container = planned.target?.scope?.container;
          return container ? [container] : [];
        }),
    )];
    if (containers.length === 0) return { node, matches: 1 };
    let matched: SnapshotNode | undefined;
    for (const plannedContainer of containers) {
      const scoped = await this.scopedSnapshot(plannedContainer);
      if (!scoped) continue;
      const { nodes, text } = scoped;
      let hits = this.matchCandidate(nodes, candidate, text);
      if (hits.length === 0 && candidate.strategy === "test_id" && candidate.value
        && !nodes.some((n) => n.testId)) {
        const r = await this.run(
          ["get", "count", testIdSelector(candidate.value, plannedContainer), "--json"]);
        const data = parseJsonData(r.stdout);
        const count = typeof data?.count === "number" ? data.count : 0;
        if (count > 1) return { matches: count };
        if (count === 1) {
          hits = [{
            ref: "",
            role: node.role,
            ...(node.accessibleName ? { accessibleName: node.accessibleName } : {}),
            container: plannedContainer,
            testId: candidate.value,
          }];
        }
      }
      if (hits.length > 1) return { matches: hits.length };
      if (hits.length === 1) {
        const hit = hits[0];
        if (matched) return { matches: 2 };
        if (hit) matched = { ...hit, container: plannedContainer };
      }
    }
    // No declared container matched this target: leave container unset
    // so policy rejects a declared-container plan instead of guessing.
    return matched ? { node: matched, matches: 1 } : { node, matches: 1 };
  }

  /** Unguided ambiguous planned write: when a proposed authorized target
   *  name repeats outside its declared hidden container (e.g. real button
   *  inside order-actions + footer decoy with the same name), model-side
   *  locators are globally ambiguous. Resolve the exact pre-declared
   *  target inside the authorized container(s) only; never search outside.
   *  Exactly one match in exactly one declared container wins; multiple
   *  containers/matches stay ambiguous and fail closed. */
  private async resolveAmbiguousPlannedContainer(
    action: ExploreAction,
  ): Promise<{ node?: SnapshotNode; matches: number } | undefined> {
    if (this.options.plannedMatchMode !== "resolved-target"
      || action.target.scope?.container) return undefined;
    const proposedName = action.target.semantic.accessible_name
      ?? action.target.locatorCandidates.find((c) => c.name)?.name;
    const proposedRole = action.target.semantic.role
      ?? action.target.locatorCandidates.find((c) => c.role)?.role;
    if (!proposedName || !proposedRole) return undefined;
    const planned = (this.options.plannedActions ?? []).filter((planned) =>
      planned.actionKind === action.action.kind
      && planned.target?.accessibleName === proposedName
      && planned.target.scope?.container !== undefined
      && (planned.target.role === undefined
        || planned.target.role.toLowerCase() === proposedRole.toLowerCase()));
    if (planned.length === 0) return undefined;
    const containers = [...new Set(planned.flatMap((planned) => {
      const container = planned.target?.scope?.container;
      return container ? [container] : [];
    }))];
    let matched: SnapshotNode | undefined;
    let ambiguous = 0;
    for (const plannedContainer of containers) {
      const scoped = await this.scopedSnapshot(plannedContainer);
      if (!scoped) continue;
      const role = planned.find((planned) =>
        planned.target?.scope?.container === plannedContainer)
        ?.target?.role ?? proposedRole;
      const hits = this.matchCandidate(scoped.nodes, {
        strategy: "role_name", role, name: proposedName, exact: true,
      });
      if (hits.length > 1) ambiguous = Math.max(ambiguous, hits.length);
      else if (hits.length === 1) {
        if (matched) return { matches: 2 };
        matched = { ...(hits[0] as SnapshotNode), container: plannedContainer };
      }
    }
    if (matched) return { node: matched, matches: 1 };
    return ambiguous > 0 ? { matches: ambiguous } : undefined;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private actionContextText(action: ExploreAction): string {
    return [
      action.intent,
      action.target.semantic.purpose,
      action.target.semantic.accessible_name ?? "",
      ...action.target.locatorCandidates.flatMap((candidate) => [
        candidate.description ?? "",
        candidate.name ?? "",
      ]),
    ].join(" ");
  }

  private async waitForSettled(urlBefore: string, snapshotBefore: string): Promise<void> {
    const timeoutMs = this.options.settleTimeoutMs ?? 0;
    if (timeoutMs <= 0) return;
    const pollMs = this.options.locatePollMs ?? 200;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const url = await this.readUrl();
        if (!this.originAllowed(url)) return;
        const { text } = await this.snapshot();
        if (url !== urlBefore || text !== snapshotBefore) return;
      } catch {
        return;
      }
      await this.sleep(pollMs);
    }
  }

  /** Count-before-act resolution over locator candidates in scope. */
  private async locate(action: ExploreAction): Promise<{
    node?: SnapshotNode; matches: number;
    locator?: LocatorCandidate;
    rejectedLocators?: LocatorCandidate[];
  }> {
    const timeoutMs = this.options.locateTimeoutMs ?? 0;
    const pollMs = this.options.locatePollMs ?? 200;
    const deadline = Date.now() + timeoutMs;
    let last = await this.locateOnce(action);
    // Poll only while the target is absent. Ambiguous matches stay
    // fail-closed immediately; waiting cannot make a duplicate unique
    // unless the page is still rendering (0 matches).
    while (last.matches === 0 && Date.now() < deadline) {
      await this.sleep(pollMs);
      last = await this.locateOnce(action);
    }
    return last;
  }

  private async locateOnce(action: ExploreAction): Promise<{
    node?: SnapshotNode; matches: number;
    locator?: LocatorCandidate;
    rejectedLocators?: LocatorCandidate[];
  }> {
    const container = action.target.scope?.container;
    let nodes: SnapshotNode[];
    let snapshotText: string | undefined;
    if (container) {
      const scoped = await this.scopedSnapshot(container);
      if (!scoped) return { matches: 0 };
      nodes = scoped.nodes;
      snapshotText = scoped.text;
    } else {
      ({ nodes, text: snapshotText } = await this.snapshot());
    }
    let ambiguous = 0;
    const rejectedLocators: LocatorCandidate[] = [];
    for (const candidate of action.target.locatorCandidates) {
      const hits = this.matchCandidate(nodes, candidate, snapshotText);
      if (hits.length === 1) {
        const hit = hits[0];
        if (hit) {
          const resolved = await this.resolveDeclaredContainer(
            action, hit, candidate);
          return {
            ...resolved, locator: candidate,
            ...(rejectedLocators.length > 0 ? { rejectedLocators } : {}),
          };
        }
      }
      if (hits.length > 1) {
        ambiguous = Math.max(ambiguous, hits.length);
        rejectedLocators.push(candidate);
      }
      // test_id candidates without snapshot hints: count via selector.
      if (candidate.strategy === "test_id" && candidate.value
        && !nodes.some((n) => n.testId)) {
        const r = await this.run(
          ["get", "count", testIdSelector(candidate.value, container), "--json"]);
        const data = parseJsonData(r.stdout);
        const count = typeof data?.count === "number" ? data.count : 0;
        if (count === 1) {
          const resolved = await this.resolveDeclaredContainer(action, {
            ref: "",
            role: action.target.semantic.role,
            ...(action.target.semantic.accessible_name
              ? { accessibleName: action.target.semantic.accessible_name } : {}),
            ...(container ? { container } : {}),
            testId: candidate.value,
          }, candidate);
          return {
            ...resolved, locator: candidate,
            ...(rejectedLocators.length > 0 ? { rejectedLocators } : {}),
          };
        }
        if (count > 1) {
          ambiguous = Math.max(ambiguous, count);
          rejectedLocators.push(candidate);
        }
      }
    }
    if (ambiguous > 0) {
      const planned = await this.resolveAmbiguousPlannedContainer(action);
      if (planned?.node && planned.matches === 1) {
        const name = planned.node.accessibleName
          ?? action.target.semantic.accessible_name;
        const locator: LocatorCandidate = {
          strategy: "role_name",
          role: planned.node.role || action.target.semantic.role,
          ...(name ? { name } : {}),
          exact: true,
        };
        return {
          ...planned, locator,
          ...(rejectedLocators.length > 0 ? { rejectedLocators } : {}),
        };
      }
      if (planned) return planned;
      if (snapshotText) {
        const role = action.target.semantic.role
          ?? action.target.locatorCandidates.find((c) => c.role)?.role
          ?? "";
        const name = action.target.semantic.accessible_name
          ?? action.target.locatorCandidates.find((c) => c.name)?.name
          ?? "";
        if (role && name) {
          const anchored = autoAnchorAmbiguousRoleName(snapshotText, {
            role, name, contextText: this.actionContextText(action),
          });
          if (anchored.ok) {
            const hits = this.matchCandidate(
              nodes, anchored.locator, snapshotText);
            if (hits.length === 1 && hits[0]) {
              const resolved = await this.resolveDeclaredContainer(
                action, hits[0], anchored.locator);
              return {
                ...resolved,
                locator: anchored.locator,
                rejectedLocators: [
                  ...rejectedLocators,
                  ...action.target.locatorCandidates,
                ],
              };
            }
          }
        }
      }
    }
    return {
      matches: ambiguous,
      ...(rejectedLocators.length > 0 ? { rejectedLocators } : {}),
    };
  }

  private matchCandidate(
    nodes: SnapshotNode[], candidate: LocatorCandidate,
    snapshotText?: string,
  ): SnapshotNode[] {
    if (candidate.strategy === "role_name") {
      const exact = candidate.exact !== false;
      const hits = nodes.filter((n) =>
        n.role.toLowerCase() === (candidate.role ?? "").toLowerCase()
        && (exact
          ? n.accessibleName === candidate.name
          : (n.accessibleName ?? "").toLowerCase()
            .includes((candidate.name ?? "").toLowerCase())));
      if (!candidate.discriminator || !snapshotText) return hits;
      const treeHits = parseSnapshotTree(snapshotText)
        .flatMap(function walk(node): typeof node[] {
          return [node, ...node.children.flatMap(walk)];
        })
        .filter((node) => hits.some((hit) => hit.ref === node.ref)
          && matchesDiscriminator(node, candidate));
      return hits.filter((hit) => treeHits.some((node) => node.ref === hit.ref));
    }
    if (candidate.strategy === "test_id") {
      return nodes.filter((n) => n.testId === candidate.value);
    }
    if (candidate.strategy === "scope_semantic" && snapshotText) {
      // List-item semantic scope, same resolver as runner-web so
      // exploration and regression resolve identically.
      const r = resolveSemanticScope(snapshotText, candidate);
      if (r.matches === 1 && r.ref) {
        return nodes.filter((n) => n.ref === r.ref);
      }
      // Ambiguous: return that many placeholder hits so locate()
      // pauses instead of treating it as not-found.
      return Array.from({ length: Math.min(r.matches, 2) }, () => ({
        ref: "", role: candidate.role ?? "",
      }));
    }
    // adapter_native is not an actuation identity for exploration;
    // the LLM must propose role_name/test_id/scope_semantic.
    return [];
  }

  private async resolveObservedNode(
    action: ExploreAction,
  ): Promise<{
    node?: SnapshotNode; matches: number;
    locator?: LocatorCandidate;
    rejectedLocators?: LocatorCandidate[];
    reason?: string;
  }> {
    const id = action.observedNode ?? "";
    const record = this.observedNodes.get(id);
    if (!record) {
      return {
        matches: 0,
        reason: `stale or unknown observation node id "${id}"; `
          + "the id expired with its observation and nothing was executed",
      };
    }
    const { nodes, text } = await this.snapshot();
    const current = nodes.find((n) => n.ref === record.ref)
      ?? nodes.find((n) => n.role === record.role
        && n.accessibleName === record.name
        && (!record.testId || n.testId === record.testId));
    if (!current) {
      return {
        matches: 0,
        reason: `observed node "${id}" is no longer present; nothing was executed`,
      };
    }
    const synthesized = synthesizeStableLocator(text, {
      ref: current.ref, ...(current.testId ? { testId: current.testId } : {}),
    });
    if (!synthesized.ok) {
      return { matches: 0, reason: synthesized.reason };
    }
    const hits = this.matchCandidate(nodes, synthesized.locator, text);
    if (hits.length !== 1 || hits[0]?.ref !== current.ref) {
      return {
        matches: hits.length,
        reason: hits.length > 1
          ? `synthesized locator matched ${hits.length} nodes; refusing to click the first`
          : "synthesized locator did not resolve to the selected node",
        locator: synthesized.locator,
      };
    }
    return { node: hits[0], matches: 1, locator: synthesized.locator };
  }

  private resolveInput(action: ExploreAction): string {
    if (action.input?.literal !== undefined) return action.input.literal;
    const ref = action.input?.valueRef;
    if (!ref) throw new Error("fill action needs input.literal or input.valueRef");
    const allowed = this.options.allowedInputRefs ?? [];
    if (!allowed.includes(ref)) {
      throw new Error(
        `input valueRef "${ref}" is not declared in scenario input_refs; `
        + "refusing to resolve an undeclared input reference");
    }
    const envName = this.options.secretRefs?.[ref]
      ?? `RIFT_SECRET_${ref.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    const value = this.options.env?.[envName] ?? process.env[envName];
    if (value === undefined) {
      throw new Error(
        `secret reference "${ref}" is not set in the environment (${envName})`);
    }
    this.secrets.push(value);
    return value;
  }

  async performAction(action: ExploreAction): Promise<ActionResult> {
    if (!this.context) throw new Error("exploration session not started");
    let current = action;
    const kind = current.action.kind;
    if (!(kind in EXPLORE_ACTION_CATEGORIES)) {
      const reason = `action kind "${kind}" is not in the Web Explore MVP whitelist`;
      this.record("deny", { action: sanitizedAction(current), reason });
      return { status: "DENIED", reason, code: "POLICY_BLOCKED" };
    }
    try {
      this.currentUrl = await this.readUrl();
    } catch {
      const reason = "current browser URL could not be verified; "
        + "pausing without collecting page content";
      this.record("pause", { action: sanitizedAction(current), reason });
      return { status: "PAUSED_FOR_HUMAN", reason, code: "URL_UNREADABLE" };
    }
    if (!this.originAllowed(this.currentUrl)) {
      const reason = `current origin is outside the allowlist (${redactUrl(this.currentUrl)}); paused without collecting page content`;
      this.record("pause", { action: sanitizedAction(current), reason });
      return { status: "PAUSED_FOR_HUMAN", reason, code: "ORIGIN_VIOLATION" };
    }
    // Press binding (PR #10): the verified agent-browser surface has
    // only a page-level `press <key>`; there is no target-level key
    // operation and no verified focus query. A target-scoped press
    // authorization must therefore never be spent on a global key
    // event whose actual recipient (focused element) is unknown.
    // Targeted press pauses fail-closed; untargeted navigation keys
    // remain page-level L-READ, submit-capable keys (Enter) stay
    // UNKNOWN in policy classification.
    if (kind === "press" && current.target.locatorCandidates.length > 0) {
      const reason = "target-level press is not supported by the verified "
        + "agent-browser surface (page-level press only, focus unverified); "
        + "refusing to spend target authorization on a global key event";
      this.record("pause", { action: sanitizedAction(current), reason });
      return { status: "PAUSED_FOR_HUMAN", reason, code: "POLICY_BLOCKED" };
    }

    // Resolve the actual target first (count-before-act): policy
    // adjudicates the resolved node, not the LLM's claim.
    let located: {
      node?: SnapshotNode; matches: number;
      locator?: LocatorCandidate;
      rejectedLocators?: LocatorCandidate[];
    } = { matches: 0 };
    const needsTarget = kind === "click" || kind === "fill"
      || kind === "wait_visible" || kind === "assert";
    if (needsTarget) {
      if (current.observedNode) {
        const observed = await this.resolveObservedNode(current);
        if (observed.reason && (observed.matches !== 1 || !observed.node)) {
          this.record("action", {
            action: sanitizedAction(current),
            reason: observed.reason, matches: observed.matches,
          });
          return {
            status: "FAILED", reason: observed.reason,
            matches: observed.matches,
            code: this.resultCode("FAILED", observed.reason,
              observed.matches > 1 ? "AMBIGUOUS" : undefined),
            ...(observed.matches > 1
              ? { matchingNodes: this.observedMatches(current) } : {}),
          };
        }
        located = observed;
        if (observed.node && observed.locator) {
          const resolved = await this.resolveDeclaredContainer(
            current, observed.node, observed.locator);
          located = { ...observed, ...resolved };
        }
        current = {
          ...current,
          target: {
            ...current.target,
            semantic: {
              role: located.node?.role ?? current.target.semantic.role,
              ...(located.node?.accessibleName
                ? { accessible_name: located.node.accessibleName } : {}),
              purpose: current.target.semantic.purpose,
            },
            locatorCandidates: located.locator
              ? [located.locator] : current.target.locatorCandidates,
          },
        };
      } else {
        located = await this.locate(current);
      }
      if (located.matches !== 1 || !located.node) {
        const reason = located.matches > 1
          ? `ambiguous target: ${located.matches} matches in scope; narrow scope or change anchor (never click the first)`
          : "target not found in current snapshot";
        const status = located.matches > 1 ? "PAUSED_FOR_HUMAN" : "FAILED";
        this.record(status === "PAUSED_FOR_HUMAN" ? "pause" : "action", {
          action: sanitizedAction(current), reason, matches: located.matches,
        });
        return {
          status, reason, matches: located.matches,
          code: located.matches > 1 ? "AMBIGUOUS" : "TARGET_NOT_FOUND",
          ...(located.matches > 1
            ? { matchingNodes: this.observedMatches(current) } : {}),
        };
      }
    }

    const resolvedTarget: SemanticNode | undefined = located.node
      ? {
          role: located.node.role,
          ...(located.node.accessibleName
            ? { accessibleName: located.node.accessibleName } : {}),
          ...(located.node.container
            ? { container: located.node.container } : {}),
        }
      : undefined;
    const baseContext: TrustedExplorationContext = {
      sessionId: this.sessionName,
      currentUrl: this.currentUrl,
      environment: this.context.environment,
      allowedOrigins: this.allowedOrigins(),
      ...(resolvedTarget ? { resolvedTarget } : {}),
      scenarioAuthorization: this.context.scenarioAuthorization,
      plannedActions: this.options.plannedActions ?? [],
      ...(this.options.plannedMatchMode
        ? { plannedMatchMode: this.options.plannedMatchMode } : {}),
      ...(this.options.policyRules
        ? { policyRules: this.options.policyRules } : {}),
      actualSideEffectLevel: "UNKNOWN",
    };
    baseContext.actualSideEffectLevel =
      classifySideEffect(current, baseContext).level;
    const human = this.options.humanClassification?.(current, baseContext);
    const trusted: TrustedExplorationContext = {
      ...baseContext,
      ...(human ? { humanClassification: human } : {}),
    };

    const decision = await this.policy.evaluate(current, trusted);
    this.record("policy_decision", {
      action: sanitizedAction(current),
      decision: decision.decision,
      ...(decision.decision !== "ALLOW" ? { reason: decision.reason } : {}),
      sideEffectLevel: trusted.actualSideEffectLevel,
    });
    if (decision.decision === "DENY") {
      this.record("deny", { action: sanitizedAction(current), reason: decision.reason });
      return {
        status: "DENIED", reason: decision.reason, matches: located.matches,
        code: this.resultCode("DENIED", decision.reason),
      };
    }
    if (decision.decision === "PAUSE_FOR_HUMAN") {
      this.record("pause", { action: sanitizedAction(current), reason: decision.reason });
      return {
        status: "PAUSED_FOR_HUMAN", reason: decision.reason,
        matches: located.matches,
        code: this.resultCode("PAUSED_FOR_HUMAN", decision.reason),
      };
    }
    const applicable = businessRulesForAction(this.options.businessRules, {
      kind,
      ...(resolvedTarget?.accessibleName
        ? { accessibleName: resolvedTarget.accessibleName } : {}),
      ...(resolvedTarget?.role ? { role: resolvedTarget.role } : {}),
    });
    if (applicable.length > 0) {
      const evidence = await this.extractPreconditionEvidence(applicable);
      const checked = evaluateBusinessPreconditions(applicable, evidence);
      if (!checked.ok) {
        this.record("deny", {
          action: sanitizedAction(current),
          code: PRECONDITION_FAILED,
          reason: checked.reason,
          evidence,
        });
        return {
          status: "DENIED", reason: checked.reason,
          code: "PRECONDITION_FAILED", matches: located.matches,
        };
      }
    }
    const consumed = this.policy.consumeAuthorization(
      decision.authorizationId, current, trusted);
    if (!consumed.ok) {
      const reason = `authorization consumption failed: ${consumed.reason ?? "unknown"}`;
      this.record("deny", { action: sanitizedAction(current), reason });
      return {
        status: "DENIED", reason, matches: located.matches,
        code: "AUTHORIZATION_FAILED",
      };
    }

    const urlBefore = this.currentUrl;
    let snapshotBefore = "";
    if ((this.options.settleTimeoutMs ?? 0) > 0) {
      try { snapshotBefore = (await this.snapshot()).text; }
      catch { snapshotBefore = ""; }
    }
    try {
      if (needsTarget && located.locator) {
        const rechecked = await this.locate({
          ...current,
          target: {
            ...current.target,
            locatorCandidates: [located.locator],
          },
        });
        if (rechecked.matches !== 1 || !rechecked.node
          || (located.node?.ref && rechecked.node.ref
            && rechecked.node.ref !== located.node.ref)) {
          const reason = "page changed before actuation; synthesized "
            + "locator no longer uniquely resolves to the selected node";
          this.record("action", {
            action: sanitizedAction(current), reason,
            matches: rechecked.matches,
          });
          return {
            status: "FAILED", reason, matches: rechecked.matches,
            code: rechecked.matches > 1 ? "AMBIGUOUS" : "STALE_NODE",
            ...(rechecked.matches > 1
              ? { matchingNodes: this.observedMatches(current) } : {}),
          };
        }
        located = { ...located, node: rechecked.node };
      }
      await this.execute(current, located.node);
    } catch (e) {
      const reason = this.scrub((e as Error).message);
      this.record("action", {
        action: sanitizedAction(current), status: "FAILED", reason,
      });
      return {
        status: "FAILED", reason, matches: located.matches,
        code: "EXECUTION_FAILED",
      };
    }
    try {
      this.currentUrl = await this.readUrl();
    } catch {
      const reason = "post-action browser URL could not be verified; "
        + "pausing without collecting page content";
      this.record("pause", { action: sanitizedAction(current), reason });
      return {
        status: "PAUSED_FOR_HUMAN", reason, matches: located.matches,
        code: "URL_UNREADABLE",
      };
    }
    if (kind === "click" || kind === "fill" || kind === "open"
      || kind === "press") {
      await this.waitForSettled(urlBefore, snapshotBefore);
      try { this.currentUrl = await this.readUrl(); }
      catch { /* origin/url checks below still fail closed */ }
    }
    // Post-action origin re-validation FIRST (PR #10): a redirect out
    // of the allowlist pauses exploration, and the unauthorized page
    // is never observed/snapshotted/screenshotted.
    if (!this.originAllowed(this.currentUrl)) {
      const reason = `post-action origin ${redactUrl(this.currentUrl)} is outside the allowlist; paused without collecting page content`;
      this.record("pause", { action: sanitizedAction(current), reason });
      return {
        status: "PAUSED_FOR_HUMAN", reason, matches: located.matches,
        code: "ORIGIN_VIOLATION",
      };
    }
    const observation = await this.observe();
    this.record("action", {
      action: sanitizedAction(current), status: "EXECUTED",
      matches: located.matches, url: redactUrl(this.currentUrl),
      urlBefore: redactUrl(urlBefore),
      urlAfter: redactUrl(this.currentUrl),
      ...(located.node?.ref ? { matchedRef: located.node.ref } : {}),
    });
    if (this.options.businessPostconditions?.length) {
      const evidence = await this.extractPostconditionEvidence(
        this.options.businessPostconditions);
      const checked = evaluateBusinessPostconditions(
        this.options.businessPostconditions, evidence);
      if (checked.rejected) {
        this.record("deny", {
          action: sanitizedAction(current),
          code: "BUSINESS_REJECTED",
          reason: checked.reason,
          evidence,
        });
        const trustedLevel = trustedEffectiveSideEffect(current, trusted);
        return {
          status: "EXECUTED",
          code: "BUSINESS_REJECTED",
          reason: checked.reason,
          matches: located.matches,
          observation,
          trustedSideEffectLevel: trustedLevel,
          executedWrite: trustedLevel === "L-WRITE",
        };
      }
    }
    const resolvedScope = {
      ...(current.target.scope ?? {}),
      ...(located.node?.container
        ? { container: located.node.container } : {}),
    };
    const trustedLevel = trustedEffectiveSideEffect(current, trusted);
    return {
      status: "EXECUTED", code: "EXECUTED",
      matches: located.matches, observation,
      trustedSideEffectLevel: trustedLevel,
      executedWrite: trustedLevel === "L-WRITE",
      ...(Object.keys(resolvedScope).length > 0
        ? { resolvedScope } : {}),
      ...(located.locator ? { resolvedLocator: located.locator } : {}),
      ...(located.rejectedLocators?.length
        ? { rejectedLocators: located.rejectedLocators } : {}),
    };
  }

  /** Extract declared assertion/postcondition evidence from the live
   *  page. Selectors stay inside the session and never enter
   *  Observation or the proposer prompt. */
  async extractEvidence(
    extract: Record<string, LocatorCandidate>,
  ): Promise<Record<string, string>> {
    const evidence: Record<string, string> = {};
    for (const [field, candidate] of Object.entries(extract)) {
      const text = await this.readLocatorText(candidate);
      if (text) evidence[field] = text;
    }
    return evidence;
  }

  private async extractPostconditionEvidence(
    rules: BusinessPostcondition[],
  ): Promise<Record<string, string>> {
    const extract = extractFieldsForPostconditions(rules);
    const evidence: Record<string, string> = {};
    for (const [field, candidate] of Object.entries(extract)) {
      const text = await this.readLocatorText(candidate);
      if (text) evidence[field] = text;
    }
    return evidence;
  }

  private async extractPreconditionEvidence(
    rules: BusinessRule[],
  ): Promise<Record<string, string>> {
    const extract = extractFieldsForPreconditions(rules);
    const evidence: Record<string, string> = {};
    for (const [field, candidate] of Object.entries(extract)) {
      const text = await this.readLocatorText(candidate);
      if (text) evidence[field] = text;
    }
    return evidence;
  }

  private async readLocatorText(
    candidate: LocatorCandidate,
  ): Promise<string | undefined> {
    try {
      if (candidate.strategy === "adapter_native") {
        const selector = candidate.value ?? "";
        if (!isCssSelector(selector)) return undefined;
        return await this.readVisibleText(selector);
      }
      if (candidate.strategy === "test_id" && candidate.value) {
        return await this.readVisibleText(testIdSelector(candidate.value));
      }
      const located = await this.locate({
        intent: "extract business precondition evidence",
        action: { kind: "assert" },
        target: {
          semantic: {
            role: candidate.role ?? "generic",
            purpose: "extract business precondition evidence",
          },
          locatorCandidates: [candidate],
        },
        expectedSideEffect: "L-READ",
      });
      if (located.matches !== 1 || !located.node) return undefined;
      if (located.node.ref) return await this.readVisibleText(`@${located.node.ref}`);
      if (located.node.testId) {
        return await this.readVisibleText(testIdSelector(located.node.testId));
      }
      return located.node.accessibleName;
    } catch {
      return undefined;
    }
  }

  private async countSelector(selector: string): Promise<number> {
    const r = await this.run(["get", "count", selector, "--json"]);
    if (r.code !== 0) return 0;
    const data = parseJsonData(r.stdout);
    return typeof data?.count === "number" ? data.count : 0;
  }

  private async isVisible(selector: string): Promise<boolean> {
    const r = await this.run(["is", "visible", selector, "--json"]);
    if (r.code !== 0) return false;
    const data = parseJsonData(r.stdout);
    return data?.visible === true;
  }

  /** Read text only from a visible match. Hidden DOM nodes fail closed. */
  private async readVisibleText(selector: string): Promise<string | undefined> {
    if (selector.startsWith("@")) {
      if (!(await this.isVisible(selector))) return undefined;
      return await this.readText(selector);
    }
    const evaluated = await this.run(["eval", visibleExtractScript(selector), "--json"]);
    if (evaluated.code === 0) {
      const data = parseJsonData(evaluated.stdout);
      const result = (data?.result ?? data) as Record<string, unknown> | undefined;
      if (result?.riftVisibleExtract === true) {
        const visibleCount = typeof result.visibleCount === "number"
          ? result.visibleCount : 0;
        if (visibleCount !== 1) return undefined;
        const text = typeof result.text === "string" ? result.text.trim() : "";
        return text || undefined;
      }
    }
    const count = await this.countSelector(selector);
    if (count !== 1) return undefined;
    if (!(await this.isVisible(selector))) return undefined;
    return await this.readText(selector);
  }

  private async readText(selector: string): Promise<string | undefined> {
    const r = await this.run(["get", "text", selector, "--json"]);
    if (r.code !== 0) return undefined;
    const data = parseJsonData(r.stdout);
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    return text || undefined;
  }

  private async execute(
    action: ExploreAction, node: SnapshotNode | undefined,
  ): Promise<void> {
    const kind = action.action.kind;
    let args: string[] | undefined;
    if (kind === "open") {
      const url = new URL(
        action.action.path as string,
        this.currentUrl || this.context?.baseUrl).toString();
      args = ["open", url];
    } else if (kind === "press") {
      if (!action.action.key) throw new Error("press action needs a key");
      args = ["press", action.action.key];
    } else if (kind === "click" || kind === "fill") {
      if (!node) throw new Error(`${kind} action has no resolved target`);
      const target = node.ref
        ? `@${node.ref}`
        : testIdSelector(node.testId as string, node.container);
      args = kind === "fill"
        ? ["fill", target, this.resolveInput(action)]
        : ["click", target];
    }
    // observe / wait_visible / assert: unique presence already proven.
    if (!args) return;
    const r = await this.run(args);
    if (r.code !== 0) {
      throw new Error(`${kind} failed: ${this.scrub(r.stderr || r.stdout)}`);
    }
  }

  async collectTrace(): Promise<ExplorationTrace> {
    return {
      explorationId: this.context?.explorationId ?? "unknown",
      events: [...this.events],
    };
  }

  async close(): Promise<void> {
    this.policy.closeSession(this.sessionName);
    await this.run(["close"]).catch(() => undefined);
  }
}
