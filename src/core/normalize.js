import {
  DEFAULT_NONCE_BODY_FIELDS,
  DEFAULT_NONCE_QUERY_PARAMS,
  DEFAULT_TIMESTAMP_KEYS,
  normalizeMatchingConfig
} from "./config.js";

const FALLBACK_BASE_URL = "http://localhost";

const UUID_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;

const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function cloneDeep(value, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => cloneDeep(item, seen));
  }
  const copy = {};
  for (const [k, v] of Object.entries(value)) {
    copy[k] = cloneDeep(v, seen);
  }
  return copy;
}

export function sortKeysDeep(value) {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }

  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortKeysDeep(value[key]);
  }
  return sorted;
}

export function normalizeHeaderRecord(headers) {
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

function compilePatternRules(patterns) {
  if (!patterns || patterns.length === 0) return [];
  return patterns.map((item) => {
    if (item instanceof RegExp) {
      const flags = item.flags.includes("g") ? item.flags : `${item.flags}g`;
      return { regex: new RegExp(item.source, flags), placeholder: "<IGNORED>" };
    }
    const raw = item.pattern;
    const regex =
      raw instanceof RegExp
        ? new RegExp(raw.source, raw.flags.includes("g") ? raw.flags : `${raw.flags}g`)
        : new RegExp(raw, "g");
    return { regex, placeholder: item.placeholder ?? "<IGNORED>" };
  });
}

function normalizeStringValue(str, rules) {
  let result = str;
  if (rules.ignoreUuids) {
    result = result.replace(UUID_REGEX, "<UUID>");
  }
  if (rules.ignoreTimestamps && ISO_TIMESTAMP_REGEX.test(result)) {
    result = "<TIMESTAMP>";
  }
  for (const rule of rules.patternRules) {
    result = result.replace(rule.regex, rule.placeholder);
  }
  return result;
}

function parseJsonPath(pathExpr) {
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

function stripPathTokens(value, tokens, tokenIndex) {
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

    const afterHere = stripPathTokens(value, tokens, tokenIndex + 1);
    if (Array.isArray(afterHere)) {
      return afterHere.map((item) => stripPathTokens(item, tokens, tokenIndex));
    }
    if (isPlainObject(afterHere)) {
      const cloned = {};
      for (const [k, v] of Object.entries(afterHere)) {
        cloned[k] = stripPathTokens(v, tokens, tokenIndex);
      }
      return cloned;
    }
    return afterHere;
  }

  if (Array.isArray(value)) {
    if (token.type === "wildcard") {
      if (isLast) return [];
      return value.map((item) => stripPathTokens(item, tokens, tokenIndex + 1));
    }
    if (token.type === "index") {
      if (token.value < 0 || token.value >= value.length) return value;
      if (isLast) {
        return value.filter((_, idx) => idx !== token.value);
      }
      return value.map((item, idx) =>
        idx === token.value ? stripPathTokens(item, tokens, tokenIndex + 1) : item
      );
    }
    return value;
  }

  if (token.type === "wildcard") {
    if (isLast) return {};
    const cloned = {};
    for (const [k, v] of Object.entries(value)) {
      cloned[k] = stripPathTokens(v, tokens, tokenIndex + 1);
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
        if (!isLast) {
          cloned[k] = stripPathTokens(v, tokens, tokenIndex + 1);
        }
      } else {
        cloned[k] = v;
      }
    }
    return cloned;
  }

  return value;
}

function stripIgnoredPaths(value, ignorePaths) {
  if (!ignorePaths || ignorePaths.length === 0 || value === null || typeof value !== "object") {
    return value;
  }
  let current = value;
  for (const pathExpr of ignorePaths) {
    const tokens = parseJsonPath(pathExpr);
    if (tokens.length > 0) {
      current = stripPathTokens(current, tokens, 0);
    }
  }
  return current;
}

function transformBodyValues(value, ignoreKeySet, rules) {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return normalizeStringValue(value, rules);
  }
  if (typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => transformBodyValues(item, ignoreKeySet, rules));
  }

  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (ignoreKeySet.has(key)) {
      continue;
    }
    clean[key] = transformBodyValues(val, ignoreKeySet, rules);
  }
  return clean;
}

export function parseBodyForMatching(body) {
  if (body === undefined || body === null || body === "") {
    return null;
  }
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return body;
      }
    }
    return body;
  }
  return body;
}

