import { MockReplayConfigError } from "./types.js";

export const VALID_MODES = Object.freeze([
  "record",
  "replay",
  "auto",
  "passthrough",
  "strict"
]);

export const VALID_EXHAUSTION_STRATEGIES = Object.freeze([
  "repeat-last",
  "cycle",
  "error",
  "fallback"
]);

export const DEFAULT_IGNORE_QUERY_PARAMS = Object.freeze(["_t", "timestamp"]);
export const DEFAULT_IGNORE_BODY_FIELDS = Object.freeze(["timestamp", "_t"]);

export const DEFAULT_NONCE_QUERY_PARAMS = Object.freeze([
  "nonce",
  "_t",
  "_ts",
  "_cb",
  "cb",
  "cachebuster",
  "cache_buster",
  "bust",
  "rnd",
  "rand"
]);

export const DEFAULT_NONCE_BODY_FIELDS = Object.freeze([
  "nonce",
  "_t",
  "_ts",
  "cacheBuster",
  "cache_buster"
]);

export const DEFAULT_TIMESTAMP_KEYS = Object.freeze([
  "timestamp",
  "ts",
  "_t",
  "_ts",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "generatedAt",
  "generated_at",
  "sentAt",
  "sent_at",
  "requestTime",
  "request_time"
]);

function assertBoolean(value, field) {
  if (typeof value !== "boolean") {
    throw new MockReplayConfigError(`"${field}" must be a boolean.`, field);
  }
}

function assertStringArray(value, field) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new MockReplayConfigError(`"${field}" must be an array of strings.`, field);
  }
}

function assertPatternList(value, field) {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" && !(item instanceof RegExp))
  ) {
    throw new MockReplayConfigError(
      `"${field}" must be an array of strings or RegExp instances.`,
      field
    );
  }
}

function assertOptionalFunction(value, field) {
  if (value !== undefined && typeof value !== "function") {
    throw new MockReplayConfigError(`"${field}" must be a function.`, field);
  }
}

function assertPlainObjectOrUndefined(value, field) {
  if (value !== undefined && (value === null || typeof value !== "object" || Array.isArray(value))) {
    throw new MockReplayConfigError(`"${field}" must be a plain object.`, field);
  }
}

function assertSanitizationPatterns(value, field) {
  if (!Array.isArray(value)) {
    throw new MockReplayConfigError(`"${field}" must be an array.`, field);
  }
  for (const item of value) {
    if (item instanceof RegExp) continue;
    if (
      item &&
      typeof item === "object" &&
      (item.pattern instanceof RegExp || typeof item.pattern === "string")
    ) {
      if (item.replacement !== undefined && typeof item.replacement !== "string") {
        throw new MockReplayConfigError(
          `"${field}[].replacement" must be a string.`,
          field
        );
      }
      continue;
    }
    throw new MockReplayConfigError(
      `"${field}" items must be RegExp instances or { pattern: RegExp | string, replacement?: string } objects.`,
      field
    );
  }
}

function assertMatchingPatterns(value, field) {
  if (!Array.isArray(value)) {
    throw new MockReplayConfigError(`"${field}" must be an array.`, field);
  }
  for (const item of value) {
    if (item instanceof RegExp) continue;
    if (
      item &&
      typeof item === "object" &&
      (item.pattern instanceof RegExp || typeof item.pattern === "string")
    ) {
      if (item.placeholder !== undefined && typeof item.placeholder !== "string") {
        throw new MockReplayConfigError(
          `"${field}[].placeholder" must be a string.`,
          field
        );
      }
      continue;
    }
    throw new MockReplayConfigError(
      `"${field}" items must be RegExp instances or { pattern: RegExp | string, placeholder?: string } objects.`,
      field
    );
  }
}

/**
 * Normalizes and validates matching configuration, supporting both v1 top-level keys
 * and the v2 nested `matching` object.
 */
