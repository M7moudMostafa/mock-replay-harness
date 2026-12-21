import { normalizeSanitizationConfig } from "./config.js";
import {
  cloneDeep,
  compileRegexPatterns,
  isPlainObject,
  normalizeHeaders,
  parseJsonPath
} from "./shared.js";
import type {
  FixtureEntry,
  HeadersInput,
  JsonPathToken,
  MockReplayEngineOptions,
  NormalizedSanitizationConfig,
  RealtimeSessionRecord,
  SanitizationOptions,
  Sanitizer
} from "./types.js";

export { normalizeHeaders };

export const REDACTED_PLACEHOLDER = "[REDACTED]";

export const DEFAULT_SENSITIVE_HEADERS: readonly string[] = Object.freeze([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "apikey",
  "x-auth-token",
  "x-access-token",
  "x-refresh-token",
  "x-session-id",
  "x-session-token",
  "x-csrf-token",
  "x-xsrf-token"
]);

export const DEFAULT_SENSITIVE_FIELDS: readonly string[] = Object.freeze([
  "authorization",
  "proxy-authorization",
  "cookie",
  "cookies",
  "set-cookie",
  "token",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "id_token",
  "idtoken",
  "auth_token",
  "authtoken",
  "password",
  "passwd",
  "pwd",
  "current_password",
  "currentpassword",
  "new_password",
  "newpassword",
  "confirm_password",
  "confirmpassword",
  "old_password",
  "oldpassword",
  "secret",
  "client_secret",
  "clientsecret",
  "private_key",
  "privatekey",
  "apikey",
  "api_key",
  "x-api-key",
  "api-key",
  "session_id",
  "sessionid",
  "session_token",
  "sessiontoken",
  "x-session-id",
  "x-session-token",
  "sid",
  "jsessionid",
  "phpsessid",
  "connect.sid",
  "bearer",
  "credential",
  "credentials"
]);

export const DEFAULT_REDACT_KEYS: readonly string[] = Object.freeze([
  ...new Set([...DEFAULT_SENSITIVE_HEADERS, ...DEFAULT_SENSITIVE_FIELDS])
]);

interface BuiltInPatternRule {
  regex: RegExp;
  format: (replacement: string) => string;
}

const BUILT_IN_VALUE_PATTERNS: readonly BuiltInPatternRule[] = [
  {
    regex: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    format: (replacement) => `Bearer ${replacement}`
  },
  {
    regex: /\bBasic\s+[A-Za-z0-9+/]{8,}={0,2}\b/gi,
    format: (replacement) => `Basic ${replacement}`
  },
  {
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    format: (replacement) => replacement
  }
];

function redactPathTokens(
  value: unknown,
  tokens: readonly JsonPathToken[],
  tokenIndex: number,
  replacement: string
): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }

  const token = tokens[tokenIndex];
  const isLast = tokenIndex === tokens.length - 1;

  if (token.type === "descend") {
    if (tokenIndex + 1 >= tokens.length) return value;

    const afterHere = redactPathTokens(value, tokens, tokenIndex + 1, replacement);
    if (Array.isArray(afterHere)) {
      return afterHere.map((item) => redactPathTokens(item, tokens, tokenIndex, replacement));
    }
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(afterHere as Record<string, unknown>)) {
      cloned[k] = redactPathTokens(v, tokens, tokenIndex, replacement);
    }
    return cloned;
  }

  if (Array.isArray(value)) {
    if (token.type === "wildcard") {
      if (isLast) return value.map(() => replacement);
      return value.map((item) => redactPathTokens(item, tokens, tokenIndex + 1, replacement));
    }
    if (token.type === "index") {
      if (token.value < 0 || token.value >= value.length) return value;
      return value.map((item, idx) =>
        idx === token.value
          ? isLast
            ? replacement
            : redactPathTokens(item, tokens, tokenIndex + 1, replacement)
          : item
      );
    }
    return value;
  }

  const record = value as Record<string, unknown>;
  if (token.type === "wildcard") {
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      cloned[k] = isLast ? replacement : redactPathTokens(v, tokens, tokenIndex + 1, replacement);
    }
    return cloned;
  }

  if (token.type === "key") {
    if (!(token.value in record)) {
      return value;
    }
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (k === token.value) {
        cloned[k] = isLast ? replacement : redactPathTokens(v, tokens, tokenIndex + 1, replacement);
      } else {
        cloned[k] = v;
      }
    }
    return cloned;
  }

  return value;
}

