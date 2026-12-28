import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdtempSync, readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssertionContract, LocatorCandidate } from "../../packages/contracts/src/index.js";
import {
  confirmExploreCandidate,
  estimateConversationInputTokens,
  generateExploreCandidates,
  runExploration,
  compactObservationSnapshot,
  type ActionResult,
  type ExploreAction,
  type ExploreContext,
  type ExplorationSession,
  type LlmProvider,
  type Observation,
  type ProviderRequest,
  type SemanticNode,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-pr7",
  scenarioId: "article.author_flow",
  environment: "local",
  baseUrl: "http://127.0.0.1:4100",
  scenarioAuthorization: "L-WRITE",
  budget: { tokens: 200_000, steps: 60, wallClockMs: 900_000 },
  app: "conduit",
};

const TITLE = "RIFT unguided authored article";

const ARTICLE_CONTRACT: AssertionContract = {
  id: "article.authored",
  kind: "business_state",
  expected: { entity: "article", fields: { article_title: TITLE } },
  evidence: { required: ["article_title"] },
  failure_policy: { on_missing_evidence: "fail" },
};

const ARTICLE_EXTRACT: Record<string, LocatorCandidate> = {
  article_title: {
    strategy: "role_name", role: "heading", name: TITLE, exact: true,
  },
};

function filler(prefix: string, count: number): SemanticNode[] {
  return Array.from({ length: count }, (_, i) => ({
    role: "text",
    accessibleName: `${prefix} filler paragraph ${i} `
      + "lorem ipsum dolor sit amet consectetur adipiscing elit ".repeat(4),
  }));
}

function conduitObservation(
  step: number, published: boolean,
): Observation {
  const editor: SemanticNode[] = [
    { id: `n${step}1`, role: "link", accessibleName: "New Article" },
    { id: `n${step}2`, role: "textbox", accessibleName: "Article Title" },
    {
      id: `n${step}3`, role: "textbox",
      accessibleName: "What's this article about?",
    },
    {
      id: `n${step}4`, role: "textbox",
      accessibleName: "Write your article (in markdown)",
    },
    { id: `n${step}5`, role: "button", accessibleName: "Publish Article" },
    ...filler(`editor-${step}`, 18),
  ];
  const detail: SemanticNode[] = [
    { id: `n${step}9`, role: "heading", accessibleName: TITLE },
    { role: "text", accessibleName: TITLE },
    ...filler(`detail-${step}`, 18),
  ];
  return {
    url: published
      ? "http://127.0.0.1:4100/article/rift-unguided-authored-article"
      : "http://127.0.0.1:4100/editor",
    snapshot: published ? detail : editor,
    fields: published ? { article_title: TITLE } : {},
    observedAt: "2026-12-28T00:00:00.000Z",
    observationId: step,
  };
}

class ConduitSession implements ExplorationSession {
  step = 0;
  published = false;
  extractCalls: Array<Record<string, LocatorCandidate>> = [];
  async start(): Promise<void> { /* noop */ }
  async observe(): Promise<Observation> {
    return conduitObservation(this.step + 1, this.published);
  }
  async performAction(action: ExploreAction): Promise<ActionResult> {
    this.step += 1;
    if (action.action.kind === "click"
      && action.target.semantic.accessible_name === "Publish Article") {
      this.published = true;
    }
    return {
      status: "EXECUTED",
      code: "EXECUTED",
      matches: 1,
      observation: conduitObservation(this.step + 1, this.published),
      resolvedScope: { app: "conduit" },
      resolvedLocator: {
        strategy: "role_name",
        role: action.target.semantic.role,
        name: action.target.semantic.accessible_name,
        exact: true,
      },
      executedWrite: action.action.kind === "fill"
        || action.target.semantic.accessible_name === "Publish Article",
      trustedSideEffectLevel: action.action.kind === "fill"
        || action.target.semantic.accessible_name === "Publish Article"
        ? "L-WRITE" : "L-READ",
    };
  }
  async extractEvidence(
    extract: Record<string, LocatorCandidate>,
  ): Promise<Record<string, string>> {
    this.extractCalls.push(extract);
    return this.published ? { article_title: TITLE } : {};
  }
  async collectTrace() {
    return { explorationId: CONTEXT.explorationId, events: [] };
  }
  async close(): Promise<void> { /* noop */ }
}

