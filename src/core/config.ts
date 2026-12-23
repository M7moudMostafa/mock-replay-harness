import { normalizeChaosConfig } from "./chaos/engine.js";
import { VALID_LOG_LEVELS } from "./logger.js";
import { formatUnknownValue, isPlainObject } from "./shared.js";
import {
  MockReplayConfigError,
  type CustomProtocolMatcher,
  type DevToolsOptions,
  type ExhaustionStrategy,
  type GraphQLQueryMatchMode,
  type LogLevel,
  type MatchingRule,
  type MockReplayEngineOptions,
  type MockReplayMode,
  type NormalizedDevToolsConfig,
  type NormalizedEngineConfig,
  type NormalizedLoggingConfig,
  type NormalizedMatchingConfig,
  type NormalizedProtocolsConfig,
  type NormalizedRealtimeConfig,
  type NormalizedSanitizationConfig,
  type NormalizedSequencingConfig,
  type NormalizedStatefulConfig,
  type NormalizedStrictConfig,
  type RealtimeTimingMode,
  type UrlPattern
} from "./types.js";

export const VALID_MODES: readonly MockReplayMode[] = Object.freeze([
  "record",
  "replay",
  "auto",
  "passthrough",
  "strict"
]);

export const VALID_EXHAUSTION_STRATEGIES: readonly ExhaustionStrategy[] = Object.freeze([
  "repeat-last",
  "cycle",
  "error",
  "fallback"
]);

export const VALID_GRAPHQL_QUERY_MATCH_MODES: readonly GraphQLQueryMatchMode[] = Object.freeze([
  "anonymous-only",
  "always",
  "never"
]);

export const VALID_REALTIME_TIMING_MODES: readonly RealtimeTimingMode[] = Object.freeze([
  "realtime",
  "accelerated",
  "instant"
]);

export const DEFAULT_IGNORE_QUERY_PARAMS: readonly string[] = Object.freeze(["_t", "timestamp"]);
export const DEFAULT_IGNORE_BODY_FIELDS: readonly string[] = Object.freeze(["timestamp", "_t"]);