export type CreateSanitizerOptions =
  | SanitizationOptions
  | { sanitization: SanitizationOptions }
  | (NormalizedSanitizationConfig & { __normalizedSanitization?: true });

/**
 * Creates a configurable, non-mutating secret sanitizer for HTTP requests,
 * responses, headers, bodies, URLs, and real-time sessions.
 */
export function createSanitizer(options: CreateSanitizerOptions = {}): Sanitizer {
  const normalizedOpts = options as NormalizedSanitizationConfig & {
    __normalizedSanitization?: true;
    sanitization?: SanitizationOptions;
  };
  const cfg: NormalizedSanitizationConfig = normalizedOpts.__normalizedSanitization
    ? normalizedOpts
    : normalizeSanitizationConfig(
        isPlainObject(normalizedOpts.sanitization)
          ? (normalizedOpts as MockReplayEngineOptions)
          : { sanitization: options as SanitizationOptions }
      );

  const fieldSet = new Set(
    (cfg.replaceDefaults ? cfg.fields : [...DEFAULT_SENSITIVE_FIELDS, ...cfg.fields]).map((k) =>
      k.toLowerCase()
    )
  );

  const headerSet = new Set(
    (cfg.replaceDefaults ? cfg.headers : [...DEFAULT_SENSITIVE_HEADERS, ...cfg.headers]).map((k) =>
      k.toLowerCase()
    )
  );

  const customPatterns = compileRegexPatterns(cfg.patterns, cfg.replacement, "replacement");
  const compiledPaths = cfg.paths.map(parseJsonPath).filter((t) => t.length > 0);

  function sanitizeString(str: string): string {
    if (!cfg.enabled || typeof str !== "string") {
      return str;
    }

    let output = str;

    if (cfg.detectBuiltInPatterns) {
      for (const rule of BUILT_IN_VALUE_PATTERNS) {
        output = output.replace(rule.regex, rule.format(cfg.replacement));
      }
    }

    for (const rule of customPatterns) {
      output = output.replace(rule.regex, rule.value);
    }

    return output;
  }

  function sanitizeValueInternal(input: unknown, seen: WeakSet<object>): unknown {
    if (input === null || input === undefined) {
      return input;
    }

    if (typeof input === "string") {
      if (cfg.sanitizeJsonStrings) {
        const trimmed = input.trim();
        if (
          (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
          (trimmed.startsWith("[") && trimmed.endsWith("]"))
        ) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            const sanitizedParsed = sanitizeBody(parsed);
            return JSON.stringify(sanitizedParsed);
          } catch {
            // Fall through to plain string pattern redaction
          }
        }
      }
      return sanitizeString(input);
    }

    if (typeof input !== "object") {
      return input;
    }

    if (seen.has(input)) {
      return "[Circular]";
    }
    seen.add(input);

    if (Array.isArray(input)) {
      return input.map((item) => sanitizeValueInternal(item, seen));
    }

    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (fieldSet.has(key.toLowerCase())) {
        output[key] = cfg.replacement;
      } else {
        output[key] = sanitizeValueInternal(value, seen);
      }
    }
    return output;
  }

  function sanitizeHeaders(headers?: HeadersInput): Record<string, string> {
    const normalized = normalizeHeaders(headers);
    if (!cfg.enabled || !cfg.sanitizeHeaders) {
      return normalized;
    }

    const sanitized: Record<string, string> = {};
    for (const [key, value] of Object.entries(normalized)) {
      if (headerSet.has(key) || fieldSet.has(key)) {
        sanitized[key] = cfg.replacement;
      } else {
        sanitized[key] = sanitizeString(value);
      }
    }
    return sanitized;
  }

  function sanitizeBody<T = unknown>(body: T): T {
    if (!cfg.enabled || !cfg.sanitizeBodies) {
      return cloneDeep(body);
    }

    let result = sanitizeValueInternal(body, new WeakSet());

    if (result !== null && typeof result === "object" && compiledPaths.length > 0) {
      for (const tokens of compiledPaths) {
        result = redactPathTokens(result, tokens, 0, cfg.replacement);
      }
    }

    return result as T;
  }

  function sanitizeUrl(url: string): string {
    if (!cfg.enabled || !cfg.sanitizeUrlQueryParams || typeof url !== "string") {
      return url;
    }

    const isAbsolute = /^(https?|wss?):\/\//i.test(url);
    let parsed: URL;
    try {
      parsed = new URL(url, "http://localhost");
    } catch {
      return sanitizeString(url);
    }

    let modified = false;
    const sanitizedEntries: Array<[string, string]> = [];

    parsed.searchParams.forEach((value, key) => {
      if (fieldSet.has(key.toLowerCase()) || headerSet.has(key.toLowerCase())) {
        sanitizedEntries.push([key, cfg.replacement]);
        modified = true;
      } else {
        const cleanVal = sanitizeString(value);
        if (cleanVal !== value) {
          modified = true;
        }
        sanitizedEntries.push([key, cleanVal]);
      }
    });

    if (!modified) {
      return url;
    }

    const params = new URLSearchParams();
    for (const [k, v] of sanitizedEntries) {
      params.append(k, v);
    }

    const query = params.toString();
    const pathAndQuery = `${parsed.pathname}?${query}`;
    return isAbsolute
      ? `${parsed.origin}${pathAndQuery}${parsed.hash}`
      : `${pathAndQuery}${parsed.hash}`;
  }

  function sanitizeFixture<TReq = unknown, TRes = unknown>(
    entry: FixtureEntry<TReq, TRes>
  ): FixtureEntry<TReq, TRes> {
    if (!isPlainObject(entry)) {
      return entry;
    }

    const sanitizedRequest = entry.request
      ? {
          ...entry.request,
          url: sanitizeUrl(entry.request.url),
          headers: sanitizeHeaders(entry.request.headers),
          body: sanitizeBody(entry.request.body ?? (null as TReq))
        }
      : entry.request;

    const sanitizedResponse = entry.response
      ? {
          ...entry.response,
          headers: sanitizeHeaders(entry.response.headers),
          body: sanitizeBody(entry.response.body)
        }
      : entry.response;

    return {
      ...entry,
      signature: sanitizeString(entry.signature),
      request: sanitizedRequest,
      response: sanitizedResponse
    };
  }

  function sanitizeRealtimeSession(session: RealtimeSessionRecord): RealtimeSessionRecord {
    if (!isPlainObject(session)) {
      return session;
    }

    const sanitizedEvents = Array.isArray(session.events)
      ? session.events.map((ev) => {
          const copy = { ...ev };
          if (copy.dataType !== "binary" && typeof copy.data === "string") {
            copy.data = sanitizeBody(copy.data);
          }
          if (typeof copy.reason === "string") {
            copy.reason = sanitizeString(copy.reason);
          }
          return copy;
        })
      : [];

    return {
      ...session,
      url: sanitizeUrl(session.url),
      signature: sanitizeString(session.signature),
      events: sanitizedEvents
    };
  }

  return {
    config: {
      ...cfg,
      fields: [...cfg.fields],
      headers: [...cfg.headers],
      paths: [...cfg.paths],
      patterns: [...cfg.patterns]
    },
    sanitizeString,
    sanitizeHeaders,
    sanitizeBody,
    sanitizeUrl,
    sanitizeFixture,
    sanitizeRealtimeSession
  };
}

/**
 * Convenience helper to sanitize an arbitrary value/object/array with optional sanitization config.
 * Never mutates the input.
 */
export function sanitizeValue<T = unknown>(input: T, options: CreateSanitizerOptions = {}): T {
  const sanitizer = createSanitizer(options);
  return sanitizer.sanitizeBody(input);
}