function writeProposal(step: number, gapCompleted = false) {
  const names = [
    "New Article",
    "Article Title",
    "What's this article about?",
    "Write your article (in markdown)",
    "Publish Article",
  ];
  const kinds = ["click", "fill", "fill", "fill", "click"] as const;
  const name = names[step] ?? "Publish Article";
  const kind = kinds[step] ?? "click";
  return {
    status: "action",
    gap: "article.author",
    gapCompleted,
    step: {
      stepKey: `article.author.step_${step + 1}`,
      assertionContracts: ["article.authored"],
    },
    action: {
      intent: `${kind} ${name}`,
      action: { kind },
      target: {
        scope: { app: "conduit" },
        semantic: {
          role: kind === "fill" ? "textbox" : kind === "click" && name === "New Article"
            ? "link" : "button",
          accessible_name: name,
          purpose: `${kind} ${name}`,
        },
        locatorCandidates: [{
          strategy: "role_name",
          role: kind === "fill" ? "textbox" : name === "New Article" ? "link" : "button",
          name,
          exact: true,
        }],
      },
      ...(kind === "fill"
        ? { input: { valueRef: "conduit-article-title" } } : {}),
      expectedSideEffect: kind === "fill" || name === "Publish Article"
        ? "L-WRITE" : "L-READ",
    },
  };
}

function recordingProvider(
  proposals: unknown[],
  turns: Array<Array<{ role: string; content: string }>>,
  systems: string[],
): LlmProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    async complete(request: ProviderRequest) {
      systems.push(request.system);
      turns.push(request.messages.map((m) => ({ ...m })));
      const structured = proposals.shift()
        ?? { status: "blocked", reason: "script exhausted" };
      return {
        content: JSON.stringify(structured),
        structured,
        usage: { inputTokens: 20, outputTokens: 10 },
        provider: "fake", model: "fake-1", finishReason: "stop",
      };
    },
  };
}

const WRITE_PROPOSALS = [
  writeProposal(0),
  writeProposal(1),
  writeProposal(2),
  writeProposal(3),
  writeProposal(4, true),
];

