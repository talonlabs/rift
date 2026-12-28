import { isCssSelector } from "@rift/contracts";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { join, resolve } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { templateDir, webTemplateDir } from "../lib/assets.js";
import { parseOptions } from "../lib/options.js";

const INIT_BOOLEAN_FLAGS = [
  "force", "confirm-exploration", "non-interactive",
] as const;
const INIT_VALUE_FLAGS = [
  "name", "url", "goal", "expect", "evidence-field", "evidence-value",
  "extract-role", "extract-name", "extract-testid", "extract-css",
] as const;

const CAPABILITY_ID = "app.explore_goal";
const SCENARIO_ID = "app.goal_flow";
const START_ASSERTION_ID = "app.start_url";
const GOAL_ASSERTION_ID = "app.goal_met";
const FIELD_PATTERN = /^[a-z][a-z0-9_]*$/;

const DEFAULT_DENY_TERMS = [
  "Delete", "Pay", "Purchase", "Checkout", "Submit payment", "Place order",
];
const DEFAULT_WRITE_TERMS = [
  "Save", "Submit", "Delete", "Create", "Update", "Add", "Remove", "Confirm",
];

interface AppUrl {
  href: string;
  origin: string;
  pathname: string;
}

interface EvidenceExtract {
  strategy: "role_name" | "test_id" | "adapter_native";
  role?: string;
  name?: string;
  value?: string;
  exact?: boolean;
}

interface UrlInitAnswers {
  expect: string;
  evidenceField: string;
  evidenceValue: string;
  extract: EvidenceExtract;
  confirmExploration: boolean;
}

function substituteNames(dir: string, name: string): void {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) substituteNames(p, name);
    else {
      const text = readFileSync(p, "utf8");
      if (text.includes("{{PROJECT_NAME}}")) {
        writeFileSync(p, text.replaceAll("{{PROJECT_NAME}}", name));
      }
    }
  }
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function yamlList(values: string[], indent: string): string {
  return values.map((value) => `${indent}- ${yamlQuote(value)}`).join("\n");
}

/** Accept http(s) app URLs, including local development hosts.
 *  Origin is the sole exploration allowlist entry. */
export function parseAppUrl(raw: string): AppUrl {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid --url ${JSON.stringify(raw)}: not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `--url must be an http or https URL (got ${url.protocol.replace(":", "")})`);
  }
  if (url.username || url.password) {
    throw new Error("--url must not embed credentials");
  }
  if (!url.hostname) {
    throw new Error("--url is missing a hostname");
  }
  return {
    href: url.href,
    origin: url.origin,
    pathname: url.pathname || "/",
  };
}

function parseExtract(flags: Record<string, string>): EvidenceExtract | undefined {
  const role = flags["extract-role"]?.trim();
  const name = flags["extract-name"]?.trim();
  const testId = flags["extract-testid"]?.trim();
  const css = flags["extract-css"]?.trim();
  const declared = [role || name, testId, css].filter(Boolean).length;
  if (declared === 0) return undefined;
  if (declared > 1) {
    throw new Error(
      "declare exactly one evidence location: --extract-role/--extract-name, "
      + "--extract-testid, or --extract-css");
  }
  if (role || name) {
    if (!role || !name) {
      throw new Error("--extract-role and --extract-name must be used together");
    }
    return { strategy: "role_name", role, name, exact: true };
  }
  if (testId) return { strategy: "test_id", value: testId };
  if (!css || !isCssSelector(css)) {
    throw new Error(
      `--extract-css must be a single CSS selector the web runner can execute`);
  }
  return { strategy: "adapter_native", value: css };
}

function requireFieldName(value: string, flag: string): string {
  if (!FIELD_PATTERN.test(value)) {
    throw new Error(
      `${flag} must be a lowercase identifier matching ${FIELD_PATTERN}`);
  }
  return value;
}

async function promptLine(
  rl: ReturnType<typeof createInterface>, question: string,
): Promise<string> {
  const answer = (await rl.question(question)).trim();
  return answer;
}

