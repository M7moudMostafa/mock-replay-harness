import {
  DEFAULT_NONCE_BODY_FIELDS,
  DEFAULT_NONCE_QUERY_PARAMS,
  DEFAULT_TIMESTAMP_KEYS,
  normalizeMatchingConfig
} from "./config.js";
import {
  cloneDeep,
  compileRegexPatterns,
  isPlainObject,
  normalizeHeaders,
  parseJsonPath
} from "./shared.js";
import type {
  CompiledRegexRule,
  HeadersInput,
  JsonPathToken,
  MatchingOptions,
  MockReplayEngineOptions,
  NormalizedMatchingConfig,
  NormalizedRequest,
  RequestInput,
  UrlPattern
} from "./types.js";

export { cloneDeep, isPlainObject, normalizeHeaders as normalizeHeaderRecord };

const FALLBACK_BASE_URL = "http://localhost";

const UUID_REGEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;

const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

export interface ResolvedMatchingConfig extends NormalizedMatchingConfig {
  readonly __normalizedMatching: true;
  readonly _compiledPatterns: readonly CompiledRegexRule[];
  readonly _compiledPaths: ReadonlyArray<readonly JsonPathToken[]>;
}

export type MatchingConfigInput =
  | ResolvedMatchingConfig
  | NormalizedMatchingConfig
  | MatchingOptions
  | (MockReplayEngineOptions & { extraIgnoreQueryParams?: string[] });

interface StringNormalizationRules {
  ignoreUuids: boolean;
  ignoreTimestamps: boolean;
  patternRules: readonly CompiledRegexRule[];
}

export function sortKeysDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep) as unknown as T;
  }

  const sorted: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    sorted[key] = sortKeysDeep(record[key]);
  }
  return sorted as T;
}

function normalizeStringValue(str: string, rules: StringNormalizationRules): string {
  let result = str;
  if (rules.ignoreUuids) {
    result = result.replace(UUID_REGEX, "<UUID>");
  }
  if (rules.ignoreTimestamps && ISO_TIMESTAMP_REGEX.test(result)) {
    result = "<TIMESTAMP>";
  }
  for (const rule of rules.patternRules) {
    result = result.replace(rule.regex, rule.value);
  }
  return result;
}

function stripPathTokens(
  value: unknown,
  tokens: readonly JsonPathToken[],
  tokenIndex: number
): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }

  const token = tokens[tokenIndex];
  const isLast = tokenIndex === tokens.length - 1;

  if (token.type === "descend") {
    if (tokenIndex + 1 >= tokens.length) return value;

    const afterHere = stripPathTokens(value, tokens, tokenIndex + 1);
    if (Array.isArray(afterHere)) {
      return afterHere.map((item) => stripPathTokens(item, tokens, tokenIndex));
    }
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(afterHere as Record<string, unknown>)) {
      cloned[k] = stripPathTokens(v, tokens, tokenIndex);
    }
    return cloned;
  }

  if (Array.isArray(value)) {
    const arr = value as unknown[];
    if (token.type === "wildcard") {
      if (isLast) return [];
      return arr.map((item) => stripPathTokens(item, tokens, tokenIndex + 1));
    }
    if (token.type === "index") {
      if (token.value < 0 || token.value >= arr.length) return arr;
      if (isLast) {
        return arr.filter((_, idx) => idx !== token.value);
      }
      return arr.map((item, idx) =>
        idx === token.value ? stripPathTokens(item, tokens, tokenIndex + 1) : item
      );
    }
    return arr;
  }

  const record = value as Record<string, unknown>;
  if (token.type === "wildcard") {
    if (isLast) return {};
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      cloned[k] = stripPathTokens(v, tokens, tokenIndex + 1);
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

function stripIgnoredPaths(
  value: unknown,
  compiledPaths: ReadonlyArray<readonly JsonPathToken[]>
): unknown {
  if (compiledPaths.length === 0 || value === null || typeof value !== "object") {
    return value;
  }
  let current: unknown = value;
  for (const tokens of compiledPaths) {
    current = stripPathTokens(current, tokens, 0);
  }
  return current;
}

function transformBodyValues(
  value: unknown,
  ignoreKeySet: ReadonlySet<string>,
  rules: StringNormalizationRules
): unknown {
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

  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    if (ignoreKeySet.has(key)) {
      continue;
    }
    clean[key] = transformBodyValues(val, ignoreKeySet, rules);
  }
  return clean;
}