describe("v0.2 PR 7 compact exploration context and completion", () => {
  it("uses at least 30% fewer input tokens than full history on a 5-step write replay", async () => {
    const compactTurns: Array<Array<{ role: string; content: string }>> = [];
    const fullTurns: Array<Array<{ role: string; content: string }>> = [];
    const compactSystems: string[] = [];
    const fullSystems: string[] = [];
    const compact = await runExploration({
      provider: recordingProvider([...WRITE_PROPOSALS], compactTurns, compactSystems),
      session: new ConduitSession(),
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.authored"],
      domainContext: [{
        id: "conduit.rules",
        text: "An authored article is complete when the detail page shows its title.",
      }],
      historyMode: "compact",
    });
    const full = await runExploration({
      provider: recordingProvider([...WRITE_PROPOSALS], fullTurns, fullSystems),
      session: new ConduitSession(),
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.authored"],
      domainContext: [{
        id: "conduit.rules",
        text: "An authored article is complete when the detail page shows its title.",
      }],
      historyMode: "full",
    });
    expect(compact.status, compact.reason).toBe("completed");
    expect(full.status, full.reason).toBe("completed");
    expect(compactTurns).toHaveLength(5);
    expect(fullTurns).toHaveLength(5);
    const compactTokens = estimateConversationInputTokens(
      compactSystems[0] ?? "", compactTurns);
    const fullTokens = estimateConversationInputTokens(
      fullSystems[0] ?? "", fullTurns);
    expect(compactTokens).toBeLessThanOrEqual(fullTokens * 0.7);
    const laterCompact = compactTurns[4]?.map((m) => m.content).join("\n") ?? "";
    expect(laterCompact).toContain("actionHistory");
    expect(laterCompact).toContain("Publish a new article");
    expect(laterCompact).toContain("detail page shows its title");
    expect(laterCompact).not.toContain("editor-1 filler paragraph 0");
    const laterFull = fullTurns[4]?.map((m) => m.content).join("\n") ?? "";
    expect(laterFull).toContain("editor-1 filler paragraph 0");
  });

  it("completes the write flow without a separate final model call when the assertion holds", async () => {
    const turns: Array<Array<{ role: string; content: string }>> = [];
    const session = new ConduitSession();
    const result = await runExploration({
      provider: recordingProvider(
        WRITE_PROPOSALS.map((proposal) => ({
          ...proposal, gapCompleted: false,
        })),
        turns,
        [],
      ),
      session,
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.authored"],
      extractableAssertions: [{
        id: "article.authored",
        gap: "article.author",
        contract: ARTICLE_CONTRACT,
        extract: ARTICLE_EXTRACT,
      }],
    });
    expect(result.status, result.reason).toBe("completed");
    expect(result.completedGaps).toEqual(["article.author"]);
    expect(turns).toHaveLength(5);
    expect(result.draftSteps).toHaveLength(5);
    expect(result.draftSteps[4]?.completesGap).toBe(true);
    const prompt = turns.flatMap((turn) => turn.map((m) => m.content)).join("\n");
    expect(prompt).toContain("goalSatisfied");
    expect(prompt).not.toContain("article_title");
    expect(prompt).not.toContain("role_name");
    expect(JSON.stringify(ARTICLE_EXTRACT)).toContain("heading");
    expect(prompt).not.toContain("\"strategy\":\"role_name\"");
    const [generated] = generateExploreCandidates({
      scenarioId: CONTEXT.scenarioId,
      explorationId: CONTEXT.explorationId,
      exploredAt: "2026-12-28T00:00:00.000Z",
      provider: "fake", model: "fake-1",
      environment: "local", sideEffectLevel: "L-WRITE",
      draftSteps: result.draftSteps,
      gapRecords: result.gapRecords,
      exploredGaps: ["article.author"],
      completedGaps: result.completedGaps,
      explorationStatus: result.status,
      reuseDecisions: [],
      reusedCapabilities: ["identity.login"],
      budget: CONTEXT.budget,
      cost: result.cost,
      existingAssertionKinds: {},
      scenarioAssertions: [],
      assertionSpecs: {
        "article.authored": {
          kind: "business_state",
          expected: { entity: "article", fields: { article_title: TITLE } },
          evidenceRequired: ["article_title"],
          extract: ARTICLE_EXTRACT,
        },
      },
    });
    const steps = generated?.candidate.recipe.steps ?? [];
    expect(steps).toHaveLength(5);
    expect(steps[0]?.action?.extract).toBeUndefined();
    expect(steps[3]?.action?.extract).toBeUndefined();
    expect(steps[4]?.action?.extract).toEqual(ARTICLE_EXTRACT);
    expect(generated?.unresolvedGaps).toEqual([]);
  });

  it("attaches declared extractable assertions to the auto-completed step", async () => {
    const session = new ConduitSession();
    const first = writeProposal(0);
    first.step.assertionContracts = ["article.opened"];
    const result = await runExploration({
      provider: recordingProvider([
        first,
        writeProposal(1),
      ], [], []),
      session,
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.opened", "article.authored"],
      extractableAssertions: [{
        id: "article.authored",
        gap: "article.author",
        contract: ARTICLE_CONTRACT,
        extract: ARTICLE_EXTRACT,
      }],
    });
    // The first Conduit action does not publish, so the assertion is
    // still false and exploration continues. Drive a session that
    // already shows the title after the first executed action.
    expect(result.completedGaps).toEqual([]);

    class AlreadyPublishedSession extends ConduitSession {
      override async performAction(action: ExploreAction): Promise<ActionResult> {
        this.published = true;
        return super.performAction(action);
      }
    }
    const completed = await runExploration({
      provider: recordingProvider([first], [], []),
      session: new AlreadyPublishedSession(),
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.opened", "article.authored"],
      extractableAssertions: [{
        id: "article.authored",
        gap: "article.author",
        contract: ARTICLE_CONTRACT,
        extract: ARTICLE_EXTRACT,
      }],
    });
    expect(completed.status, completed.reason).toBe("completed");
    expect(completed.draftSteps).toHaveLength(1);
    expect(completed.draftSteps[0]?.assertionContracts).toContain("article.authored");
    expect(completed.draftSteps[0]?.completesGap).toBe(true);
  });

  it("does not produce a confirmable candidate when the model says done and the assertion is false", async () => {
    const session = new ConduitSession();
    const result = await runExploration({
      provider: recordingProvider([
        { status: "done", gap: "article.author" },
        { status: "blocked", reason: "assertion still false" },
      ], [], []),
      session,
      context: CONTEXT,
      intent: "Publish a new article so the detail page shows the authored title.",
      gaps: ["article.author"],
      availableAssertionContracts: ["article.authored"],
      extractableAssertions: [{
        id: "article.authored",
        gap: "article.author",
        contract: ARTICLE_CONTRACT,
        extract: ARTICLE_EXTRACT,
      }],
    });
    expect(result.status).not.toBe("completed");
    expect(result.completedGaps).toEqual([]);
    const [generated] = generateExploreCandidates({
      scenarioId: CONTEXT.scenarioId,
      explorationId: CONTEXT.explorationId,
      exploredAt: "2026-12-28T00:00:00.000Z",
      provider: "fake", model: "fake-1",
      environment: "local", sideEffectLevel: "L-WRITE",
      draftSteps: result.draftSteps.length > 0
        ? result.draftSteps
        : [{
            stepKey: "article.author.step_1",
            gap: "article.author",
            intent: "noop",
            scope: { app: "conduit" },
            semantic: { role: "button", purpose: "noop" },
            locatorCandidates: [{
              strategy: "role_name", role: "button",
              name: "Publish Article", exact: true,
            }],
            action: { kind: "click" },
            assertionContracts: ["article.authored"],
          }],
      gapRecords: result.gapRecords,
      exploredGaps: ["article.author"],
      completedGaps: result.completedGaps,
      explorationStatus: result.status,
      reuseDecisions: [],
      reusedCapabilities: [],
      budget: CONTEXT.budget,
      cost: result.cost,
      existingAssertionKinds: {},
      assertionSpecs: {
        "article.authored": {
          kind: "business_state",
          expected: { entity: "article", fields: { article_title: TITLE } },
          evidenceRequired: ["article_title"],
          extract: ARTICLE_EXTRACT,
        },
      },
    });
    expect(generated?.unresolvedGaps.length).toBeGreaterThan(0);
    if (!generated) throw new Error("expected a generated candidate");
    expect(() => confirmExploreCandidate(
      generated.candidate,
      generated.draftSnapshot,
      { by: "pr7", at: "2026-12-28T00:00:00.000Z", toolVersion: "0.1.0" },
    )).toThrow(/unresolved gaps/);
  });

  it("truncates a large page by keeping actionable nodes and surrounding context", () => {
    const snapshot: SemanticNode[] = [
      {
        role: "list",
        children: [
          {
            role: "listitem",
            children: [
              { role: "text", accessibleName: "ORD-KEEP-CONTEXT" },
              { id: "n1", role: "button", accessibleName: "View details" },
            ],
          },
        ],
      },
      ...Array.from({ length: 80 }, (_, i) => ({
        role: "text",
        accessibleName: `unrelated catalog blurb ${i} ${"x".repeat(40)}`,
      })),
    ];
    const compacted = compactObservationSnapshot(snapshot, {
      nodeCap: 20, charCap: 2_500,
    });
    expect(compacted.truncation.truncated).toBe(true);
    expect(compacted.truncation.keptNodeCount)
      .toBeLessThan(compacted.truncation.originalNodeCount);
    const names = JSON.stringify(compacted.snapshot);
    expect(names).toContain("View details");
    expect(names).toContain("ORD-KEEP-CONTEXT");
    expect(names).not.toContain("unrelated catalog blurb 79");
    expect(compacted.truncation.prioritizedActionable).toBeGreaterThan(0);
    expect(compacted.truncation.reason).toMatch(/actionable/i);
  });

  it("keeps listitem sibling context within both caps when actionable rows exceed nodeCap", () => {
    const nodeCap = 20;
    const charCap = 4_000;
    const snapshot: SemanticNode[] = [
      {
        role: "list",
        children: Array.from({ length: 16 }, (_, i) => ({
          role: "listitem",
          children: [
            { role: "text", accessibleName: `ROW-CONTEXT-${i}` },
            {
              id: `n${i + 1}`,
              role: "button",
              accessibleName: `Open item ${i}`,
            },
          ],
        })),
      },
    ];
    const compacted = compactObservationSnapshot(snapshot, { nodeCap, charCap });
    expect(compacted.truncation.truncated).toBe(true);
    expect(compacted.truncation.keptNodeCount).toBeLessThanOrEqual(nodeCap);
    expect(compacted.truncation.keptChars).toBeLessThanOrEqual(charCap);
    expect(compacted.truncation.keptNodeCount).toBeGreaterThan(0);
    const names = JSON.stringify(compacted.snapshot);
    expect(names).toContain("Open item 0");
    expect(names).toContain("ROW-CONTEXT-0");
    const keptButtons = [...names.matchAll(/Open item (\d+)/g)]
      .map((match) => match[1]);
    expect(keptButtons.length).toBeGreaterThan(0);
    for (const index of keptButtons) {
      expect(names).toContain(`ROW-CONTEXT-${index}`);
    }
  });

  it("keeps leading content on a large read-only page with no actionable nodes", () => {
    const nodeCap = 24;
    const charCap = 1_200;
    const snapshot: SemanticNode[] = Array.from({ length: 60 }, (_, i) => ({
      role: "text",
      accessibleName: `readonly paragraph ${i} ${"wiki ".repeat(12)}`,
    }));
    const compacted = compactObservationSnapshot(snapshot, { nodeCap, charCap });
    expect(compacted.truncation.truncated).toBe(true);
    expect(compacted.snapshot.length).toBeGreaterThan(0);
    expect(compacted.truncation.keptNodeCount).toBeGreaterThan(0);
    expect(compacted.truncation.keptNodeCount).toBeLessThanOrEqual(nodeCap);
    expect(compacted.truncation.keptChars).toBeLessThanOrEqual(charCap);
    expect(JSON.stringify(compacted.snapshot)).toContain("readonly paragraph 0");
    expect(compacted.truncation.prioritizedActionable).toBe(0);
  });

  it("records truncation on a large-page observation from the session", async () => {
    const blurbs = Array.from({ length: 70 }, (_, i) =>
      `    - StaticText "catalog blurb ${i} ${"word ".repeat(12)}"`).join("\n");
    const tree = `
- list
  - listitem
    - StaticText "Sauce Labs Backpack"
    - button "View details" [ref=e1]
${blurbs}
`;
    const { AgentBrowserExplorationSession } = await import(
      "../../packages/explorer/src/index.js");
    const session = new AgentBrowserExplorationSession({
      resumeExistingSession: true,
      runCommand: async (args) => {
        const cmd = args.slice(2);
        const json = (data: unknown) => ({
          code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "",
        });
        if (cmd[0] === "get" && cmd[1] === "url") {
          return json({ url: "http://127.0.0.1:4173/" });
        }
        if (cmd[0] === "snapshot") {
          return json({
            snapshot: tree,
            refs: { e1: { role: "button", name: "View details" } },
          });
        }
        if (cmd[0] === "screenshot") return json({});
        return json({});
      },
    } as ConstructorParameters<typeof AgentBrowserExplorationSession>[0]);
    await session.start({
      ...CONTEXT,
      baseUrl: "http://127.0.0.1:4173",
      explorationId: "exp-pr7-trunc",
    });
    const observation = await session.observe();
    expect(observation.truncated).toBe(true);
    expect(observation.truncation?.truncated).toBe(true);
    const trace = await session.collectTrace();
    const recorded = trace.events.find((event) =>
      event.type === "observation" && event.detail.truncated === true);
    expect(recorded?.detail.truncation).toBeTruthy();
    expect(JSON.stringify(observation.snapshot)).toContain("View details");
    await session.close();
  });

  it("regression replay still records llmCalls: 0", () => {
    const src = resolve("examples/demo-shop/project");
    const project = mkdtempSync(join(tmpdir(), "rift-pr7-regression-"));
    cpSync(src, project, { recursive: true });
    const stateDir = mkdtempSync(join(tmpdir(), "rift-pr7-regression-state-"));
    const fake = resolve("tests/fixtures/fake-agent-browser.mjs");
    const env = {
      ...process.env,
      FAKE_AGENT_BROWSER_STATE_DIR: stateDir,
      RIFT_AGENT_BROWSER_BIN: fake,
      RIFT_SECRET_DEMO_USERNAME: "demo-user",
      RIFT_SECRET_DEMO_PASSWORD: "demo-pass",
    };
    const out = execFileSync("node", [
      "apps/cli/dist/main.js", "regression", "checkout.happy_path",
      "--project", project, "--run-id", "pr7-regression",
    ], { encoding: "utf8", env });
    expect(out).toContain("regression PASSED");
    const index = JSON.parse(readFileSync(
      join(project, "evidence/pr7-regression.json"), "utf8")) as {
      llmCalls: number;
    };
    expect(index.llmCalls).toBe(0);
    expect(existsSync(join(project, "evidence/pr7-regression.json"))).toBe(true);
  }, 60_000);
});
