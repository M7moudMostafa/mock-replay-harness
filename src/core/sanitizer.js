import { normalizeSanitizationConfig } from "./config.js";

export const REDACTED_PLACEHOLDER = "[REDACTED]";

export const DEFAULT_SENSITIVE_HEADERS = Object.freeze([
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

export const DEFAULT_SENSITIVE_FIELDS = Object.freeze([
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

export const DEFAULT_REDACT_KEYS = Object.freeze([
  ...new Set([...DEFAULT_SENSITIVE_HEADERS, ...DEFAULT_SENSITIVE_FIELDS])
]);

const BUILT_IN_VALUE_PATTERNS = [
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

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compileCustomPatterns(patterns, defaultReplacement) {
  if (!patterns || patterns.length === 0) return [];
  return patterns.map((item) => {
    if (item instanceof RegExp) {
      const flags = item.flags.includes("g") ? item.flags : `${item.flags}g`;
      return {
        regex: new RegExp(item.source, flags),
        replacement: defaultReplacement
      };
    }
    const raw = item.pattern;
    const regex =
      raw instanceof RegExp
        ? new RegExp(raw.source, raw.flags.includes("g") ? raw.flags : `${raw.flags}g`)
        : new RegExp(raw, "g");
    return {
      regex,
      replacement: item.replacement ?? defaultReplacement
    };
  });
}

function parseRedactionPath(pathExpr) {
  let expr = String(pathExpr).trim();
  if (expr === "$") return [];
  if (expr.startsWith("$")) {
    expr = expr.slice(1);
  }

  const tokens = [];
  let i = 0;

  while (i < expr.length) {
    if (expr[i] === ".") {
      if (expr[i + 1] === ".") {
        tokens.push({ type: "descend" });
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (expr[i] === "[") {
      const closeIndex = expr.indexOf("]", i + 1);
      if (closeIndex === -1) break;
      const inside = expr.slice(i + 1, closeIndex).trim();
      if (inside === "*" || inside === "") {
        tokens.push({ type: "wildcard" });
      } else if (
        (inside.startsWith("'") && inside.endsWith("'")) ||
        (inside.startsWith('"') && inside.endsWith('"'))
      ) {
        tokens.push({ type: "key", value: inside.slice(1, -1) });
      } else if (/^\d+$/.test(inside)) {
        tokens.push({ type: "index", value: Number(inside) });
      } else {
        tokens.push({ type: "key", value: inside });
      }
      i = closeIndex + 1;
      continue;
    }

    let end = i;
    while (end < expr.length && expr[end] !== "." && expr[end] !== "[") {
      end += 1;
    }
    const segment = expr.slice(i, end);
    if (segment === "*") {
      tokens.push({ type: "wildcard" });
    } else if (segment.length > 0) {
      tokens.push({ type: "key", value: segment });
    }
    i = end;
  }

  return tokens;
}

function redactPathTokens(value, tokens, tokenIndex, replacement) {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (tokenIndex >= tokens.length) {
    return value;
  }

  const token = tokens[tokenIndex];
  const isLast = tokenIndex === tokens.length - 1;

  if (token.type === "descend") {
    const nextToken = tokens[tokenIndex + 1];
    if (!nextToken) return value;

    const afterHere = redactPathTokens(value, tokens, tokenIndex + 1, replacement);
    if (Array.isArray(afterHere)) {
      return afterHere.map((item) => redactPathTokens(item, tokens, tokenIndex, replacement));
    }
    if (isPlainObject(afterHere)) {
      const cloned = {};
      for (const [k, v] of Object.entries(afterHere)) {
        cloned[k] = redactPathTokens(v, tokens, tokenIndex, replacement);
      }
      return cloned;
    }
    return afterHere;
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

  if (token.type === "wildcard") {
    const cloned = {};
    for (const [k, v] of Object.entries(value)) {
      cloned[k] = isLast ? replacement : redactPathTokens(v, tokens, tokenIndex + 1, replacement);
    }
    return cloned;
  }

  if (token.type === "key") {
    if (!(token.value in value)) {
      return value;
    }
    const cloned = {};
    for (const [k, v] of Object.entries(value)) {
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

/**
 * Normalizes various header representations (Headers, tuples, plain objects)
 * into a plain lowercase-keyed record without mutating the input.
 */
export function normalizeHeaders(headers) {
  const result = {};
  if (!headers) return result;

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value;
    });
    return result;
  }

  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        result[String(pair[0]).toLowerCase()] = String(pair[1]);
      }
    }
    return result;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }

  return result;
}

/**
 * Creates a configurable, non-mutating secret sanitizer for HTTP requests,
 * responses, headers, bodies, and URLs.
 */
export function createSanitizer(options = {}) {
  const cfg =
    options && options.__normalizedSanitization
      ? options
      : normalizeSanitizationConfig(
          options && typeof options.sanitization === "object"
            ? options
            : { sanitization: options }
        );

  const fieldSet = new Set(
    cfg.replaceDefaults
      ? cfg.fields.map((k) => k.toLowerCase())
      : [...DEFAULT_SENSITIVE_FIELDS, ...cfg.fields].map((k) => k.toLowerCase())
  );

  const headerSet = new Set(
    cfg.replaceDefaults
      ? cfg.headers.map((k) => k.toLowerCase())
      : [...DEFAULT_SENSITIVE_HEADERS, ...cfg.headers].map((k) => k.toLowerCase())
  );

  const customPatterns = compileCustomPatterns(cfg.patterns, cfg.replacement);
  const compiledPaths = cfg.paths.map(parseRedactionPath).filter((t) => t.length > 0);

  function sanitizeString(str) {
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
      output = output.replace(rule.regex, rule.replacement);
    }

    return output;
  }

  function sanitizeValueInternal(input, seen) {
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
            const parsed = JSON.parse(trimmed);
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

    const output = {};
    for (const [key, value] of Object.entries(input)) {
      if (fieldSet.has(key.toLowerCase())) {
        output[key] = cfg.replacement;
      } else {
        output[key] = sanitizeValueInternal(value, seen);
      }
    }
    return output;
  }

  function cloneOnly(input, seen = new WeakSet()) {
    if (input === null || input === undefined || typeof input !== "object") {
      return input;
    }
    if (seen.has(input)) {
      return "[Circular]";
    }
    seen.add(input);
    if (Array.isArray(input)) {
      return input.map((item) => cloneOnly(item, seen));
    }
    const copy = {};
    for (const [k, v] of Object.entries(input)) {
      copy[k] = cloneOnly(v, seen);
    }
    return copy;
  }

  function sanitizeHeaders(headers) {
    const normalized = normalizeHeaders(headers);
    if (!cfg.enabled || !cfg.sanitizeHeaders) {
      return normalized;
    }

    const sanitized = {};
    for (const [key, value] of Object.entries(normalized)) {
      if (headerSet.has(key) || fieldSet.has(key)) {
        sanitized[key] = cfg.replacement;
      } else {
        sanitized[key] = sanitizeString(value);
      }
    }
    return sanitized;
  }

  function sanitizeBody(body) {
    if (!cfg.enabled || !cfg.sanitizeBodies) {
      return cloneOnly(body);
    }

    let result = sanitizeValueInternal(body, new WeakSet());

    if (result !== null && typeof result === "object" && compiledPaths.length > 0) {
      for (const tokens of compiledPaths) {
        result = redactPathTokens(result, tokens, 0, cfg.replacement);
      }
    }

    return result;
  }

  function sanitizeUrl(url) {
    if (!cfg.enabled || !cfg.sanitizeUrlQueryParams || typeof url !== "string") {
      return url;
    }

    const isAbsolute = /^(https?|wss?):\/\//i.test(url);
    let parsed;
    try {
      parsed = new URL(url, "http://localhost");
    } catch {
      return sanitizeString(url);
    }

    let modified = false;
    const sanitizedEntries = [];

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
    const pathAndQuery = query ? `${parsed.pathname}?${query}` : parsed.pathname;
    return isAbsolute ? `${parsed.origin}${pathAndQuery}${parsed.hash}` : `${pathAndQuery}${parsed.hash}`;
  }

  function sanitizeFixture(entry) {
    if (!entry || typeof entry !== "object") {
      return entry;
    }

    const sanitizedRequest = entry.request
      ? {
          ...entry.request,
          url: sanitizeUrl(entry.request.url),
          headers: sanitizeHeaders(entry.request.headers),
          body: sanitizeBody(entry.request.body ?? null)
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
      ...(typeof entry.signature === "string"
        ? { signature: sanitizeString(entry.signature) }
        : {}),
      request: sanitizedRequest,
      response: sanitizedResponse
    };
  }

  function sanitizeRealtimeSession(session) {
    if (!session || typeof session !== "object") {
      return session;
    }

    const sanitizedEvents = Array.isArray(session.events)
      ? session.events.map((ev) => {
          if (!ev || typeof ev !== "object") return ev;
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
      ...(typeof session.url === "string" ? { url: sanitizeUrl(session.url) } : {}),
      ...(typeof session.signature === "string"
        ? { signature: sanitizeString(session.signature) }
        : {}),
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
 * Convenience helper to sanitize an arbitrary value/object/array with optional v2 sanitization config.
 * Never mutates the input.
 */
export function sanitizeValue(input, options = {}) {
  const sanitizer = createSanitizer(options);
  return sanitizer.sanitizeBody(input);
}
