/**
 * RFC-0002 Q1 / Step 3: first provider adapter behind the LlmProvider
 * contract. OpenAI-compatible HTTP chat completions with structured
 * output; explorer domain logic never depends on a concrete model SDK.
 * The BYOK key arrives only via secret reference resolution and is
 * never logged, traced, or included in errors.
 */
import { randomUUID } from "node:crypto";
import type {
  LlmProvider, ProviderErrorKind, ProviderRequest, ProviderResponse,
  ProviderRetryInfo, ProviderUsage,
} from "./index.js";
import { estimateInputTokens } from "./budget.js";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  /** Set when the onAttempt budget callback forbade further internal
   *  retries: the stop reason is budget exhaustion, not the raw
   *  provider failure, and callers must classify it as such. */
  readonly retryStopReason?: "budget_exhausted";
  /** Token usage when the provider reported it before failing, or a
   *  local input-token estimate (usage.estimated) when a failed
   *  response reported none. */
  readonly usage?: ProviderUsage;
  /** Empty content, malformed JSON, or truncated output. These
   *  failures may be retried once; they are never AUTH failures. */
  readonly contentFailure?: "empty" | "malformed" | "truncated"
    | "reasoning_truncated";
  /** HTTP 400/422 while a structured-output response_format was sent. */
  readonly capabilityRejected?: boolean;
  /** HTTP 400/422 after reasoning_effort was sent. */
  readonly reasoningEffortRejected?: boolean;
  /** Parsed HTTP Retry-After delay for a 429 response, in milliseconds. */
  readonly retryAfterMs?: number;
  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: {
      status?: number;
      usage?: ProviderUsage;
      retryStopReason?: "budget_exhausted";
      contentFailure?: "empty" | "malformed" | "truncated"
        | "reasoning_truncated";
      capabilityRejected?: boolean;
      reasoningEffortRejected?: boolean;
      retryAfterMs?: number;
    } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
    if (options.usage) this.usage = options.usage;
    if (options.retryStopReason) this.retryStopReason = options.retryStopReason;
    if (options.contentFailure) this.contentFailure = options.contentFailure;
    if (options.capabilityRejected) this.capabilityRejected = true;
    if (options.reasoningEffortRejected) this.reasoningEffortRejected = true;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
  get retryable(): boolean {
    return this.kind === "RATE_LIMIT" || this.kind === "TIMEOUT"
      || this.kind === "UNAVAILABLE";
  }
}

/** framework.ai config shape (project schema, Step 1). */
export interface FrameworkAiConfig {
  enabled?: boolean;
  provider?: string;
  model?: string;
  api_key_secret?: string;
  /** OpenAI-compatible endpoint; non-loopback must be HTTPS
   *  (validateProviderBaseUrl enforces at construction). */
  base_url?: string;
  /** Optional reasoning_effort for reasoning-capable models
   *  (low / medium / high). Overridden by
   *  RIFT_PROVIDER_REASONING_EFFORT when that env var is set. */
  reasoning_effort?: string;
}

export interface OpenAiCompatibleProviderOptions {
  model: string;
  /** Resolved BYOK key value. Callers resolve the secret reference;
   *  prefer createProviderFromConfig so plaintext stays out of config.
   *  Empty only when allowMissingApiKey is true (loopback Ollama). */
  apiKey?: string;
  /** Permit a missing API key for loopback Ollama endpoints. */
  allowMissingApiKey?: boolean;
  providerId?: string;
  /** OpenAI-compatible base URL; default https://api.openai.com/v1. */
  baseUrl?: string;
  /** Retries for retryable errors (rate limit / timeout / unavailable). */
  maxRetries?: number;
  /** Stable conversation id sent as x-opencode-session to OpenCode Go. */
  sessionId?: string;
  /** Identifying user agent for provider request routing. */
  userAgent?: string;
  /** Optional reasoning_effort sent on chat completions. */
  reasoningEffort?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Clock used to interpret Retry-After HTTP-dates. Defaults to Date.now. */
  now?: () => number;
  /** Environment used for RIFT_PROVIDER_* overrides. Defaults to process.env. */
  env?: Record<string, string | undefined>;
}

/** Default chat-completions timeout. Raised from 60s so reasoning
 *  models can finish a normal turn without a spurious TIMEOUT. */
export const DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS = 90_000;
/** Historical loop default still passed by exploration requests. The
 *  adapter remaps this value to DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS
 *  unless RIFT_PROVIDER_TIMEOUT_MS overrides it. */