async function collectUrlInitAnswers(
  flags: Record<string, string>,
): Promise<UrlInitAnswers> {
  const interactive = flags["non-interactive"] !== "true" && Boolean(input.isTTY);
  let expect = flags.expect?.trim() ?? "";
  let evidenceField = flags["evidence-field"]?.trim() ?? "";
  let evidenceValue = flags["evidence-value"]?.trim() ?? "";
  let extract = parseExtract(flags);
  let confirmExploration = flags["confirm-exploration"] === "true";

  if (!interactive) {
    if (!expect) {
      throw new Error(
        "non-interactive --url init requires --expect \"<business result>\"");
    }
    if (!evidenceField || !evidenceValue || !extract) {
      throw new Error(
        "non-interactive --url init requires --evidence-field, "
        + "--evidence-value, and one evidence location "
        + "(--extract-role/--extract-name, --extract-testid, or --extract-css)");
    }
    return {
      expect,
      evidenceField: requireFieldName(evidenceField, "--evidence-field"),
      evidenceValue,
      extract,
      confirmExploration,
    };
  }

  const rl = createInterface({ input, output });
  try {
    if (!expect) {
      expect = await promptLine(rl, "Expected business result: ");
    }
    if (!expect) throw new Error("expected business result is required");
    if (!evidenceField) {
      evidenceField = await promptLine(
        rl, "Evidence field name (for example login_heading): ");
    }
    if (!evidenceValue) {
      evidenceValue = await promptLine(rl, "Expected evidence value: ");
    }
    if (!extract) {
      const location = await promptLine(
        rl,
        "Evidence location (role:name, testid:<id>, or css:<selector>): ");
      extract = parseInteractiveExtract(location);
    }
    if (!confirmExploration) {
      const confirm = (await promptLine(
        rl,
        "Enable read-only exploration for this origin? Writes stay disabled. [y/N] ",
      )).toLowerCase();
      confirmExploration = confirm === "y" || confirm === "yes";
    }
  } finally {
    rl.close();
  }

  if (!evidenceField || !evidenceValue || !extract) {
    throw new Error("evidence field, expected value, and location are required");
  }
  return {
    expect,
    evidenceField: requireFieldName(evidenceField, "evidence field"),
    evidenceValue,
    extract,
    confirmExploration,
  };
}

function parseInteractiveExtract(raw: string): EvidenceExtract {
  const value = raw.trim();
  if (value.startsWith("testid:")) {
    const testId = value.slice("testid:".length).trim();
    if (!testId) throw new Error("testid evidence location is empty");
    return { strategy: "test_id", value: testId };
  }
  if (value.startsWith("css:")) {
    const css = value.slice("css:".length).trim();
    if (!isCssSelector(css)) {
      throw new Error("css evidence location must be a single executable selector");
    }
    return { strategy: "adapter_native", value: css };
  }
  const split = value.indexOf(":");
  if (split <= 0 || split === value.length - 1) {
    throw new Error(
      "evidence location must be role:name, testid:<id>, or css:<selector>");
  }
  return {
    strategy: "role_name",
    role: value.slice(0, split).trim(),
    name: value.slice(split + 1).trim(),
    exact: true,
  };
}

function readPathsFor(appUrl: AppUrl): string[] {
  const paths = new Set<string>(["/"]);
  if (appUrl.pathname && appUrl.pathname !== "/") paths.add(appUrl.pathname);
  return [...paths];
}