export function normalizeMatchingConfig(options = {}) {
  assertPlainObjectOrUndefined(options.matching, "matching");

  const m = options.matching ?? {};
  const exact = m.exact ?? options.exactMatch ?? false;
  assertBoolean(exact, "matching.exact");

  const ignoreQueryParams =
    m.ignoreQueryParams !== undefined
      ? m.ignoreQueryParams
      : options.ignoreQueryParams !== undefined
        ? options.ignoreQueryParams
        : exact
          ? []
          : [...DEFAULT_IGNORE_QUERY_PARAMS];
  assertStringArray(ignoreQueryParams, "matching.ignoreQueryParams");

  const ignoreBodyFields =
    m.ignoreBodyFields !== undefined
      ? m.ignoreBodyFields
      : m.ignoreFields !== undefined
        ? m.ignoreFields
        : options.ignoreFields !== undefined
          ? options.ignoreFields
          : exact
            ? []
            : [...DEFAULT_IGNORE_BODY_FIELDS];
  assertStringArray(ignoreBodyFields, "matching.ignoreBodyFields");

  const ignoreHeaders = m.ignoreHeaders ?? options.ignoreHeaders ?? [];
  assertStringArray(ignoreHeaders, "matching.ignoreHeaders");

  const matchHeaders =
    m.matchHeaders !== undefined
      ? m.matchHeaders
      : options.matchHeaders !== undefined
        ? options.matchHeaders
        : [];
  if (matchHeaders !== "all") {
    assertStringArray(matchHeaders, "matching.matchHeaders");
  }

  const ignorePaths = m.ignorePaths ?? options.ignorePaths ?? [];
  assertStringArray(ignorePaths, "matching.ignorePaths");

  const ignoreUuids = m.ignoreUuids ?? false;
  assertBoolean(ignoreUuids, "matching.ignoreUuids");

  const ignoreTimestamps = m.ignoreTimestamps ?? false;
  assertBoolean(ignoreTimestamps, "matching.ignoreTimestamps");

  const ignoreNonces = m.ignoreNonces ?? false;
  assertBoolean(ignoreNonces, "matching.ignoreNonces");

  const normalizeTrailingSlash = m.normalizeTrailingSlash ?? false;
  assertBoolean(normalizeTrailingSlash, "matching.normalizeTrailingSlash");

  const ignorePatterns = m.ignorePatterns ?? [];
  assertMatchingPatterns(ignorePatterns, "matching.ignorePatterns");

  return {
    exact,
    ignoreQueryParams: [...ignoreQueryParams],
    ignoreBodyFields: [...ignoreBodyFields],
    ignoreHeaders: [...ignoreHeaders],
    matchHeaders: matchHeaders === "all" ? "all" : [...matchHeaders],
    ignorePaths: [...ignorePaths],
    ignoreUuids,
    ignoreTimestamps,
    ignoreNonces,
    normalizeTrailingSlash,
    ignorePatterns: [...ignorePatterns],
    baseUrl: m.baseUrl ?? options.baseUrl
  };
}

/**
 * Normalizes and validates sequencing configuration.
 */
export function normalizeSequencingConfig(options = {}) {
  assertPlainObjectOrUndefined(options.sequencing, "sequencing");
  const s = options.sequencing ?? {};

  const enabled = s.enabled ?? true;
  assertBoolean(enabled, "sequencing.enabled");

  const onExhausted = s.onExhausted ?? "repeat-last";
  if (!VALID_EXHAUSTION_STRATEGIES.includes(onExhausted)) {
    throw new MockReplayConfigError(
      `"sequencing.onExhausted" must be one of: ${VALID_EXHAUSTION_STRATEGIES.join(", ")}.`,
      "sequencing.onExhausted"
    );
  }

  const fallbackResponse = s.fallbackResponse ?? null;
  if (
    fallbackResponse !== null &&
    typeof fallbackResponse !== "object" &&
    typeof fallbackResponse !== "function"
  ) {
    throw new MockReplayConfigError(
      `"sequencing.fallbackResponse" must be an object, function, or null.`,
      "sequencing.fallbackResponse"
    );
  }

  return {
    enabled,
    onExhausted,
    fallbackResponse
  };
}

/**
 * Normalizes and validates stateful replay configuration.
 */
export function normalizeStatefulConfig(options = {}) {
  assertPlainObjectOrUndefined(options.stateful, "stateful");
  const st = options.stateful ?? {};

  const enabled = st.enabled ?? true;
  assertBoolean(enabled, "stateful.enabled");

  const isolateSessions = st.isolateSessions ?? true;
  assertBoolean(isolateSessions, "stateful.isolateSessions");

  const recordHistory = st.recordHistory ?? true;
  assertBoolean(recordHistory, "stateful.recordHistory");

  const defaultSessionId = st.defaultSessionId ?? options.sessionId ?? "default";
  if (typeof defaultSessionId !== "string" || defaultSessionId.trim() === "") {
    throw new MockReplayConfigError(
      `"stateful.defaultSessionId" must be a non-empty string.`,
      "stateful.defaultSessionId"
    );
  }

  const sessionHeader = st.sessionHeader ?? null;
  if (sessionHeader !== null && (typeof sessionHeader !== "string" || sessionHeader.trim() === "")) {
    throw new MockReplayConfigError(
      `"stateful.sessionHeader" must be a non-empty string or null.`,
      "stateful.sessionHeader"
    );
  }

  const scenario = st.scenario ?? options.scenario ?? "default";
  if (typeof scenario !== "string" || scenario.trim() === "") {
    throw new MockReplayConfigError(
      `"stateful.scenario" must be a non-empty string.`,
      "stateful.scenario"
    );
  }

  const scenarioHeader = st.scenarioHeader ?? null;
  if (scenarioHeader !== null && (typeof scenarioHeader !== "string" || scenarioHeader.trim() === "")) {
    throw new MockReplayConfigError(
      `"stateful.scenarioHeader" must be a non-empty string or null.`,
      "stateful.scenarioHeader"
    );
  }

  return {
    enabled,
    isolateSessions,
    recordHistory,
    defaultSessionId,
    sessionHeader: sessionHeader ? sessionHeader.toLowerCase() : null,
    scenario: scenario.trim(),
    scenarioHeader: scenarioHeader ? scenarioHeader.toLowerCase() : null
  };
}