export const DEFAULT_NONCE_QUERY_PARAMS: readonly string[] = Object.freeze([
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

export const DEFAULT_NONCE_BODY_FIELDS: readonly string[] = Object.freeze([
  "nonce",
  "_t",
  "_ts",
  "cacheBuster",
  "cache_buster"
]);

export const DEFAULT_TIMESTAMP_KEYS: readonly string[] = Object.freeze([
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

function assertBoolean(value: unknown, field: string): asserts value is boolean {
  if (typeof value !== "boolean") {
    throw new MockReplayConfigError(`"${field}" must be a boolean.`, field);
  }
}

function assertStringArray(value: unknown, field: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new MockReplayConfigError(`"${field}" must be an array of strings.`, field);
  }
}

function assertPatternList(value: unknown, field: string): asserts value is UrlPattern[] {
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

function assertOptionalFunction(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== "function") {
    throw new MockReplayConfigError(`"${field}" must be a function.`, field);
  }
}

function assertPlainObjectOrUndefined(value: unknown, field: string): void {
  if (value !== undefined && !isPlainObject(value)) {
    throw new MockReplayConfigError(`"${field}" must be a plain object.`, field);
  }
}

function assertRegexRuleArray(
  value: unknown,
  field: string,
  extraProp: "replacement" | "placeholder"
): void {
  if (!Array.isArray(value)) {
    throw new MockReplayConfigError(`"${field}" must be an array.`, field);
  }
  for (const item of value) {
    if (item instanceof RegExp) continue;
    if (
      isPlainObject(item) &&
      (item.pattern instanceof RegExp || typeof item.pattern === "string")
    ) {
      if (item[extraProp] !== undefined && typeof item[extraProp] !== "string") {
        throw new MockReplayConfigError(`"${field}[].${extraProp}" must be a string.`, field);
      }
      continue;
    }
    throw new MockReplayConfigError(
      `"${field}" items must be RegExp instances or { pattern: RegExp | string, ${extraProp}?: string } objects.`,
      field
    );
  }
}

function assertCustomMatchers(
  value: unknown,
  field: string
): asserts value is CustomProtocolMatcher[] {
  if (!Array.isArray(value)) {
    throw new MockReplayConfigError(`"${field}" must be an array.`, field);
  }
  for (let i = 0; i < value.length; i++) {
    const matcher: unknown = value[i];
    if (typeof matcher === "function") {
      continue;
    }
    if (!isPlainObject(matcher)) {
      throw new MockReplayConfigError(
        `"${field}[${i}]" must be a matcher object or function.`,
        field
      );
    }
    if (typeof matcher.name !== "string" || matcher.name.trim() === "") {
      throw new MockReplayConfigError(`"${field}[${i}].name" must be a non-empty string.`, field);
    }
    if (typeof matcher.detect !== "function" && typeof matcher.test !== "function") {
      throw new MockReplayConfigError(
        `"${field}[${i}]" must provide a detect(request) or test(request) function.`,
        field
      );
    }
    if (
      typeof matcher.buildSignature !== "function" &&
      typeof matcher.computeSignature !== "function" &&
      typeof matcher.normalize !== "function"
    ) {
      throw new MockReplayConfigError(
        `"${field}[${i}]" must provide buildSignature(), computeSignature(), or normalize().`,
        field
      );
    }
  }
}

function assertMatchingRules(value: unknown, field: string): asserts value is MatchingRule[] {
  if (!Array.isArray(value)) {
    throw new MockReplayConfigError(`"${field}" must be an array.`, field);
  }
  for (let i = 0; i < value.length; i++) {
    const rule: unknown = value[i];
    if (typeof rule === "function") continue;
    if (!isPlainObject(rule)) {
      throw new MockReplayConfigError(`"${field}[${i}]" must be a function or rule object.`, field);
    }
    if (rule.match !== undefined && typeof rule.match !== "function") {
      throw new MockReplayConfigError(`"${field}[${i}].match" must be a function.`, field);
    }
    if (rule.transform !== undefined && typeof rule.transform !== "function") {
      throw new MockReplayConfigError(`"${field}[${i}].transform" must be a function.`, field);
    }
    if (rule.signature !== undefined && typeof rule.signature !== "function") {
      throw new MockReplayConfigError(`"${field}[${i}].signature" must be a function.`, field);
    }
    if (rule.transform === undefined && rule.signature === undefined) {
      throw new MockReplayConfigError(
        `"${field}[${i}]" must provide a transform(req) or signature(req) function.`,
        field
      );
    }
  }
}

/**
 * Resolves a mode from explicit option, environment variables, or fallback default.
 * Throws MockReplayConfigError if an explicit, environment, or default mode is invalid.
 */
export function resolveMode(
  explicitMode?: string | null,
  defaultMode: MockReplayMode = "replay",
  env?: Record<string, string | undefined>
): MockReplayMode {
  const sourceEnv: Record<string, string | undefined> =
    env !== undefined ? env : typeof process !== "undefined" && process.env ? process.env : {};

  if (explicitMode !== undefined && explicitMode !== null && explicitMode !== "") {
    if (typeof explicitMode !== "string" || !VALID_MODES.includes(explicitMode as MockReplayMode)) {
      throw new MockReplayConfigError(
        `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${explicitMode}".`,
        "mode"
      );
    }
    return explicitMode as MockReplayMode;
  }

  const envMode = sourceEnv.MOCK_REPLAY_MODE || sourceEnv.VITE_MOCK_REPLAY_MODE;
  if (envMode !== undefined && envMode !== "") {
    if (!VALID_MODES.includes(envMode as MockReplayMode)) {
      throw new MockReplayConfigError(
        `Environment variable MOCK_REPLAY_MODE must be one of: ${VALID_MODES.join(", ")}. Received "${envMode}".`,
        "mode"
      );
    }
    return envMode as MockReplayMode;
  }

  if (!VALID_MODES.includes(defaultMode)) {
    throw new MockReplayConfigError(
      `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${defaultMode}".`,
      "mode"
    );
  }
  return defaultMode;
}

/**
 * Normalizes and validates matching configuration, supporting v1 top-level keys,
 * v2 nested `matching` object, and v3 custom matchers/rules.
 */
export function normalizeMatchingConfig(
  options: MockReplayEngineOptions = {}
): NormalizedMatchingConfig {
  assertPlainObjectOrUndefined(options.matching, "matching");

  const m = options.matching ?? {};
  const exact = m.exact ?? m.exactMatch ?? options.exactMatch ?? false;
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
  assertRegexRuleArray(ignorePatterns, "matching.ignorePatterns", "placeholder");

  const customMatchers = m.customMatchers ?? options.customMatchers ?? [];
  assertCustomMatchers(customMatchers, "matching.customMatchers");

  const rules = m.rules ?? m.matchingRules ?? options.matchingRules ?? [];
  assertMatchingRules(rules, "matching.rules");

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
    customMatchers: [...customMatchers],
    rules: [...rules],
    baseUrl: m.baseUrl ?? options.baseUrl
  };
}

/**
 * Normalizes and validates protocol configuration (REST, JSON-RPC 2.0, GraphQL, custom).
 */
export function normalizeProtocolsConfig(
  options: MockReplayEngineOptions = {}
): NormalizedProtocolsConfig {
  assertPlainObjectOrUndefined(options.protocols, "protocols");
  const p = options.protocols ?? {};

  // REST
  let restCfg = { enabled: true };
  if (p.rest !== undefined) {
    if (typeof p.rest === "boolean") {
      restCfg = { enabled: p.rest };
    } else if (isPlainObject(p.rest)) {
      const enabled = p.rest.enabled ?? true;
      assertBoolean(enabled, "protocols.rest.enabled");
      restCfg = { enabled };
    } else {
      throw new MockReplayConfigError(
        `"protocols.rest" must be a boolean or plain object.`,
        "protocols.rest"
      );
    }
  }

  // JSON-RPC 2.0 (accept jsonRpc or jsonrpc alias)
  const rawJsonRpc = p.jsonRpc !== undefined ? p.jsonRpc : p.jsonrpc;
  let jsonRpcCfg: NormalizedProtocolsConfig["jsonRpc"] = {
    enabled: true,
    ignoreId: true,
    syncResponseId: true,
    resolveBatchFromIndividual: true,
    endpoints: undefined
  };
  if (rawJsonRpc !== undefined) {
    if (typeof rawJsonRpc === "boolean") {
      jsonRpcCfg.enabled = rawJsonRpc;
    } else if (isPlainObject(rawJsonRpc)) {
      const enabled = rawJsonRpc.enabled ?? true;
      assertBoolean(enabled, "protocols.jsonRpc.enabled");

      const ignoreId =
        rawJsonRpc.ignoreId !== undefined
          ? rawJsonRpc.ignoreId
          : rawJsonRpc.matchId !== undefined
            ? !rawJsonRpc.matchId
            : true;
      assertBoolean(ignoreId, "protocols.jsonRpc.ignoreId");

      const syncResponseId = rawJsonRpc.syncResponseId ?? true;
      assertBoolean(syncResponseId, "protocols.jsonRpc.syncResponseId");

      const resolveBatchFromIndividual = rawJsonRpc.resolveBatchFromIndividual ?? true;
      assertBoolean(resolveBatchFromIndividual, "protocols.jsonRpc.resolveBatchFromIndividual");

      if (rawJsonRpc.endpoints !== undefined) {
        assertPatternList(rawJsonRpc.endpoints, "protocols.jsonRpc.endpoints");
      }

      jsonRpcCfg = {
        enabled,
        ignoreId,
        syncResponseId,
        resolveBatchFromIndividual,
        endpoints: rawJsonRpc.endpoints ? [...rawJsonRpc.endpoints] : undefined
      };
    } else {
      throw new MockReplayConfigError(
        `"protocols.jsonRpc" must be a boolean or plain object.`,
        "protocols.jsonRpc"
      );
    }
  }

  // GraphQL (accept graphql or graphQL alias)
  const rawGraphql = p.graphql !== undefined ? p.graphql : p.graphQL;
  let graphqlCfg: NormalizedProtocolsConfig["graphql"] = {
    enabled: true,
    matchQuery: "anonymous-only",
    ignoreFormatting: true,
    resolveBatchFromIndividual: true,
    endpoints: undefined
  };
  if (rawGraphql !== undefined) {
    if (typeof rawGraphql === "boolean") {
      graphqlCfg.enabled = rawGraphql;
    } else if (isPlainObject(rawGraphql)) {
      const enabled = rawGraphql.enabled ?? true;
      assertBoolean(enabled, "protocols.graphql.enabled");

      const matchQuery = (rawGraphql.matchQuery ?? "anonymous-only") as GraphQLQueryMatchMode;
      if (!VALID_GRAPHQL_QUERY_MATCH_MODES.includes(matchQuery)) {
        throw new MockReplayConfigError(
          `"protocols.graphql.matchQuery" must be one of: ${VALID_GRAPHQL_QUERY_MATCH_MODES.join(", ")}.`,
          "protocols.graphql.matchQuery"
        );
      }

      const ignoreFormatting = rawGraphql.ignoreFormatting ?? true;
      assertBoolean(ignoreFormatting, "protocols.graphql.ignoreFormatting");

      const resolveBatchFromIndividual = rawGraphql.resolveBatchFromIndividual ?? true;
      assertBoolean(resolveBatchFromIndividual, "protocols.graphql.resolveBatchFromIndividual");

      if (rawGraphql.endpoints !== undefined) {
        assertPatternList(rawGraphql.endpoints, "protocols.graphql.endpoints");
      }

      graphqlCfg = {
        enabled,
        matchQuery,
        ignoreFormatting,
        resolveBatchFromIndividual,
        endpoints: rawGraphql.endpoints ? [...rawGraphql.endpoints] : undefined
      };
    } else {
      throw new MockReplayConfigError(
        `"protocols.graphql" must be a boolean or plain object.`,
        "protocols.graphql"
      );
    }
  }

  const custom = p.custom ?? [];
  assertCustomMatchers(custom, "protocols.custom");

  // Validate unknown protocol keys clearly so typos give helpful errors
  const knownProtocolKeys = new Set(["rest", "jsonRpc", "jsonrpc", "graphql", "graphQL", "custom"]);
  for (const key of Object.keys(p)) {
    if (!knownProtocolKeys.has(key)) {
      throw new MockReplayConfigError(
        `Unsupported protocol "${key}". Supported protocols are: rest, jsonRpc, graphql, custom.`,
        `protocols.${key}`
      );
    }
  }

  return {
    rest: restCfg,
    jsonRpc: jsonRpcCfg,
    graphql: graphqlCfg,
    custom: [...custom]
  };
}

/**
 * Normalizes and validates real-time (WebSocket & SSE) configuration.
 */
export function normalizeRealtimeConfig(
  options: MockReplayEngineOptions = {}
): NormalizedRealtimeConfig {
  if (options.realtime !== undefined && typeof options.realtime !== "boolean") {
    assertPlainObjectOrUndefined(options.realtime, "realtime");
  }

  const r =
    typeof options.realtime === "boolean"
      ? { enabled: options.realtime }
      : (options.realtime ?? {});

  const enabled = r.enabled ?? true;
  assertBoolean(enabled, "realtime.enabled");

  let timing: RealtimeTimingMode | undefined = r.timing;
  let speed: number | undefined = r.speed;

  if (timing !== undefined && !VALID_REALTIME_TIMING_MODES.includes(timing)) {
    throw new MockReplayConfigError(
      `"realtime.timing" must be one of: ${VALID_REALTIME_TIMING_MODES.join(", ")}.`,
      "realtime.timing"
    );
  }

  if (speed !== undefined) {
    if (speed === Infinity || speed === 0) {
      if (timing === undefined) timing = "instant";
      speed = speed === 0 ? 1 : Infinity;
    } else if (typeof speed !== "number" || Number.isNaN(speed) || speed < 0) {
      throw new MockReplayConfigError(
        `"realtime.speed" must be a positive number (or 0 / Infinity for instant).`,
        "realtime.speed"
      );
    }
  }

  if (timing === undefined) {
    timing = speed !== undefined && speed !== 1 ? "accelerated" : "realtime";
  }
  if (speed === undefined) {
    speed = timing === "instant" ? Infinity : timing === "accelerated" ? 2 : 1;
  }

  const maxDelayMs = r.maxDelayMs ?? null;
  if (
    maxDelayMs !== null &&
    (typeof maxDelayMs !== "number" || Number.isNaN(maxDelayMs) || maxDelayMs < 0)
  ) {
    throw new MockReplayConfigError(
      `"realtime.maxDelayMs" must be a non-negative number or null.`,
      "realtime.maxDelayMs"
    );
  }

  // WebSocket sub-config
  const rawWs = r.websocket !== undefined ? r.websocket : r.webSocket;
  let wsCfg: NormalizedRealtimeConfig["websocket"] = {
    enabled,
    include: undefined,
    exclude: undefined,
    excludeProtocols: [],
    recordBinary: true,
    syncOutgoing: false
  };
  if (rawWs !== undefined) {
    if (typeof rawWs === "boolean") {
      wsCfg.enabled = enabled && rawWs;
    } else if (isPlainObject(rawWs)) {
      const wsEnabled = rawWs.enabled ?? true;
      assertBoolean(wsEnabled, "realtime.websocket.enabled");
      const recordBinary = rawWs.recordBinary ?? true;
      assertBoolean(recordBinary, "realtime.websocket.recordBinary");
      const syncOutgoing = rawWs.syncOutgoing ?? false;
      assertBoolean(syncOutgoing, "realtime.websocket.syncOutgoing");
      if (rawWs.include !== undefined) {
        assertPatternList(rawWs.include, "realtime.websocket.include");
      }
      if (rawWs.exclude !== undefined) {
        assertPatternList(rawWs.exclude, "realtime.websocket.exclude");
      }
      if (rawWs.excludeProtocols !== undefined) {
        assertStringArray(rawWs.excludeProtocols, "realtime.websocket.excludeProtocols");
      }
      wsCfg = {
        enabled: enabled && wsEnabled,
        include: rawWs.include ? [...rawWs.include] : undefined,
        exclude: rawWs.exclude ? [...rawWs.exclude] : undefined,
        excludeProtocols: rawWs.excludeProtocols ? [...rawWs.excludeProtocols] : [],
        recordBinary,
        syncOutgoing
      };
    } else {
      throw new MockReplayConfigError(
        `"realtime.websocket" must be a boolean or plain object.`,
        "realtime.websocket"
      );
    }
  }

  // SSE sub-config
  const rawSse = r.sse;
  let sseCfg: NormalizedRealtimeConfig["sse"] = {
    enabled,
    include: undefined,
    exclude: undefined,
    recordReconnects: true
  };
  if (rawSse !== undefined) {
    if (typeof rawSse === "boolean") {
      sseCfg.enabled = enabled && rawSse;
    } else if (isPlainObject(rawSse)) {
      const sseEnabled = rawSse.enabled ?? true;
      assertBoolean(sseEnabled, "realtime.sse.enabled");
      const recordReconnects = rawSse.recordReconnects ?? true;
      assertBoolean(recordReconnects, "realtime.sse.recordReconnects");
      if (rawSse.include !== undefined) {
        assertPatternList(rawSse.include, "realtime.sse.include");
      }
      if (rawSse.exclude !== undefined) {
        assertPatternList(rawSse.exclude, "realtime.sse.exclude");
      }
      sseCfg = {
        enabled: enabled && sseEnabled,
        include: rawSse.include ? [...rawSse.include] : undefined,
        exclude: rawSse.exclude ? [...rawSse.exclude] : undefined,
        recordReconnects
      };
    } else {
      throw new MockReplayConfigError(
        `"realtime.sse" must be a boolean or plain object.`,
        "realtime.sse"
      );
    }
  }

  assertOptionalFunction(r.onRecord, "realtime.onRecord");
  assertOptionalFunction(r.onReplay, "realtime.onReplay");
  assertOptionalFunction(r.onMiss, "realtime.onMiss");

  return {
    enabled,
    timing,
    speed,
    maxDelayMs,
    websocket: wsCfg,
    sse: sseCfg,
    onRecord: r.onRecord,
    onReplay: r.onReplay,
    onMiss: r.onMiss
  };
}

/**
 * Normalizes and validates developer logging configuration.
 */
export function normalizeLoggingConfig(
  options: MockReplayEngineOptions = {}
): NormalizedLoggingConfig {
  if (options.logging !== undefined && typeof options.logging !== "boolean") {
    assertPlainObjectOrUndefined(options.logging, "logging");
  }

  const raw =
    typeof options.logging === "boolean" ? { enabled: options.logging } : (options.logging ?? {});

  const silent = options.silent ?? false;
  assertBoolean(silent, "silent");

  const enabled = silent ? false : (raw.enabled ?? options.verbose === true);
  assertBoolean(enabled, "logging.enabled");

  const level: LogLevel = raw.level ?? (options.verbose === true ? "debug" : "info");
  if (!VALID_LOG_LEVELS.includes(level)) {
    throw new MockReplayConfigError(
      `"logging.level" must be one of: ${VALID_LOG_LEVELS.join(", ")}.`,
      "logging.level"
    );
  }

  assertOptionalFunction(raw.writer, "logging.writer");

  return {
    enabled,
    level,
    writer: raw.writer
  };
}

/**
 * Normalizes and validates sequencing configuration.
 */
export function normalizeSequencingConfig(
  options: MockReplayEngineOptions = {}
): NormalizedSequencingConfig {
  assertPlainObjectOrUndefined(options.sequencing, "sequencing");
  const s = options.sequencing ?? {};

  const enabled = s.enabled ?? true;
  assertBoolean(enabled, "sequencing.enabled");

  const onExhausted: ExhaustionStrategy = s.onExhausted ?? "repeat-last";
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
export function normalizeStatefulConfig(
  options: MockReplayEngineOptions = {}
): NormalizedStatefulConfig {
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
  if (
    sessionHeader !== null &&
    (typeof sessionHeader !== "string" || sessionHeader.trim() === "")
  ) {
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
  if (
    scenarioHeader !== null &&
    (typeof scenarioHeader !== "string" || scenarioHeader.trim() === "")
  ) {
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
export function normalizeSanitizationConfig(
  options: MockReplayEngineOptions = {}
): NormalizedSanitizationConfig {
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

  const replaceDefaults =
    san.replaceDefaults ?? (options.redactKeys !== undefined && san.fields === undefined);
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
  assertRegexRuleArray(patterns, "sanitization.patterns", "replacement");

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
 * Normalizes and validates strict mode configuration.
 */
export function normalizeStrictConfig(
  options: MockReplayEngineOptions = {},
  resolvedMode?: MockReplayMode
): NormalizedStrictConfig {
  if (options.strict !== undefined && typeof options.strict !== "boolean") {
    assertPlainObjectOrUndefined(options.strict, "strict");
  }

  const raw =
    typeof options.strict === "boolean"
      ? { enabled: options.strict }
      : isPlainObject(options.strict)
        ? (options.strict as MockReplayEngineOptions["strict"] & Record<string, unknown>)
        : undefined;

  const enabled = raw ? (raw.enabled ?? true) : resolvedMode === "strict";
  assertBoolean(enabled, "strict.enabled");

  const failOnMissing = raw?.failOnMissing ?? true;
  assertBoolean(failOnMissing, "strict.failOnMissing");

  const failOnSequenceExhausted = raw?.failOnSequenceExhausted ?? true;
  assertBoolean(failOnSequenceExhausted, "strict.failOnSequenceExhausted");

  const failOnRealtimeMiss = raw?.failOnRealtimeMiss ?? true;
  assertBoolean(failOnRealtimeMiss, "strict.failOnRealtimeMiss");

  const blockPassthrough = raw?.blockPassthrough ?? false;
  assertBoolean(blockPassthrough, "strict.blockPassthrough");

  const failOnUnusedFixtures = raw?.failOnUnusedFixtures ?? false;
  assertBoolean(failOnUnusedFixtures, "strict.failOnUnusedFixtures");

  const validateResponses = raw?.validateResponses ?? true;
  assertBoolean(validateResponses, "strict.validateResponses");

  const throwOnRealtimeMiss = raw?.throwOnRealtimeMiss ?? true;
  assertBoolean(throwOnRealtimeMiss, "strict.throwOnRealtimeMiss");

  assertOptionalFunction(raw?.validateMatch, "strict.validateMatch");
  const validateMatch =
    raw && typeof raw.validateMatch === "function"
      ? (raw.validateMatch as NormalizedStrictConfig["validateMatch"])
      : undefined;

  return {
    enabled,
    failOnMissing,
    failOnSequenceExhausted,
    failOnRealtimeMiss,
    blockPassthrough,
    failOnUnusedFixtures,
    validateResponses,
    throwOnRealtimeMiss,
    validateMatch
  };
}

/**
 * Normalizes and validates DevTools configuration.
 */
export function normalizeDevToolsConfig(
  options: MockReplayEngineOptions = {}
): NormalizedDevToolsConfig {
  const raw = options.devtools;
  if (raw !== undefined && typeof raw !== "boolean" && !isPlainObject(raw)) {
    throw new MockReplayConfigError(`"devtools" must be a boolean or plain object.`, "devtools");
  }

  const obj: DevToolsOptions =
    typeof raw === "boolean" ? { enabled: raw } : isPlainObject(raw) ? raw : {};

  const enabled = obj.enabled ?? false;
  assertBoolean(enabled, "devtools.enabled");

  const maxActivityEntries = obj.maxActivityEntries ?? 500;
  if (
    typeof maxActivityEntries !== "number" ||
    !Number.isInteger(maxActivityEntries) ||
    maxActivityEntries <= 0
  ) {
    throw new MockReplayConfigError(
      `"devtools.maxActivityEntries" must be a positive integer.`,
      "devtools.maxActivityEntries"
    );
  }

  const allowPersistentSaves = obj.allowPersistentSaves ?? false;
  assertBoolean(allowPersistentSaves, "devtools.allowPersistentSaves");

  const authToken = obj.authToken;
  if (authToken !== undefined && typeof authToken !== "string") {
    throw new MockReplayConfigError(`"devtools.authToken" must be a string.`, "devtools.authToken");
  }

  return {
    enabled,
    maxActivityEntries,
    allowPersistentSaves,
    ...(authToken !== undefined ? { authToken } : {})
  };
}

/**
 * Normalizes and validates the full engine configuration.
 */
export function normalizeConfig(options: MockReplayEngineOptions = {}): NormalizedEngineConfig {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new MockReplayConfigError("Options must be a plain object.");
  }

  const strictRequested =
    options.strict === true || (isPlainObject(options.strict) && options.strict.enabled !== false);
  const mode = options.mode ?? (strictRequested ? "strict" : "replay");
  if (typeof mode !== "string" || !VALID_MODES.includes(mode)) {
    throw new MockReplayConfigError(
      `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${formatUnknownValue(mode)}".`,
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

  if (options.fixturesDir !== undefined && typeof options.fixturesDir !== "string") {
    throw new MockReplayConfigError(`"fixturesDir" must be a string.`, "fixturesDir");
  }

  if (options.fixtureFile !== undefined && typeof options.fixtureFile !== "string") {
    throw new MockReplayConfigError(`"fixtureFile" must be a string.`, "fixtureFile");
  }

  assertOptionalFunction(options.onRecord, "onRecord");
  assertOptionalFunction(options.onReplay, "onReplay");
  assertOptionalFunction(options.onMiss, "onMiss");
  assertOptionalFunction(options.onStrictViolation, "onStrictViolation");
  assertOptionalFunction(options.matchFn, "matchFn");

  const matching = normalizeMatchingConfig(options);
  const protocols = normalizeProtocolsConfig(options);
  const realtime = normalizeRealtimeConfig(options);
  const logging = normalizeLoggingConfig(options);
  const strict = normalizeStrictConfig(options, mode);
  const rawSequencing = normalizeSequencingConfig(options);
  const sequencing: NormalizedSequencingConfig =
    mode === "strict" &&
    strict.failOnSequenceExhausted &&
    options.sequencing?.onExhausted === undefined
      ? { ...rawSequencing, onExhausted: "error" }
      : rawSequencing;
  const stateful = normalizeStatefulConfig(options);
  const sanitization = normalizeSanitizationConfig(options);
  const chaos = normalizeChaosConfig(options);
  const devtools = normalizeDevToolsConfig(options);

  return {
    mode,
    baseUrl: options.baseUrl,
    fixturesDir: options.fixturesDir,
    fixtureFile: options.fixtureFile,
    include: options.include,
    exclude: options.exclude,
    replayDelayMs,
    onRecord: options.onRecord,
    onReplay: options.onReplay,
    onMiss: options.onMiss,
    onStrictViolation: options.onStrictViolation,
    matchFn: options.matchFn,
    fixtures: options.fixtures,
    realtimeSessions: options.realtimeSessions,
    matching,
    protocols,
    realtime,
    logging,
    sequencing,
    stateful,
    sanitization,
    strict,
    chaos,
    devtools
  };
}
