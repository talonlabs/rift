/**
 * URL secret redaction (PR #10 final review): internal policy and
 * allowlist decisions always use the real URL, but Observation,
 * Trace, prompts, and sanitized action records must never expose URL
 * credentials — userinfo or sensitive query/fragment parameters.
 * Redaction is display-only and never feeds back into authorization.
 */

const SENSITIVE_PARAMS = new Set([
  "access_token", "refresh_token", "id_token", "token", "auth_token",
  "code", "secret", "client_secret", "session", "session_id",
  "sessionid", "api_key", "apikey", "password", "passwd", "auth",
  "authorization", "signature", "sig", "key", "credential",
  "credentials", "otp", "verification_code",
]);

function isSensitiveParam(name: string): boolean {
  const lower = name.toLowerCase();
  return SENSITIVE_PARAMS.has(lower)
    || lower.endsWith("_token") || lower.endsWith("_secret")
    || lower.includes("password");
}

function redactParams(params: URLSearchParams): void {
  for (const name of [...params.keys()]) {
    if (isSensitiveParam(name)) params.set(name, "REDACTED");
  }
}

/** Redact credentials from an absolute URL or a relative path. */
export function redactUrl(value: string): string {
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)
    || value.startsWith("//");
  let url: URL;
  try {
    url = new URL(value, "http://rift.invalid");
  } catch {
    // Unparseable: strip anything credential-shaped defensively.
    return value.replace(
      /([?&](?:access_token|token|code|secret|session|api_key|password)=)[^&#]*/gi,
      "$1REDACTED");
  }
  if (url.username || url.password) {
    url.username = "";
    url.password = "";
  }
  redactParams(url.searchParams);
  if (url.hash.length > 1) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    if ([...fragment.keys()].some(isSensitiveParam)) {
      redactParams(fragment);
      url.hash = fragment.toString();
    }
  }
  if (isAbsolute) return url.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Redact URLs embedded in free text (e.g. result reasons). */
export function redactUrlsInText(text: string): string {
  return text.replace(
    /https?:\/\/[^\s"'<>]+/g, (match) => redactUrl(match));
}

const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{8,}/g, "<redacted>"],
  [/gh[pousr]_[A-Za-z0-9]{16,}/g, "<redacted>"],
  [/github_pat_[A-Za-z0-9_]{16,}/g, "<redacted>"],
  [/AKIA[0-9A-Z]{16}/g, "<redacted>"],
  [/Bearer\s+[A-Za-z0-9._\-+=/]+/gi, "Bearer <redacted>"],
  [
    /\b(password|passwd|pwd|secret|token|api[_-]?key)\b(\s*[:=]\s*|\s+)\S+/gi,
    "$1=<redacted>",
  ],
];

/** Redact credential-shaped values from exploration labels, reasons,
 *  and prior negative-knowledge text before persistence or prompting. */
export function redactExplorationSecrets(text: string): string {
  let out = redactUrlsInText(String(text));
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export const MAX_NEGATIVE_KNOWLEDGE_TRIED = 32;
export const MAX_NEGATIVE_KNOWLEDGE_TRIED_LENGTH = 240;

export interface PriorNegativeKnowledgeRecord {
  gap: string;
  reason: string;
  tried?: string[];
}

function asNonEmptyString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // Redact before truncation so a secret straddling the cap cannot leak
  // a prefix of a URL userinfo value or token.
  return redactExplorationSecrets(trimmed).slice(0, maxLength);
}

/** Normalize untrusted prior negative-knowledge records. Malformed
 *  `tried` values are dropped; secrets in remaining text are redacted. */
export function normalizePriorNegativeKnowledge(
  records: unknown,
): PriorNegativeKnowledgeRecord[] {
  if (!Array.isArray(records)) return [];
  const out: PriorNegativeKnowledgeRecord[] = [];
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const raw = record as Record<string, unknown>;
    const gap = asNonEmptyString(raw.gap, 120);
    const reason = asNonEmptyString(raw.reason, 240);
    if (!gap || !reason) continue;
    const tried = Array.isArray(raw.tried)
      ? raw.tried
        .map((entry) => asNonEmptyString(entry, MAX_NEGATIVE_KNOWLEDGE_TRIED_LENGTH))
        .filter((entry): entry is string => Boolean(entry))
        .slice(0, MAX_NEGATIVE_KNOWLEDGE_TRIED)
      : [];
    out.push({
      gap,
      reason,
      ...(tried.length > 0 ? { tried } : {}),
    });
  }
  return out;
}