export function resolveMatchingOptions(options = {}) {
  if (options && options.__normalizedMatching === true) {
    return options;
  }

  const hasExplicitMatching =
    options && typeof options.matching === "object" && options.matching !== null;
  const normalized = hasExplicitMatching
    ? normalizeMatchingConfig(options)
    : normalizeMatchingConfig({
        baseUrl: options.baseUrl,
        matching: {
          exact: options.exact ?? options.exactMatch ?? false,
          ignoreQueryParams: options.ignoreQueryParams ?? [],
          ignoreBodyFields: options.ignoreBodyFields ?? options.ignoreFields ?? [],
          ignoreHeaders: options.ignoreHeaders ?? [],
          matchHeaders: options.matchHeaders ?? [],
          ignorePaths: options.ignorePaths ?? [],
          ignoreUuids: options.ignoreUuids ?? false,
          ignoreTimestamps: options.ignoreTimestamps ?? false,
          ignoreNonces: options.ignoreNonces ?? false,
          normalizeTrailingSlash: options.normalizeTrailingSlash ?? false,
          ignorePatterns: options.ignorePatterns ?? [],
          customMatchers: options.customMatchers ?? [],
          rules: options.rules ?? options.matchingRules ?? [],
          baseUrl: options.baseUrl
        }
      });

  return {
    ...normalized,
    __normalizedMatching: true
  };
}

/**
 * Normalizes an arbitrary data value (such as a REST body, JSON-RPC params, or GraphQL variables)
 * using the configured matching options without mutating the input.
 */
export function normalizeDataValue(value, options = {}) {
  const cfg = resolveMatchingOptions(options);
  if (cfg.exact) {
    return cloneDeep(value);
  }

  const patternRules = compilePatternRules(cfg.ignorePatterns);
  const valueRules = {
    ignoreUuids: cfg.ignoreUuids,
    ignoreTimestamps: cfg.ignoreTimestamps,
    patternRules
  };

  const ignoreBodyKeySet = new Set(cfg.ignoreBodyFields);
  if (cfg.ignoreNonces) {
    for (const field of DEFAULT_NONCE_BODY_FIELDS) {
      ignoreBodyKeySet.add(field);
    }
  }
  if (cfg.ignoreTimestamps) {
    for (const field of DEFAULT_TIMESTAMP_KEYS) {
      ignoreBodyKeySet.add(field);
    }
  }

  const withoutPaths = stripIgnoredPaths(value, cfg.ignorePaths);
  const transformed = transformBodyValues(withoutPaths, ignoreBodyKeySet, valueRules);
  return sortKeysDeep(transformed);
}

/**
 * Normalizes headers according to matching rules without mutating the input.
 */
export function normalizeRequestHeaders(headers, options = {}) {
  const cfg = resolveMatchingOptions(options);
  const rawHeaders = normalizeHeaderRecord(headers);
  const patternRules = cfg.exact ? [] : compilePatternRules(cfg.ignorePatterns);
  const valueRules = {
    ignoreUuids: !cfg.exact && cfg.ignoreUuids,
    ignoreTimestamps: !cfg.exact && cfg.ignoreTimestamps,
    patternRules
  };

  const ignoredHeaderSet = cfg.exact
    ? new Set()
    : new Set(cfg.ignoreHeaders.map((h) => h.toLowerCase()));

  const normalized = {};
  for (const key of Object.keys(rawHeaders).sort()) {
    if (!ignoredHeaderSet.has(key)) {
      normalized[key] = cfg.exact
        ? rawHeaders[key]
        : normalizeStringValue(rawHeaders[key], valueRules);
    }
  }
  return normalized;
}

/**
 * Appends optional matched headers suffix to a base signature.
 */
export function appendMatchedHeadersToSignature(baseSignature, normalizedHeaders, options = {}) {
  const cfg = resolveMatchingOptions(options);
  if (cfg.matchHeaders === "all") {
    return `${baseSignature}::${JSON.stringify(normalizedHeaders)}`;
  }

  if (Array.isArray(cfg.matchHeaders) && cfg.matchHeaders.length > 0) {
    const matchedHeaders = {};
    for (const headerName of [...cfg.matchHeaders].map((h) => h.toLowerCase()).sort()) {
      if (headerName in normalizedHeaders) {
        matchedHeaders[headerName] = normalizedHeaders[headerName];
      }
    }
    return `${baseSignature}::${JSON.stringify(matchedHeaders)}`;
  }

  return baseSignature;
}

/**
 * Normalizes a URL by stripping ignored query parameters, optionally normalizing
 * trailing slashes and dynamic tokens (UUIDs/timestamps/nonces/custom patterns),
 * and sorting remaining query parameters deterministically (unless `exact: true`).
 */
