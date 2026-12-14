import type { MatchOptions, MatchRequestInput, UrlPattern } from "./types.js";

const FALLBACK_BASE_URL = "http://localhost";

function sortKeysDeep(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }

  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = sortKeysDeep(record[key]);
  }
  return sorted;
}

function stripIgnoredFields(value: unknown, ignoreSet: Set<string>): unknown {
  if (value === null || value === undefined || typeof value !== "object" || ignoreSet.size === 0) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripIgnoredFields(item, ignoreSet));
  }

  const record = value as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (!ignoreSet.has(key)) {
      clean[key] = stripIgnoredFields(val, ignoreSet);
    }
  }
  return clean;
}

function parseBodyForMatching(body: unknown): unknown {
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

/**
 * Normalizes a URL by stripping ignored query parameters and sorting remaining query parameters deterministically.
 */
export function normalizeUrl(
  url: string,
  options: Pick<MatchOptions, "ignoreQueryParams" | "baseUrl"> = {}
): string {
  const baseUrl = options.baseUrl || FALLBACK_BASE_URL;
  const isAbsolute = /^https?:\/\//i.test(url);
  const parsed = new URL(url, baseUrl);
  const parsedBase = new URL(baseUrl);

  const ignoreParams = new Set((options.ignoreQueryParams || []).map((p) => p.toLowerCase()));
  const entries: [string, string][] = [];

  parsed.searchParams.forEach((value, key) => {
    if (!ignoreParams.has(key.toLowerCase())) {
      entries.push([key, value]);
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
  const pathWithQuery = queryString ? `${parsed.pathname}?${queryString}` : parsed.pathname;

  if (isAbsolute && parsed.origin !== parsedBase.origin) {
    return `${parsed.origin}${pathWithQuery}`;
  }

  return pathWithQuery;
}

/**
 * Builds a deterministic signature string for an HTTP request.
 */
export function buildRequestSignature(
  input: MatchRequestInput,
  options: MatchOptions = {}
): string {
  const method = (input.method || "GET").toUpperCase();
  const normalizedPath = normalizeUrl(input.url, {
    ignoreQueryParams: options.ignoreQueryParams,
    baseUrl: options.baseUrl
  });

  const parsedBody = parseBodyForMatching(input.body);
  const ignoreSet = new Set(options.ignoreFields || []);
  const cleanedBody = stripIgnoredFields(parsedBody, ignoreSet);
  const sortedBody = sortKeysDeep(cleanedBody);

  const baseSignature = `${method}::${normalizedPath}::${JSON.stringify(sortedBody)}`;

  if (options.matchHeaders && options.matchHeaders.length > 0) {
    const incomingHeaders = input.headers || {};
    const normalizedIncoming: Record<string, string> = {};
    for (const [key, value] of Object.entries(incomingHeaders)) {
      normalizedIncoming[key.toLowerCase()] = value;
    }

    const matchedHeaders: Record<string, string> = {};
    for (const headerName of [...options.matchHeaders].map((h) => h.toLowerCase()).sort()) {
      if (headerName in normalizedIncoming) {
        matchedHeaders[headerName] = normalizedIncoming[headerName];
      }
    }

    return `${baseSignature}::${JSON.stringify(matchedHeaders)}`;
  }

  return baseSignature;
}

function matchesPattern(url: string, pathWithQuery: string, pattern: UrlPattern): boolean {
  if (typeof pattern === "string") {
    return url.includes(pattern) || pathWithQuery.startsWith(pattern) || pathWithQuery.includes(pattern);
  }
  return pattern.test(url) || pattern.test(pathWithQuery);
}

/**
 * Determines whether a request URL should be intercepted given include/exclude patterns.
 */
export function shouldInterceptUrl(
  url: string,
  include?: UrlPattern[],
  exclude?: UrlPattern[],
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