export function parseBodyForMatching(body: unknown): unknown {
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

function isResolvedMatchingConfig(value: unknown): value is ResolvedMatchingConfig {
  return (
    isPlainObject(value) &&
    value.__normalizedMatching === true &&
    Array.isArray(value._compiledPatterns) &&
    Array.isArray(value._compiledPaths)
  );
}

export function resolveMatchingOptions(options: MatchingConfigInput = {}): ResolvedMatchingConfig {
  if (isResolvedMatchingConfig(options)) {
    return options;
  }

  const raw = options as MockReplayEngineOptions & MatchingOptions;
  const hasExplicitMatching = isPlainObject(raw.matching);
  const normalized = hasExplicitMatching
    ? normalizeMatchingConfig(raw)
    : normalizeMatchingConfig({
        baseUrl: raw.baseUrl,
        matching: {
          exact: raw.exact ?? raw.exactMatch ?? false,
          ignoreQueryParams: raw.ignoreQueryParams ?? [],
          ignoreBodyFields: raw.ignoreBodyFields ?? raw.ignoreFields ?? [],
          ignoreHeaders: raw.ignoreHeaders ?? [],
          matchHeaders: raw.matchHeaders ?? [],
          ignorePaths: raw.ignorePaths ?? [],
          ignoreUuids: raw.ignoreUuids ?? false,
          ignoreTimestamps: raw.ignoreTimestamps ?? false,
          ignoreNonces: raw.ignoreNonces ?? false,
          normalizeTrailingSlash: raw.normalizeTrailingSlash ?? false,
          ignorePatterns: raw.ignorePatterns ?? [],
          customMatchers: raw.customMatchers ?? [],
          rules: raw.rules ?? raw.matchingRules ?? [],
          baseUrl: raw.baseUrl
        }
      });

  return {
    ...normalized,
    __normalizedMatching: true,
    _compiledPatterns: compileRegexPatterns(normalized.ignorePatterns, "<IGNORED>", "placeholder"),
    _compiledPaths: normalized.ignorePaths.map(parseJsonPath).filter((tokens) => tokens.length > 0)
  };
}

/**
 * Normalizes an arbitrary data value (such as a REST body, JSON-RPC params, or GraphQL variables)
 * using the configured matching options without mutating the input.
 */
export function normalizeDataValue(value: unknown, options: MatchingConfigInput = {}): unknown {
  const cfg = resolveMatchingOptions(options);
  if (cfg.exact) {
    return cloneDeep(value);
  }

  const valueRules: StringNormalizationRules = {
    ignoreUuids: cfg.ignoreUuids,
    ignoreTimestamps: cfg.ignoreTimestamps,
    patternRules: cfg._compiledPatterns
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

  const withoutPaths = stripIgnoredPaths(value, cfg._compiledPaths);
  const transformed = transformBodyValues(withoutPaths, ignoreBodyKeySet, valueRules);
  return sortKeysDeep(transformed);
}

/**
 * Normalizes headers according to matching rules without mutating the input.
 */
export function normalizeRequestHeaders(
  headers?: HeadersInput,
  options: MatchingConfigInput = {}
): Record<string, string> {
  const cfg = resolveMatchingOptions(options);
  const rawHeaders = normalizeHeaders(headers);
  const valueRules: StringNormalizationRules = {
    ignoreUuids: !cfg.exact && cfg.ignoreUuids,
    ignoreTimestamps: !cfg.exact && cfg.ignoreTimestamps,
    patternRules: cfg.exact ? [] : cfg._compiledPatterns
  };

  const ignoredHeaderSet = cfg.exact
    ? new Set<string>()
    : new Set(cfg.ignoreHeaders.map((h) => h.toLowerCase()));

  const normalized: Record<string, string> = {};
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
export function appendMatchedHeadersToSignature(
  baseSignature: string,
  normalizedHeaders: Record<string, string>,
  options: MatchingConfigInput = {}
): string {
  const cfg = resolveMatchingOptions(options);
  if (cfg.matchHeaders === "all") {
    return `${baseSignature}::${JSON.stringify(normalizedHeaders)}`;
  }

  if (cfg.matchHeaders.length > 0) {
    const matchedHeaders: Record<string, string> = {};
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
export function normalizeUrl(url: string, options: MatchingConfigInput = {}): string {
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

  const valueRules: StringNormalizationRules = {
    ignoreUuids: cfg.ignoreUuids,
    ignoreTimestamps: cfg.ignoreTimestamps,
    patternRules: cfg._compiledPatterns
  };

  let pathname = parsed.pathname;
  if (cfg.normalizeTrailingSlash && pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.replace(/\/+$/, "");
  }
  if (cfg.ignoreUuids || cfg._compiledPatterns.length > 0) {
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
  const extraIgnore = (options as { extraIgnoreQueryParams?: string[] }).extraIgnoreQueryParams;
  if (Array.isArray(extraIgnore)) {
    for (const param of extraIgnore) {
      ignoreParams.add(String(param).toLowerCase());
    }
  }

  const entries: Array<[string, string]> = [];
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
export function normalizeRequest(
  input: RequestInput,
  options: MatchingConfigInput = {}
): NormalizedRequest {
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

export function matchesPattern(url: string, pathWithQuery: string, pattern: UrlPattern): boolean {
  if (typeof pattern === "string") {
    return (
      url.includes(pattern) || pathWithQuery.startsWith(pattern) || pathWithQuery.includes(pattern)
    );
  }
  return pattern.test(url) || pattern.test(pathWithQuery);
}

/**
 * Determines whether a request URL should be intercepted given include/exclude patterns.
 */
export function shouldInterceptUrl(
  url: string,
  include?: readonly UrlPattern[],
  exclude?: readonly UrlPattern[],
  baseUrl?: string
): boolean {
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