export function normalizeUrl(url, options = {}) {
  const cfg = resolveMatchingOptions(options);
  const baseUrl = cfg.baseUrl || FALLBACK_BASE_URL;
  const isAbsolute = /^(https?|wss?):\/\//i.test(url);
  const parsed = new URL(url, baseUrl);
  const parsedBase = new URL(baseUrl);

  if (cfg.exact) {
    const rawPathWithQuery = `${parsed.pathname}${parsed.search}`;
    if (isAbsolute && parsed.origin !== parsedBase.origin) {
      return `${parsed.origin}${rawPathWithQuery}`;
    }
    return rawPathWithQuery;
  }

  const patternRules = compilePatternRules(cfg.ignorePatterns);
  const valueRules = {
    ignoreUuids: cfg.ignoreUuids,
    ignoreTimestamps: cfg.ignoreTimestamps,
    patternRules
  };

  let pathname = parsed.pathname;
  if (cfg.normalizeTrailingSlash && pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.replace(/\/+$/, "");
  }
  if (cfg.ignoreUuids || patternRules.length > 0) {
    pathname = pathname
      .split("/")
      .map((segment) => normalizeStringValue(segment, valueRules))
      .join("/");
  }

  const ignoreParams = new Set(cfg.ignoreQueryParams.map((p) => p.toLowerCase()));
  if (cfg.ignoreNonces) {
    for (const param of DEFAULT_NONCE_QUERY_PARAMS) {
      ignoreParams.add(param.toLowerCase());
    }
  }
  if (cfg.ignoreTimestamps) {
    for (const param of DEFAULT_TIMESTAMP_KEYS) {
      ignoreParams.add(param.toLowerCase());
    }
  }
  if (Array.isArray(options.extraIgnoreQueryParams)) {
    for (const param of options.extraIgnoreQueryParams) {
      ignoreParams.add(String(param).toLowerCase());
    }
  }

  const entries = [];
  parsed.searchParams.forEach((value, key) => {
    if (!ignoreParams.has(key.toLowerCase())) {
      const normalizedValue = normalizeStringValue(value, valueRules);
      entries.push([key, normalizedValue]);
    }
  });

  entries.sort((a, b) => {
    if (a[0] !== b[0]) return a[0].localeCompare(b[0]);
    return a[1].localeCompare(b[1]);
  });

  const sortedParams = new URLSearchParams();
  for (const [key, value] of entries) {
    sortedParams.append(key, value);
  }

  const queryString = sortedParams.toString();
  const pathWithQuery = queryString ? `${pathname}?${queryString}` : pathname;

  if (isAbsolute && parsed.origin !== parsedBase.origin) {
    return `${parsed.origin}${pathWithQuery}`;
  }

  return pathWithQuery;
}

/**
 * Produces a normalized copy of an HTTP request without mutating the original input.
 */
export function normalizeRequest(input, options = {}) {
  const cfg = resolveMatchingOptions(options);
  const method = (input.method || "GET").toUpperCase();
  const url = normalizeUrl(input.url, cfg);
  const headers = normalizeRequestHeaders(input.headers, cfg);
  const parsedBody = parseBodyForMatching(input.body);
  const body = normalizeDataValue(parsedBody, cfg);

  return {
    method,
    url,
    headers,
    body
  };
}

export function matchesPattern(url, pathWithQuery, pattern) {
  if (typeof pattern === "string") {
    return (
      url.includes(pattern) ||
      pathWithQuery.startsWith(pattern) ||
      pathWithQuery.includes(pattern)
    );
  }
  return pattern.test(url) || pattern.test(pathWithQuery);
}

/**
 * Determines whether a request URL should be intercepted given include/exclude patterns.
 */
export function shouldInterceptUrl(url, include, exclude, baseUrl) {
  let pathWithQuery = url;
  try {
    const parsed = new URL(url, baseUrl || FALLBACK_BASE_URL);
    pathWithQuery = `${parsed.pathname}${parsed.search}`;
  } catch {
    pathWithQuery = url;
  }

  if (exclude && exclude.length > 0) {
    for (const pattern of exclude) {
      if (matchesPattern(url, pathWithQuery, pattern)) {
        return false;
      }
    }
  }

  if (include && include.length > 0) {
    for (const pattern of include) {
      if (matchesPattern(url, pathWithQuery, pattern)) {
        return true;
      }
    }
    return false;
  }

  return true;
}