function writeUrlProject(options: {
  dest: string;
  name: string;
  goal: string;
  appUrl: AppUrl;
  answers: UrlInitAnswers;
}): void {
  const { dest, name, goal, appUrl, answers } = options;
  const readPaths = readPathsFor(appUrl);
  const explorationAllowed = answers.confirmExploration;
  writeFileSync(join(dest, "rift.yaml"), `schemaVersion: "0.1"

project:
  name: ${yamlQuote(name)}
  description: ${yamlQuote(`${name} RIFT web project for ${appUrl.origin}`)}

framework:
  version: "0.1.0"
  ai:
    # Optional BYOK provider for \`rift explore\`; run \`rift configure\`.
    # Secret references only — key values stay in RIFT_SECRET_<REF>.
    enabled: false

runners:
  - web

lifecycle:
  passesToTested: 1
  passesToStable: 2
  agingDays: 14

regression:
  llm: false
  failOnUnknown: true

evolution:
  autoPromote: false
  requireIndependentVerification: true
  preserveStableVersions: true

environments:
  local:
    baseUrl: ${yamlQuote(appUrl.href)}
    description: ${yamlQuote(
      `Origin allowlist: ${appUrl.origin}. Cross-origin navigation is denied.`)}
    exploration:
      allowed: ${explorationAllowed}
      policy:
        deny_terms:
${yamlList(DEFAULT_DENY_TERMS, "          ")}
        write_terms:
${yamlList(DEFAULT_WRITE_TERMS, "          ")}
        read_roles:
          - "link"
          - "tab"
        read_paths:
${yamlList(readPaths, "          ")}
`);

  writeFileSync(join(dest, "capabilities", `${CAPABILITY_ID}.yaml`), stringifyYaml({
    id: CAPABILITY_ID,
    name: "Explore the declared business goal",
    purpose: goal,
    tags: ["url-init", "read-only"],
    preconditions: [],
    postconditions: ["goal_evidenced"],
    assertionContracts: [START_ASSERTION_ID],
  }));

  writeFileSync(join(dest, "scenarios", `${SCENARIO_ID}.yaml`), stringifyYaml({
    id: SCENARIO_ID,
    name: goal,
    description: answers.expect,
    tags: ["url-init", "read-only"],
    capabilities: [CAPABILITY_ID],
    assertions: [START_ASSERTION_ID],
    assertion_specs: {
      [GOAL_ASSERTION_ID]: {
        kind: "business_state",
        description: answers.expect,
        expected: {
          entity: "goal",
          fields: { [answers.evidenceField]: answers.evidenceValue },
        },
        evidence_required: [answers.evidenceField],
        extract: { [answers.evidenceField]: answers.extract },
      },
    },
  }));

  writeFileSync(join(dest, "assertions", `${START_ASSERTION_ID}.yaml`), stringifyYaml({
    id: START_ASSERTION_ID,
    kind: "url_contains",
    description: "The browser reached the declared application origin",
    expected: { contains: appUrl.origin },
    evidence: { required: [] },
    failure_policy: { on_missing_evidence: "fail" },
  }));

  writeFileSync(join(dest, "domain", "goal.md"), `# Business goal

${goal}

## Expected result

${answers.expect}

## Evidence

- Field: \`${answers.evidenceField}\`
- Expected value: ${answers.evidenceValue}
- Location: ${describeExtract(answers.extract)}
`);

  writeFileSync(join(dest, "domain", "exploration-policy.md"), `# Read-only exploration policy draft

This draft is generated by \`rift init --url\`. Review it before exploring.

- Application URL: ${appUrl.href}
- Origin allowlist: ${appUrl.origin}
- Cross-origin access: disabled
- Writes: disabled by default (\`rift explore\` stays at L-READ unless a
  human later passes \`--allow-writes\`)
- Exploration enabled: ${explorationAllowed ? "yes, after explicit confirmation" : "no; confirmation is still required"}

## Policy vocabulary

Hard-deny labels: ${DEFAULT_DENY_TERMS.join(", ")}

Write labels (classified, never authorized by this draft): ${DEFAULT_WRITE_TERMS.join(", ")}

Read-only roles: link, tab

Read-only paths: ${readPaths.join(", ")}

Undeclared interactions pause as UNKNOWN. Add project-specific
\`read_terms\` after you know the application's read-only controls.
`);
}

function describeExtract(extract: EvidenceExtract): string {
  if (extract.strategy === "role_name") {
    return `role ${extract.role} named ${extract.name}`;
  }
  if (extract.strategy === "test_id") return `test id ${extract.value}`;
  return `CSS selector ${extract.value}`;
}

function printUrlInitNext(target: string, explorationAllowed: boolean): void {
  console.log("  next:");
  if (!explorationAllowed) {
    console.log(
      "    review domain/exploration-policy.md, then set "
      + "environments.local.exploration.allowed: true after you confirm");
  }
  console.log(
    `    rift configure --project ${target} --enable --provider openai-compatible --model <model-id> --api-key-secret provider-key`);
  console.log(`    rift doctor --project ${target}`);
  console.log(`    rift explore ${SCENARIO_ID} --project ${target}`);
  console.log(
    `    rift explore ${SCENARIO_ID} --project ${target} --execute --unguided`);
  console.log(
    `    rift explore --confirm <candidate-id> --project ${target}`);
  console.log(`    rift verify <candidate-id> --project ${target}`);
  console.log(`    rift knowledge promote <candidate-id> --project ${target}`);
  console.log(`    rift regression ${SCENARIO_ID} --project ${target}`);
}