export const LEGACY_PROVIDER_REQUEST_TIMEOUT_MS = 60_000;
export const MIN_PROVIDER_REQUEST_TIMEOUT_MS = 5_000;
export const MAX_PROVIDER_REQUEST_TIMEOUT_MS = 300_000;

type StructuredOutputMode = "json_schema" | "json_object" | "prompt";

const structuredOutputCompatibilityCache = new Map<string, StructuredOutputMode>();

function normalizeProviderCacheBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host.toLowerCase()}${path}`;
  } catch {
    return baseUrl.replace(/\/+$/, "");
  }
}

function structuredOutputCacheKey(baseUrl: string, model: string): string {
  return `${normalizeProviderCacheBaseUrl(baseUrl)}::${model.trim()}`;
}

/** Drop remembered json_schema / json_object downgrades. Tests call
 *  this so process-wide compatibility state cannot leak across cases. */
export function resetStructuredOutputCompatibilityCache(): void {
  structuredOutputCompatibilityCache.clear();
}

function readCachedStructuredOutputMode(
  baseUrl: string, model: string,
): StructuredOutputMode | undefined {
  return structuredOutputCompatibilityCache.get(
    structuredOutputCacheKey(baseUrl, model));
}

function writeCachedStructuredOutputMode(
  baseUrl: string, model: string, mode: StructuredOutputMode,
): void {
  structuredOutputCompatibilityCache.set(
    structuredOutputCacheKey(baseUrl, model), mode);
}

function readConfiguredProviderTimeoutMs(
  env: Record<string, string | undefined>,
): number | undefined {
  const raw = env.RIFT_PROVIDER_TIMEOUT_MS?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new ProviderError(
      "CONFIG",
      `RIFT_PROVIDER_TIMEOUT_MS must be an integer between `
      + `${MIN_PROVIDER_REQUEST_TIMEOUT_MS} and `
      + `${MAX_PROVIDER_REQUEST_TIMEOUT_MS} milliseconds`);
  }
  const parsed = Number(raw);
  if (parsed < MIN_PROVIDER_REQUEST_TIMEOUT_MS
    || parsed > MAX_PROVIDER_REQUEST_TIMEOUT_MS) {
    throw new ProviderError(
      "CONFIG",
      `RIFT_PROVIDER_TIMEOUT_MS must be an integer between `
      + `${MIN_PROVIDER_REQUEST_TIMEOUT_MS} and `
      + `${MAX_PROVIDER_REQUEST_TIMEOUT_MS} milliseconds`);
  }
  return parsed;
}

/** Resolve the per-request provider timeout.
 *  RIFT_PROVIDER_TIMEOUT_MS overrides the 90_000 ms default (and the
 *  historical 60_000 ms loop default). Explicit shorter request
 *  timeouts used by tests stay unchanged. */
export function resolveProviderRequestTimeoutMs(
  requestTimeoutMs: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const configured = readConfiguredProviderTimeoutMs(env);
  const usesDefault = requestTimeoutMs === LEGACY_PROVIDER_REQUEST_TIMEOUT_MS
    || requestTimeoutMs === DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS;
  if (configured !== undefined && usesDefault) return configured;
  if (requestTimeoutMs === LEGACY_PROVIDER_REQUEST_TIMEOUT_MS) {
    return DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS;
  }
  return requestTimeoutMs;
}

interface ChatCompletionBody {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
      reasoning_content?: unknown;
    };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string; code?: string };
}

function errorKindForStatus(status: number): ProviderErrorKind {
  if (status === 401 || status === 403) return "AUTH";
  if (status === 429) return "RATE_LIMIT";
  if (status === 408) return "TIMEOUT";
  if (status >= 500) return "UNAVAILABLE";
  return "INVALID_RESPONSE";
}

/** Parse Retry-After as delta-seconds or an HTTP-date. Invalid values
 *  are ignored so the default bounded schedule still applies. */
export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number,
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1_000;
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

const RATE_LIMIT_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000] as const;
const DEFAULT_RATE_LIMIT_RETRIES = 4;

function retryWaitMs(err: ProviderError, attempt: number): number {
  if (err.kind === "RATE_LIMIT") {
    if (err.retryAfterMs !== undefined) return err.retryAfterMs;
    return RATE_LIMIT_BACKOFF_MS[
      Math.min(attempt, RATE_LIMIT_BACKOFF_MS.length - 1)
    ] ?? 20_000;
  }
  return Math.min(2_000, 250 * 2 ** attempt);
}

function copyProviderError(
  err: ProviderError,
  extras: {
    usage?: ProviderUsage;
    retryStopReason?: "budget_exhausted";
  } = {},
): ProviderError {
  return new ProviderError(err.kind, err.message, {
    ...(err.status !== undefined ? { status: err.status } : {}),
    ...(extras.usage ?? err.usage ? { usage: extras.usage ?? err.usage } : {}),
    ...(extras.retryStopReason ?? err.retryStopReason
      ? { retryStopReason: extras.retryStopReason ?? err.retryStopReason }
      : {}),
    ...(err.contentFailure ? { contentFailure: err.contentFailure } : {}),
    ...(err.capabilityRejected ? { capabilityRejected: true } : {}),
    ...(err.reasoningEffortRejected ? { reasoningEffortRejected: true } : {}),
    ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
  });
}

/** Step 3 adapters that `rift configure` and exploration accept. */
export const SUPPORTED_AI_PROVIDERS = [
  "openai-compatible", "openai", "ollama",
] as const;
export type SupportedAiProvider = typeof SUPPORTED_AI_PROVIDERS[number];

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";

export function isSupportedAiProvider(provider: string): provider is SupportedAiProvider {
  return (SUPPORTED_AI_PROVIDERS as readonly string[]).includes(provider);
}

export function unsupportedProviderMessage(provider: string): string {
  return `UNSUPPORTED_PROVIDER: framework.ai.provider "${provider}" is not `
    + `supported (supported: ${SUPPORTED_AI_PROVIDERS.join(", ")})`;
}

/**
 * Strict loopback hostname check. Only exact `localhost`, `127.0.0.1`,
 * and `::1` match — never suffix tricks such as `127.0.0.1.evil.test`.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function isLoopbackHttpUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return (url.protocol === "http:" || url.protocol === "https:")
      && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

/** Keyless auth is allowed only for the ollama provider on loopback. */
export function allowsKeylessOllama(
  provider: string, baseUrl: string | undefined,
): boolean {
  if (provider !== "ollama") return false;
  const url = baseUrl && baseUrl.length > 0 ? baseUrl : DEFAULT_OLLAMA_BASE_URL;
  return isLoopbackHttpUrl(url);
}

/**
 * BYOK endpoint safety (PR #10): the API key must never travel over
 * plaintext HTTP to a non-loopback host. HTTPS anywhere; HTTP only
 * for explicitly recognized loopback (local model servers); every
 * other scheme is rejected at construction, before any request.
 */
export function validateProviderBaseUrl(baseUrl: string): string {
  let url: URL;
  try { url = new URL(baseUrl); } catch {
    throw new ProviderError("AUTH", `provider baseUrl is not a valid URL: ${baseUrl}`);
  }
  if (url.username || url.password) {
    throw new ProviderError(
      "AUTH", "provider baseUrl must not embed credentials");
  }
  if (url.protocol === "https:") return baseUrl.replace(/\/+$/, "");
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return baseUrl.replace(/\/+$/, "");
  }
  throw new ProviderError(
    "AUTH",
    `provider baseUrl ${url.origin} is not allowed: non-loopback `
    + "endpoints must use HTTPS (HTTP only for localhost/127.0.0.1/::1)");
}

/** Rough fallback when a compatible endpoint omits usage: accounting
 *  must never silently record zero for a call that consumed tokens. */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

const REASONING_RETRY_NUDGE =
  "Return ONLY the compact JSON object immediately without lengthy reasoning.";
const JSON_ONLY_RETRY_NUDGE =
  "Return ONLY one compact JSON object. Do not wrap it in markdown "
  + "code fences or extra prose.";

/** Default per-proposal output cap. Large enough for short reasoning
 *  plus the JSON object; retries must not double this into a 28k burn. */
export const DEFAULT_PROPOSAL_MAX_TOKENS = 8_192;

function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const whole = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (whole?.[1]) return whole[1].trim();
  const inner = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (inner?.[1]) return inner[1].trim();
  return trimmed;
}

function extractBalancedJsonObject(text: string): string | undefined {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/** Parse model content as JSON, stripping markdown fences or leading
 *  / trailing prose around a single balanced object when needed. */
export function parseStructuredProviderContent(content: string): unknown {
  const unfenced = stripMarkdownFences(content);
  try {
    return JSON.parse(unfenced) as unknown;
  } catch {
    const extracted = extractBalancedJsonObject(unfenced)
      ?? extractBalancedJsonObject(content);
    if (!extracted) throw new SyntaxError("provider content is not JSON");
    return JSON.parse(extracted) as unknown;
  }
}

function mentionsStructuredOutput(detail: string): boolean {
  return /response_format|json_schema|json_object/i.test(detail);
}

function looksLikeReasoningEffortRejection(detail: string): boolean {
  return /reasoning[_ ]?effort/i.test(detail)
    || /unknown (?:parameter|field|argument|name)/i.test(detail)
    || /unexpected (?:keyword|field|parameter|argument)/i.test(detail)
    || /extra fields not permitted/i.test(detail)
    || /unrecognized request argument/i.test(detail);
}

function readReasoningEffort(
  explicit: string | undefined,
  env: Record<string, string | undefined> | undefined,
): string | undefined {
  const fromEnv = env?.RIFT_PROVIDER_REASONING_EFFORT?.trim();
  if (fromEnv) return fromEnv;
  const fromExplicit = explicit?.trim();
  return fromExplicit && fromExplicit.length > 0 ? fromExplicit : undefined;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly providerId: string;
  readonly modelId: string;
  // ECMAScript private: never enumerable/serializable into logs or traces.
  readonly #apiKey: string;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly rateLimitMaxRetries: number;
  private readonly sessionId: string;
  private readonly userAgent: string;
  private readonly sendOpenCodeSession: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  // ECMAScript private: env may contain BYOK secret values and must
  // never serialize into logs, traces, or JSON.stringify(provider).
  readonly #env: Record<string, string | undefined>;
  /** Sticky structured-output mode. Starts at json_schema, or at a
   *  previously cached downgrade for this (baseUrl, model). Falls
   *  back at most once per capability rejection (PR 6). */
  private structuredOutputMode: StructuredOutputMode;
  private readonly configuredReasoningEffort?: string;
  /** Sticky: a provider rejected reasoning_effort, so later calls omit it. */
  private reasoningEffortRejected = false;
  /** Next completeOnce should send reasoning_effort=low after a
   *  reasoning-only length truncation. */
  private forceLowReasoningEffort = false;

  constructor(options: OpenAiCompatibleProviderOptions) {
    if (!options.model) throw new ProviderError("AUTH", "provider model is required");
    const apiKey = options.apiKey ?? "";
    if (!apiKey && options.allowMissingApiKey !== true) {
      throw new ProviderError(
        "AUTH", "provider API key is missing (resolve the BYOK secret reference first)");
    }
    this.providerId = options.providerId ?? "openai-compatible";
    this.modelId = options.model;
    this.#apiKey = apiKey;
    this.baseUrl = validateProviderBaseUrl(
      options.baseUrl ?? (this.providerId === "ollama"
        ? DEFAULT_OLLAMA_BASE_URL
        : "https://api.openai.com/v1"));
    if (!apiKey && !allowsKeylessOllama(this.providerId, this.baseUrl)) {
      throw new ProviderError(
        "CONFIG",
        "keyless authentication is allowed only for loopback Ollama "
        + "endpoints (http://127.0.0.1, http://localhost, or http://[::1]); "
        + "configure framework.ai.api_key_secret for every other provider");
    }
    this.sessionId = options.sessionId ?? `rift-explore-${randomUUID()}`;
    this.userAgent = options.userAgent ?? "rift-explorer/0.1.0";
    const host = new URL(this.baseUrl).hostname.toLowerCase();
    // OpenCode Go requires a stable x-opencode-session on text-model
    // requests (https://opencode.ai/docs/console/go/#where-can-i-use-it).
    this.sendOpenCodeSession = host === "opencode.ai"
      || host.endsWith(".opencode.ai");
    this.maxRetries = options.maxRetries ?? 2;
    // Explicit maxRetries still caps 429 retries so tests and callers
    // can disable or shorten them. The default 429 budget is longer.
    this.rateLimitMaxRetries = options.maxRetries ?? DEFAULT_RATE_LIMIT_RETRIES;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep
      ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.#env = options.env ?? process.env;
    this.structuredOutputMode = readCachedStructuredOutputMode(
      this.baseUrl, this.modelId) ?? "json_schema";
    this.configuredReasoningEffort = readReasoningEffort(
      options.reasoningEffort, this.#env);
  }

  /** Remove the BYOK key and credential-shaped text from remote
   *  error messages before they reach logs/traces (PR #10). */
  private scrub(text: string): string {
    const withoutKey = this.#apiKey
      ? text.replaceAll(this.#apiKey, "<redacted>")
      : text;
    return withoutKey
      .replace(/Bearer\s+\S+/gi, "Bearer <redacted>")
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, "<redacted>");
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    let current = request;
    let contentRetryUsed = false;
    let spentTokens = 0;
    const originalOnAttempt = request.onAttempt;
    const tracked: ProviderRequest = {
      ...request,
      onAttempt: (info) => {
        if (info.usage) {
          spentTokens += info.usage.inputTokens + info.usage.outputTokens;
        }
        return originalOnAttempt?.(info);
      },
    };
    current = tracked;

    for (;;) {
      try {
        const response = await this.completeWithTransportRetries(current);
        if (response.finishReason === "max_tokens") {
          if (!contentRetryUsed && this.canRetryContent(current, spentTokens)) {
            contentRetryUsed = true;
            current = this.withIncreasedMaxTokens(current, spentTokens);
            continue;
          }
          throw new ProviderError(
            "INVALID_RESPONSE",
            "provider output truncated (finish_reason=length)",
            { usage: response.usage, contentFailure: "truncated" },
          );
        }
        return response;
      } catch (e) {
        const err = e instanceof ProviderError
          ? e
          : new ProviderError(
            "UNAVAILABLE", `provider call failed: ${(e as Error).message}`);
        // Authentication failures are never retried and never trigger
        // structured-output fallback (PR 6).
        if (err.kind === "AUTH" || err.status === 401 || err.status === 403) {
          throw err;
        }
        if (err.retryStopReason === "budget_exhausted") throw err;
        if (err.reasoningEffortRejected && !this.reasoningEffortRejected) {
          this.reasoningEffortRejected = true;
          this.forceLowReasoningEffort = false;
          continue;
        }
        if (err.capabilityRejected && this.fallbackStructuredOutput()) {
          continue;
        }
        if (err.contentFailure && !contentRetryUsed
          && this.canRetryContent(current, spentTokens)) {
          contentRetryUsed = true;
          if (err.contentFailure === "reasoning_truncated") {
            // Do not double max_tokens: the first call already spent
            // the per-proposal cap on reasoning. Retry with a JSON
            // nudge and reasoning_effort=low so content can be emitted
            // inside the same well-sized cap.
            this.forceLowReasoningEffort = true;
            current = this.withUserNudge(
              current, REASONING_RETRY_NUDGE, spentTokens);
          } else if (err.contentFailure === "truncated") {
            current = this.withIncreasedMaxTokens(current, spentTokens);
          } else if (err.contentFailure === "malformed") {
            current = this.withUserNudge(
              current, JSON_ONLY_RETRY_NUDGE, spentTokens);
          }
          continue;
        }
        throw err;
      }
    }
  }

  private fallbackStructuredOutput(): boolean {
    if (this.structuredOutputMode === "json_schema") {
      this.structuredOutputMode = "json_object";
      writeCachedStructuredOutputMode(
        this.baseUrl, this.modelId, this.structuredOutputMode);
      return true;
    }
    if (this.structuredOutputMode === "json_object") {
      this.structuredOutputMode = "prompt";
      writeCachedStructuredOutputMode(
        this.baseUrl, this.modelId, this.structuredOutputMode);
      return true;
    }
    return false;
  }

  private canRetryContent(
    request: ProviderRequest, spentTokens: number,
  ): boolean {
    if (request.remainingTokens === undefined) return true;
    const remaining = Math.max(0, request.remainingTokens - spentTokens);
    const estimatedInput = estimateInputTokens(request.system, request.messages);
    return remaining > estimatedInput;
  }

  private withIncreasedMaxTokens(
    request: ProviderRequest, spentTokens: number,
  ): ProviderRequest {
    const estimatedInput = estimateInputTokens(request.system, request.messages);
    const remaining = request.remainingTokens === undefined
      ? undefined
      : Math.max(0, request.remainingTokens - spentTokens);
    const cap = remaining === undefined
      ? request.maxTokens * 2
      : Math.max(0, remaining - estimatedInput);
    const increased = Math.max(request.maxTokens + 1, request.maxTokens * 2);
    const maxTokens = cap > 0
      ? Math.min(increased, cap)
      : request.maxTokens;
    return {
      ...request,
      maxTokens: Math.max(1, maxTokens),
      ...(remaining !== undefined ? { remainingTokens: remaining } : {}),
    };
  }

  private withUserNudge(
    request: ProviderRequest, nudge: string, spentTokens: number,
  ): ProviderRequest {
    const remaining = request.remainingTokens === undefined
      ? undefined
      : Math.max(0, request.remainingTokens - spentTokens);
    return {
      ...request,
      messages: [...request.messages, { role: "user", content: nudge }],
      ...(remaining !== undefined ? { remainingTokens: remaining } : {}),
    };
  }

  private reasoningEffortForRequest(): string | undefined {
    if (this.reasoningEffortRejected) return undefined;
    if (this.forceLowReasoningEffort) return "low";
    return this.configuredReasoningEffort;
  }

  private async completeWithTransportRetries(
    request: ProviderRequest,
  ): Promise<ProviderResponse> {
    let lastError: ProviderError | undefined;
    let remainingWallClockMs = request.remainingWallClockMs;
    const maxAttempts = Math.max(this.maxRetries, this.rateLimitMaxRetries) + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const response = await this.completeOnce(request);
        request.onAttempt?.({
          attempt: attempt + 1, failed: false, usage: response.usage,
        });
        return response;
      } catch (e) {
        const raw = e instanceof ProviderError
          ? e
          : new ProviderError("UNAVAILABLE", `provider call failed: ${(e as Error).message}`);
        // Unified failure accounting (PR #10): EVERY failed attempt
        // without usage — HTTP error, timeout/abort, network failure —
        // charges the conservative local input estimate, flagged
        // estimated. The request may have reached the provider, so
        // its cost is never assumed zero; otherwise transport
        // failures would bypass the token budget through retries.
        // Errors already carrying usage (provider-reported, or an
        // estimate attached by completeOnce) are never re-estimated
        // or double-counted. Output tokens are never invented.
        const err = raw.usage ? raw : copyProviderError(raw, {
          usage: {
            inputTokens: estimateInputTokens(request.system, request.messages),
            outputTokens: 0,
            estimated: true,
          },
        });
        lastError = err;
        const mayRetry = request.onAttempt?.({
          attempt: attempt + 1, failed: true,
          ...(err.usage ? { usage: err.usage } : {}),
        });
        // Budget callback is authoritative: an attempt that exhausts
        // the budget forbids further internal retries, however
        // retryable the error (PR #10 final review). The thrown error
        // carries the stop reason explicitly so the loop classifies
        // budget exhaustion instead of a generic provider failure;
        // usage was already reported via onAttempt exactly once.
        if (mayRetry === false) {
          throw copyProviderError(err, { retryStopReason: "budget_exhausted" });
        }
        // AUTH is never retryable. Content and capability failures
        // are handled by the outer complete() loop, not here.
        if (err.kind === "AUTH" || err.status === 401 || err.status === 403) {
          throw err;
        }
        const retryLimit = err.kind === "RATE_LIMIT"
          ? this.rateLimitMaxRetries
          : this.maxRetries;
        if (!err.retryable || attempt === retryLimit) throw err;
        const waitMs = retryWaitMs(err, attempt);
        // Never sleep past the remaining wall-clock budget. Stop
        // retrying cleanly instead of overrunning the exploration.
        if (remainingWallClockMs !== undefined && waitMs > remainingWallClockMs) {
          throw err;
        }
        const retryInfo: ProviderRetryInfo = {
          attempt: attempt + 1,
          ...(err.status !== undefined ? { status: err.status } : {}),
          code: err.kind,
          waitMs,
        };
        request.onRetry?.(retryInfo);
        await this.sleep(waitMs);
        if (remainingWallClockMs !== undefined) {
          remainingWallClockMs = Math.max(0, remainingWallClockMs - waitMs);
          if (remainingWallClockMs <= 0) throw err;
        }
      }
    }
    throw lastError ?? new ProviderError("UNAVAILABLE", "provider call failed");
  }

  private responseFormat(
    request: ProviderRequest,
  ): Record<string, unknown> | undefined {
    if (!request.responseSchema) return undefined;
    if (this.structuredOutputMode === "json_schema") {
      return {
        type: "json_schema",
        json_schema: {
          name: "rift_explore_response",
          strict: true,
          schema: request.responseSchema,
        },
      };
    }
    if (this.structuredOutputMode === "json_object") {
      return { type: "json_object" };
    }
    return undefined;
  }

  private isAbortError(error: unknown): boolean {
    return (error as Error | undefined)?.name === "AbortError";
  }

  private async completeOnce(request: ProviderRequest): Promise<ProviderResponse> {
    const controller = new AbortController();
    const timeoutMs = resolveProviderRequestTimeoutMs(
      request.timeoutMs, this.#env);
    // Keep the timeout active through response body read (PR 6).
    // Clearing it before response.text() would let a stalled body
    // hang past timeoutMs.
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        const format = this.responseFormat(request);
        const reasoningEffort = this.reasoningEffortForRequest();
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            ...(this.#apiKey ? { authorization: `Bearer ${this.#apiKey}` } : {}),
            "user-agent": this.userAgent,
            ...(this.sendOpenCodeSession
              ? { "x-opencode-session": this.sessionId } : {}),
          },
          body: JSON.stringify({
            model: this.modelId,
            // OpenAI-compatible chat completions use max_tokens as the
            // per-call output cap (including reasoning tokens on
            // providers that count them against this field).
            max_tokens: request.maxTokens,
            messages: [
              { role: "system", content: request.system },
              ...request.messages,
            ],
            ...(format ? { response_format: format } : {}),
            ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          }),
        });
      } catch (e) {
        if (this.isAbortError(e)) {
          throw new ProviderError(
            "TIMEOUT", `provider timed out after ${timeoutMs}ms`);
        }
        throw new ProviderError(
          "UNAVAILABLE",
          `provider endpoint unreachable: ${this.scrub((e as Error).message)}`);
      }

      let text: string;
      try {
        text = await response.text();
      } catch (e) {
        if (this.isAbortError(e) || controller.signal.aborted) {
          throw new ProviderError(
            "TIMEOUT", `provider timed out after ${timeoutMs}ms`);
        }
        throw new ProviderError(
          "UNAVAILABLE",
          `provider response body could not be read: ${this.scrub((e as Error).message)}`);
      }

      let body: ChatCompletionBody | undefined;
      try { body = JSON.parse(text) as ChatCompletionBody; } catch { body = undefined; }
      if (!response.ok) {
        const kind = errorKindForStatus(response.status);
        // Never echo the request or key; remote error text is scrubbed
        // of credential-shaped content and truncated (PR #10).
        const detail = this.scrub(
          body?.error?.message?.slice(0, 200) ?? `HTTP ${response.status}`);
        // A failed response without usage must not record zero tokens:
        // the request still consumed input, and zero would let failed
        // retries bypass the token budget (PR #10). Fall back to the
        // conservative local input estimate, flagged estimated (budget
        // accounting only, never billing data); output is not invented.
        // A response WITH usage is recorded as reported, never also
        // estimated (no double counting).
        const usage: ProviderUsage = body?.usage
          ? {
              inputTokens: body.usage.prompt_tokens ?? 0,
              outputTokens: body.usage.completion_tokens ?? 0,
            }
          : {
              inputTokens: estimateInputTokens(
                request.system, request.messages),
              outputTokens: 0,
              estimated: true,
            };
        const sentReasoningEffort = this.reasoningEffortForRequest();
        const reasoningEffortRejected = Boolean(sentReasoningEffort)
          && (response.status === 400 || response.status === 422)
          && kind !== "AUTH"
          && !mentionsStructuredOutput(detail)
          && (looksLikeReasoningEffortRejection(detail)
            || !request.responseSchema
            || this.structuredOutputMode === "prompt");
        const capabilityRejected = (response.status === 400 || response.status === 422)
          && Boolean(request.responseSchema)
          && this.structuredOutputMode !== "prompt"
          && kind !== "AUTH"
          && !reasoningEffortRejected;
        const retryAfterMs = response.status === 429
          ? parseRetryAfterMs(response.headers.get("retry-after"), this.now())
          : undefined;
        throw new ProviderError(kind, `provider error (${kind}): ${detail}`,
          {
            status: response.status,
            usage,
            ...(capabilityRejected ? { capabilityRejected: true } : {}),
            ...(reasoningEffortRejected
              ? { reasoningEffortRejected: true } : {}),
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          });
      }
      const choice = body?.choices?.[0];
      // Never parse reasoning_content as an action proposal. Only
      // message.content is eligible structured output (PR 6).
      const content = choice?.message?.content;
      const truncated = choice?.finish_reason === "length";
      if (!body || typeof content !== "string" || content.length === 0) {
        // Preserve provider-reported usage and reason metadata even when
        // the model returned only reasoning/truncated output (finish=length):
        // failures must not under-count tokens or hide why content is absent.
        const usage: ProviderUsage | undefined = body?.usage
          ? {
              inputTokens: body.usage.prompt_tokens ?? 0,
              outputTokens: body.usage.completion_tokens ?? 0,
            }
          : undefined;
        const detail: string[] = [];
        if (choice?.finish_reason) detail.push(`finish_reason=${choice.finish_reason}`);
        const reasoning = choice?.message?.reasoning_content;
        const reasoningOnly = typeof reasoning === "string" && reasoning.length > 0;
        if (reasoningOnly) {
          detail.push("reasoning_content only, no final content");
        }
        throw new ProviderError(
          "INVALID_RESPONSE",
          `provider response has no message content`
          + (detail.length > 0 ? ` (${detail.join("; ")})` : ""),
          {
            ...(usage ? { usage } : {}),
            contentFailure: truncated && reasoningOnly
              ? "reasoning_truncated"
              : truncated ? "truncated" : "empty",
          },
        );
      }
      const usage = {
        inputTokens: body.usage?.prompt_tokens
          ?? estimateTokens(request.system
            + request.messages.map((m) => m.content).join("")),
        outputTokens: body.usage?.completion_tokens ?? estimateTokens(content),
      };
      let structured: unknown;
      let parsedContent = content;
      if (request.responseSchema) {
        try {
          structured = parseStructuredProviderContent(content);
          if (typeof structured === "object" && structured !== null) {
            parsedContent = JSON.stringify(structured);
          }
        } catch {
          throw new ProviderError(
            "INVALID_RESPONSE",
            truncated
              ? "provider structured output is truncated JSON"
              : "provider structured output is not valid JSON",
            { usage, contentFailure: truncated ? "truncated" : "malformed" });
        }
        if (structured === null || typeof structured !== "object") {
          throw new ProviderError(
            "INVALID_RESPONSE",
            "provider structured output is not a JSON object",
            { usage, contentFailure: truncated ? "truncated" : "malformed" });
        }
      }
      return {
        content: parsedContent,
        ...(structured !== undefined ? { structured } : {}),
        usage,
        provider: this.providerId,
        model: body.model ?? this.modelId,
        finishReason: truncated ? "max_tokens" : "stop",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Build the Step 3 provider from framework.ai config. The BYOK secret
 * reference resolves through the same convention as the rest of RIFT:
 * secretRefs[ref] names the environment variable, defaulting to
 * RIFT_SECRET_<REF>. Only the reference name appears in errors.
 */
export function createProviderFromConfig(
  config: FrameworkAiConfig | undefined,
  options: {
    secretRefs?: Record<string, string>;
    env?: Record<string, string | undefined>;
    baseUrl?: string;
    maxRetries?: number;
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): LlmProvider {
  if (!config?.enabled) {
    throw new ProviderError(
      "AUTH", "framework.ai.enabled is not true; exploration provider is disabled");
  }
  if (!config.model) {
    throw new ProviderError("AUTH", "framework.ai.model is not configured");
  }
  const providerId = config.provider ?? "openai-compatible";
  if (!isSupportedAiProvider(providerId)) {
    throw new ProviderError("CONFIG", unsupportedProviderMessage(providerId));
  }
  const resolvedBaseUrl = options.baseUrl ?? config.base_url
    ?? (providerId === "ollama" ? DEFAULT_OLLAMA_BASE_URL : undefined);
  const ref = config.api_key_secret;
  const env = options.env ?? process.env;
  let apiKey = "";
  if (!ref) {
    if (!allowsKeylessOllama(providerId, resolvedBaseUrl)) {
      throw new ProviderError(
        "CONFIG",
        "framework.ai.api_key_secret is required unless provider is ollama "
        + "on a loopback endpoint (http://127.0.0.1, http://localhost, or http://[::1])");
    }
  } else {
    const envName = options.secretRefs?.[ref]
      ?? `RIFT_SECRET_${ref.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    const resolved = env[envName];
    if (!resolved) {
      throw new ProviderError(
        "AUTH",
        `BYOK secret reference "${ref}" is not set in the environment (${envName})`);
    }
    apiKey = resolved;
  }
  const reasoningEffort = readReasoningEffort(
    config.reasoning_effort, env);
  return new OpenAiCompatibleProvider({
    model: config.model,
    apiKey,
    allowMissingApiKey: !ref,
    providerId,
    ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    env,
  });
}