/**
 * Normalizes and validates sanitization configuration.
 */
export function normalizeSanitizationConfig(options = {}) {
  assertPlainObjectOrUndefined(options.sanitization, "sanitization");
  const san = options.sanitization ?? {};

  const enabled = san.enabled ?? true;
  assertBoolean(enabled, "sanitization.enabled");

  const replacement = san.replacement ?? "[REDACTED]";
  if (typeof replacement !== "string") {
    throw new MockReplayConfigError(
      `"sanitization.replacement" must be a string.`,
      "sanitization.replacement"
    );
  }

  const replaceDefaults = san.replaceDefaults ?? (options.redactKeys !== undefined && san.fields === undefined);
  assertBoolean(replaceDefaults, "sanitization.replaceDefaults");

  const fields =
    san.fields !== undefined
      ? san.fields
      : options.redactKeys !== undefined
        ? options.redactKeys
        : [];
  assertStringArray(fields, "sanitization.fields");

  const headers =
    san.headers !== undefined
      ? san.headers
      : options.redactKeys !== undefined
        ? options.redactKeys
        : [];
  assertStringArray(headers, "sanitization.headers");

  const paths = san.paths ?? [];
  assertStringArray(paths, "sanitization.paths");

  const patterns = san.patterns ?? [];
  assertSanitizationPatterns(patterns, "sanitization.patterns");

  const detectBuiltInPatterns = san.detectBuiltInPatterns ?? true;
  assertBoolean(detectBuiltInPatterns, "sanitization.detectBuiltInPatterns");

  const sanitizeHeaders = san.sanitizeHeaders ?? true;
  assertBoolean(sanitizeHeaders, "sanitization.sanitizeHeaders");

  const sanitizeBodies = san.sanitizeBodies ?? true;
  assertBoolean(sanitizeBodies, "sanitization.sanitizeBodies");

  const sanitizeUrlQueryParams = san.sanitizeUrlQueryParams ?? true;
  assertBoolean(sanitizeUrlQueryParams, "sanitization.sanitizeUrlQueryParams");

  const sanitizeJsonStrings = san.sanitizeJsonStrings ?? true;
  assertBoolean(sanitizeJsonStrings, "sanitization.sanitizeJsonStrings");

  return {
    enabled,
    replacement,
    replaceDefaults,
    fields: [...fields],
    headers: [...headers],
    paths: [...paths],
    patterns: [...patterns],
    detectBuiltInPatterns,
    sanitizeHeaders,
    sanitizeBodies,
    sanitizeUrlQueryParams,
    sanitizeJsonStrings
  };
}

/**
 * Normalizes and validates the full engine configuration.
 */
export function normalizeConfig(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new MockReplayConfigError("Options must be a plain object.");
  }

  const mode = options.mode ?? "replay";
  if (typeof mode !== "string" || !VALID_MODES.includes(mode)) {
    throw new MockReplayConfigError(
      `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${mode}".`,
      "mode"
    );
  }

  const replayDelayMs = options.replayDelayMs ?? 0;
  if (typeof replayDelayMs !== "number" || Number.isNaN(replayDelayMs) || replayDelayMs < 0) {
    throw new MockReplayConfigError(
      `"replayDelayMs" must be a non-negative number.`,
      "replayDelayMs"
    );
  }

  if (options.include !== undefined) {
    assertPatternList(options.include, "include");
  }
  if (options.exclude !== undefined) {
    assertPatternList(options.exclude, "exclude");
  }

  if (options.baseUrl !== undefined && typeof options.baseUrl !== "string") {
    throw new MockReplayConfigError(`"baseUrl" must be a string.`, "baseUrl");
  }

  assertOptionalFunction(options.onRecord, "onRecord");
  assertOptionalFunction(options.onReplay, "onReplay");
  assertOptionalFunction(options.onMiss, "onMiss");
  assertOptionalFunction(options.matchFn, "matchFn");

  const matching = normalizeMatchingConfig(options);
  const sequencing = normalizeSequencingConfig(options);
  const stateful = normalizeStatefulConfig(options);
  const sanitization = normalizeSanitizationConfig(options);

  return {
    mode,
    baseUrl: options.baseUrl,
    include: options.include,
    exclude: options.exclude,
    replayDelayMs,
    onRecord: options.onRecord,
    onReplay: options.onReplay,
    onMiss: options.onMiss,
    matchFn: options.matchFn,
    fixtures: options.fixtures,
    matching,
    sequencing,
    stateful,
    sanitization
  };
}
