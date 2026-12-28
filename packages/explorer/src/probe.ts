/**
 * Opt-in live configuration probe for `rift configure --check --live`.
 * Sends one minimal structured chat-completions request to the
 * configured endpoint. Never includes page content, project files, or
 * secret values in the result.
 */
import {
  DEFAULT_OLLAMA_BASE_URL,
  validateProviderBaseUrl,
} from "./provider.js";

export type ProviderProbeCode =
  | "OK"
  | "BAD_CREDENTIALS"
  | "UNKNOWN_MODEL"
  | "UNSUPPORTED_STRUCTURED_OUTPUT"
  | "UNREACHABLE";

export interface ProviderProbeUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderProbeResult {
  ok: boolean;
  code: ProviderProbeCode;
  message: string;
  latencyMs: number;
  usage?: ProviderProbeUsage;
}

export interface ProviderProbeOptions {
  provider: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const PROBE_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
} as const;

function scrub(text: string, apiKey: string | undefined): string {
  let out = text;
  if (apiKey) out = out.replaceAll(apiKey, "<redacted>");
  return out
    .replace(/Bearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "<redacted>");
}

function classifyHttpFailure(
  status: number, bodyText: string,
): { code: ProviderProbeCode; message: string } {
  const lower = bodyText.toLowerCase();
  if (status === 401 || status === 403) {
    return {
      code: "BAD_CREDENTIALS",
      message: `bad credentials (HTTP ${status}): the provider rejected the API key`,
    };
  }
  if (status === 404 || /model[_ -]?not[_ -]?found|unknown model|does not exist/.test(lower)) {
    return {
      code: "UNKNOWN_MODEL",
      message: `unknown model (HTTP ${status}): the configured model was not found`,
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: "UNSUPPORTED_STRUCTURED_OUTPUT",
      message: `unsupported structured output (HTTP ${status}): `
        + "the provider rejected the JSON schema probe",
    };
  }
  return {
    code: "UNREACHABLE",
    message: `provider endpoint returned HTTP ${status}`,
  };
}

export async function probeProviderConfiguration(
  options: ProviderProbeOptions,
): Promise<ProviderProbeResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const apiKey = options.apiKey ?? "";
  const started = Date.now();
  let baseUrl: string;
  try {
    baseUrl = validateProviderBaseUrl(
      options.baseUrl
        ?? (options.provider === "ollama"
          ? DEFAULT_OLLAMA_BASE_URL
          : "https://api.openai.com/v1"));
  } catch (e) {
    return {
      ok: false,
      code: "UNREACHABLE",
      message: scrub((e as Error).message, apiKey),
      latencyMs: Date.now() - started,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        "user-agent": "rift-configure-probe/0.2.0",
      },
      body: JSON.stringify({
        model: options.model,
        max_tokens: 16,
        messages: [
          {
            role: "system",
            content: "Return a JSON object and nothing else. Do not include extra text.",
          },
          { role: "user", content: "Reply with {\"ok\":true}." },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "rift_configure_probe",
            strict: true,
            schema: PROBE_SCHEMA,
          },
        },
      }),
    });
  } catch (e) {
    const latencyMs = Date.now() - started;
    const aborted = (e as Error).name === "AbortError";
    const detail = aborted
      ? `provider timeout: timed out after ${timeoutMs}ms`
      : `provider endpoint unreachable: ${scrub((e as Error).message, apiKey)}`;
    return {
      ok: false,
      code: "UNREACHABLE",
      message: detail,
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Date.now() - started;
  const text = await response.text();
  let body: {
    choices?: Array<{ message?: { content?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { message?: string; code?: string };
  } | undefined;
  try { body = JSON.parse(text) as typeof body; } catch { body = undefined; }

  if (!response.ok) {
    const classified = classifyHttpFailure(
      response.status,
      `${body?.error?.code ?? ""} ${body?.error?.message ?? text}`,
    );
    return {
      ok: false,
      code: classified.code,
      message: scrub(classified.message, apiKey),
      latencyMs,
    };
  }

  if (!body) {
    return {
      ok: false,
      code: "UNSUPPORTED_STRUCTURED_OUTPUT",
      message: "unsupported structured output: provider response was not JSON",
      latencyMs,
    };
  }

  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    return {
      ok: false,
      code: "UNSUPPORTED_STRUCTURED_OUTPUT",
      message: "unsupported structured output: provider response had no JSON message content",
      latencyMs,
    };
  }
  let structured: unknown;
  try { structured = JSON.parse(content) as unknown; } catch {
    return {
      ok: false,
      code: "UNSUPPORTED_STRUCTURED_OUTPUT",
      message: "unsupported structured output: provider message content was not JSON",
      latencyMs,
    };
  }
  if (structured === null || typeof structured !== "object") {
    return {
      ok: false,
      code: "UNSUPPORTED_STRUCTURED_OUTPUT",
      message: "unsupported structured output: provider JSON content was not an object",
      latencyMs,
    };
  }

  const usage = body.usage
    ? {
        inputTokens: body.usage.prompt_tokens ?? 0,
        outputTokens: body.usage.completion_tokens ?? 0,
      }
    : undefined;
  const usageText = usage
    ? `usage ${usage.inputTokens} in / ${usage.outputTokens} out`
    : "usage not reported";
  return {
    ok: true,
    code: "OK",
    message: `live probe succeeded: latency ${latencyMs} ms, ${usageText}`,
    latencyMs,
    ...(usage ? { usage } : {}),
  };
}