function assertKnownFlags(flags: Record<string, string>): void {
  const allowed = new Set<string>([
    ...INIT_BOOLEAN_FLAGS, ...INIT_VALUE_FLAGS,
  ]);
  for (const name of Object.keys(flags)) {
    if (!allowed.has(name)) {
      throw new Error(`unknown flag --${name} (see rift --help)`);
    }
  }
}

function refuseOccupied(dest: string, force: boolean): boolean {
  if (existsSync(dest) && readdirSync(dest).length > 0 && !force) {
    console.error(
      `✗ rift init: target directory is not empty: ${dest} (use --force to overwrite)`);
    return true;
  }
  return false;
}

function initDefaultProject(
  target: string, dest: string, name: string, force: boolean,
): number {
  if (refuseOccupied(dest, force)) return 1;
  mkdirSync(dest, { recursive: true });
  cpSync(templateDir(), dest, { recursive: true, force: true });
  substituteNames(dest, name);
  console.log(`✓ Initialized RIFT project test repository: ${dest}`);
  console.log(`  project name: ${name}`);
  console.log(`  next: rift validate ${target}`);
  return 0;
}

async function initUrlProject(
  target: string, dest: string, name: string, force: boolean,
  flags: Record<string, string>,
): Promise<number> {
  if (!flags.url) {
    console.error("✗ rift init: --url requires a value");
    return 1;
  }
  if (!flags.goal?.trim()) {
    console.error("✗ rift init: --url requires --goal \"<business goal>\"");
    return 1;
  }
  let appUrl: AppUrl;
  try {
    appUrl = parseAppUrl(flags.url);
  } catch (e) {
    console.error(`✗ rift init: ${(e as Error).message}`);
    return 1;
  }
  if (refuseOccupied(dest, force)) return 1;

  let answers: UrlInitAnswers;
  try {
    answers = await collectUrlInitAnswers(flags);
  } catch (e) {
    console.error(`✗ rift init: ${(e as Error).message}`);
    return 1;
  }

  mkdirSync(dest, { recursive: true });
  cpSync(webTemplateDir(), dest, { recursive: true, force: true });
  substituteNames(dest, name);
  writeUrlProject({
    dest, name, goal: flags.goal.trim(), appUrl, answers,
  });

  console.log(`✓ Initialized RIFT web project: ${dest}`);
  console.log(`  project name: ${name}`);
  console.log(`  url: ${appUrl.href}`);
  console.log(`  origin allowlist: ${appUrl.origin}`);
  console.log(`  goal: ${flags.goal.trim()}`);
  console.log("  writes: disabled");
  console.log("  cross-origin access: disabled");
  console.log(
    `  exploration: ${answers.confirmExploration
      ? "enabled after explicit confirmation (read-only)"
      : "disabled until the policy draft is confirmed"}`);
  console.log("  policy draft: domain/exploration-policy.md");
  printUrlInitNext(target, answers.confirmExploration);
  return 0;
}

export async function cmdInit(args: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(args, INIT_BOOLEAN_FLAGS);
    assertKnownFlags(parsed.flags);
  } catch (e) {
    console.error(`✗ rift init: ${(e as Error).message}`);
    return 1;
  }
  const { positional, flags } = parsed;
  if (positional.length > 1) {
    console.error("✗ rift init: unexpected extra arguments");
    return 1;
  }
  const target = positional[0];
  if (!target) { console.error("✗ rift init: missing <directory>"); return 1; }
  const name = flags.name?.trim()
    || resolve(target).split("/").filter(Boolean).pop()
    || "my-project";
  const force = flags.force === "true";
  const dest = resolve(target);

  if (flags.url !== undefined || flags.goal !== undefined) {
    if (flags.url === undefined) {
      console.error("✗ rift init: --goal requires --url <https-url>");
      return 1;
    }
    return initUrlProject(target, dest, name, force, flags);
  }

  const urlOnlyFlags = INIT_VALUE_FLAGS.filter((flag) =>
    flag !== "name" && flags[flag] !== undefined);
  if (urlOnlyFlags.length > 0 || flags["confirm-exploration"] === "true"
    || flags["non-interactive"] === "true") {
    console.error(
      "✗ rift init: --url is required with URL-init flags "
      + `(${urlOnlyFlags.map((flag) => `--${flag}`).join(", ") || "confirmation flags"})`);
    return 1;
  }
  return initDefaultProject(target, dest, name, force);
}
