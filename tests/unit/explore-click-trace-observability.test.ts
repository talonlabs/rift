import { describe, expect, it } from "vitest";
import {
  AgentBrowserExplorationSession,
  runExploration,
  type ExploreAction,
  type ExploreContext,
  type LlmProvider,
  type ProviderRequest,
} from "../../packages/explorer/src/index.js";

const CONTEXT: ExploreContext = {
  explorationId: "exp-click-trace",
  scenarioId: "product.view_flow",
  environment: "local",
  baseUrl: "https://www.saucedemo.com/inventory.html?access_token=tok-before&page=1",
  scenarioAuthorization: "L-READ",
  budget: { tokens: 20_000, steps: 8, wallClockMs: 60_000 },
  app: "saucedemo",
};

const URL_BEFORE =
  "https://www.saucedemo.com/inventory.html?access_token=tok-before&page=1";
const URL_AFTER =
  "https://www.saucedemo.com/inventory-item.html?id=4&access_token=tok-after&code=secret-code";

function clickBackpack(): ExploreAction {
  return {
    intent: "open Sauce Labs Backpack details",
    action: { kind: "click" },
    target: {
      scope: { app: "saucedemo" },
      semantic: {
        role: "link",
        accessible_name: "Sauce Labs Backpack",
        purpose: "open product details",
      },
      locatorCandidates: [
        {
          strategy: "role_name",
          role: "link",
          name: "Sauce Labs Backpack",
          exact: true,
        },
      ],
    },
    expectedSideEffect: "L-READ",
  };
}

function inventoryBrowser() {
  let url = URL_BEFORE;
  const tree = `
- main
  - link "Sauce Labs Backpack" [ref=e16]
  - button "Add to cart" [ref=e17]
`;
  const refs = {
    e16: { role: "link", name: "Sauce Labs Backpack" },
    e17: { role: "button", name: "Add to cart" },
  };
  return {
    run: async (args: string[]) => {
      const cmd = args.slice(2);
      const json = (data: unknown) => ({
        code: 0,
        stdout: JSON.stringify({ success: true, data }),
        stderr: "",
      });
      if (cmd[0] === "open") {
        url = cmd[1] ?? url;
        return { code: 0, stdout: "ok", stderr: "" };
      }
      if (cmd[0] === "get" && cmd[1] === "url") return json({ url });
      if (cmd[0] === "snapshot") return json({ refs, snapshot: tree });
      if (cmd[0] === "click") {
        url = URL_AFTER;
        return { code: 0, stdout: "ok", stderr: "" };
      }
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
}

describe("executed click trace observability", () => {
  it("records redacted urlBefore/urlAfter and matchedRef only on the executed action trace", async () => {
    const browser = inventoryBrowser();
    const session = new AgentBrowserExplorationSession({
      runCommand: browser.run,
    });
    await session.start(CONTEXT);
    const observation = await session.observe();
    expect(JSON.stringify(observation)).not.toMatch(/@e\d+|\[ref=|"ref"|matchedRef/);
    expect(observation.url).not.toContain("tok-before");
    expect(observation.url).toContain("access_token=REDACTED");

    const result = await session.performAction(clickBackpack());
    expect(result.status, result.reason).toBe("EXECUTED");
    expect(JSON.stringify(result.observation)).not.toMatch(
      /@e\d+|\[ref=|"ref"|matchedRef/);

    const trace = await session.collectTrace();
    const executed = trace.events.find((event) =>
      event.type === "action" && event.detail.status === "EXECUTED");
    expect(executed).toBeDefined();
    expect(executed?.detail.urlBefore).toBe(
      "https://www.saucedemo.com/inventory.html?access_token=REDACTED&page=1");
    expect(executed?.detail.urlAfter).toBe(
      "https://www.saucedemo.com/inventory-item.html?id=4&access_token=REDACTED&code=REDACTED");
    expect(executed?.detail.matchedRef).toBe("e16");

    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain("tok-before");
    expect(serialized).not.toContain("tok-after");
    expect(serialized).not.toContain("secret-code");
    await session.close();
  });

  it("never sends matchedRef or runtime refs from the trace into the proposer prompt", async () => {
    const browser = inventoryBrowser();
    const session = new AgentBrowserExplorationSession({
      runCommand: browser.run,
    });
    const prompts: string[] = [];
    let turn = 0;
    const provider: LlmProvider = {
      providerId: "fake",
      modelId: "fake-1",
      async complete(request: ProviderRequest) {
        prompts.push(
          request.system + request.messages.map((m) => m.content).join("\n"));
        turn += 1;
        if (turn === 1) {
          const proposal = {
            status: "action",
            gap: "product.view_flow",
            node: "n1",
            kind: "click",
          };
          return {
            content: JSON.stringify(proposal),
            structured: proposal,
            usage: { inputTokens: 10, outputTokens: 5 },
            provider: "fake",
            model: "fake-1",
            finishReason: "stop",
          };
        }
        return {
          content: JSON.stringify({ status: "blocked", reason: "stop" }),
          structured: { status: "blocked", reason: "stop" },
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: "fake",
          model: "fake-1",
          finishReason: "stop",
        };
      },
    };

    await runExploration({
      provider,
      session,
      context: CONTEXT,
      intent: "Open the Sauce Labs Backpack product details.",
      gaps: ["product.view_flow"],
      availableAssertionContracts: ["product.viewed"],
      exposePlannedWritesToProposer: false,
    });

    const prompt = prompts.join("\n");
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompt).not.toContain("matchedRef");
    expect(prompt).not.toMatch(/@e\d+|\[ref=e16\]|"ref":"e16"/);
    expect(prompt).not.toContain("tok-before");
    expect(prompt).not.toContain("tok-after");
    expect(prompt).not.toContain("secret-code");

    const trace = await session.collectTrace();
    const executed = trace.events.find((event) =>
      event.type === "action" && event.detail.status === "EXECUTED");
    expect(executed?.detail.matchedRef).toBe("e16");
  });
});
