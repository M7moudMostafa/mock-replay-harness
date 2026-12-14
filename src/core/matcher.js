const FALLBACK_BASE_URL = "http://localhost";

function sortKeysDeep(value) {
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

function stripIgnoredFields(value, ignoreSet) {
  if (value === null || value === undefined || typeof value !== "object" || ignoreSet.size === 0) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripIgnoredFields(item, ignoreSet));
  }

  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (!ignoreSet.has(key)) {
      clean[key] = stripIgnoredFields(val, ignoreSet);
    }
  }
  return clean;
}

function parseBodyForMatching(body) {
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
export function normalizeUrl(url, options = {}) {
  const baseUrl = options.baseUrl || FALLBACK_BASE_URL;
  const isAbsolute = /^https?:\/\//i.test(url);
  const parsed = new URL(url, baseUrl);
  const parsedBase = new URL(baseUrl);

  const ignoreParams = new Set((options.ignoreQueryParams || []).map((p) => p.toLowerCase()));
  const entries = [];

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
export function buildRequestSignature(input, options = {}) {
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
    const normalizedIncoming = {};
    for (const [key, value] of Object.entries(incomingHeaders)) {
      normalizedIncoming[key.toLowerCase()] = value;
    }

    const matchedHeaders = {};
    for (const headerName of [...options.matchHeaders].map((h) => h.toLowerCase()).sort()) {
      if (headerName in normalizedIncoming) {
        matchedHeaders[headerName] = normalizedIncoming[headerName];
      }
    }

    return `${baseSignature}::${JSON.stringify(matchedHeaders)}`;
  }

  return baseSignature;
}

function matchesPattern(url, pathWithQuery, pattern) {
  if (typeof pattern === "string") {
    return url.includes(pattern) || pathWithQuery.startsWith(pattern) || pathWithQuery.includes(pattern);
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
