import {
  MockReplayEngine,
  type FindMatchOptions,
  type GetFixturesOptions
} from "../core/engine.js";
import type { RealtimeFilterOptions } from "../core/realtime/manager.js";
import type { ReplaySessionOptions } from "../core/session.js";
import type {
  AssertStrictOptions,
  ChaosScenario,
  ChaosScenarioInput,
  ChaosStats,
  CustomProtocolMatcher,
  DetectedProtocolMatch,
  EngineStats,
  FixtureEntry,
  FixtureFileSchema,
  FixturesInput,
  InstallHarnessOptions,
  MissDiagnostics,
  MockReplayMode,
  NetworkProfileConfig,
  NetworkProfileName,
  NormalizedNetworkProfile,
  ProtocolMatcher,
  ProtocolName,
  RealtimeConnectionHandle,
  RealtimeSessionRecord,
  RealtimeSessionsInput,
  RealtimeStats,
  ReplaySessionHandle,
  RequestInput,
  SessionHistoryEntry,
  StrictViolation,
  UnusedFixturesOptions
} from "../core/types.js";
import { installDevToolsBridge, type BrowserDevToolsBridgeHandle } from "./devtools.js";
import { getGlobalTarget } from "./events.js";
import { installFetchHarness } from "./fetch.js";
import { installSSEHarness } from "./sse.js";
import { installWebSocketHarness } from "./websocket.js";
import { installXHRHarness } from "./xhr.js";

export interface BrowserHarnessController {
  readonly engine: MockReplayEngine;
  uninstall(): void;
  getMode(): MockReplayMode;
  setMode(mode: MockReplayMode): void;
  getFixtures(opts?: GetFixturesOptions): FixtureEntry[];
  getFixtureSequence(sig: string, opts?: FindMatchOptions): FixtureEntry[];
  hasFixture(input: RequestInput, opts?: FindMatchOptions): boolean;
  loadFixtures(fixtures?: FixturesInput | null): void;
  exportFixtures(): FixtureFileSchema;
  clearFixtures(): void;
  getStats(): EngineStats;
  resetStats(): void;
  // v2 stateful replay & sequencing controls
  createSession(sessionId?: string, opts?: ReplaySessionOptions): ReplaySessionHandle;
  getSession(sessionId?: string): ReplaySessionHandle | null;
  getActiveSession(): ReplaySessionHandle;
  getActiveSessionId(): string;
  setActiveSession(sessionId: string): ReplaySessionHandle;
  getScenario(): string;
  setScenario(scenario: string): void;
  listScenarios(): string[];
  listSessions(): string[];
  resetSession(sessionId?: string): boolean;
  resetSequence(signature?: string, sessionId?: string): boolean;
  resetAllSessions(): void;
  deleteSession(sessionId: string): boolean;
  getSessionHistory(sessionId?: string): SessionHistoryEntry[];
  // v3 multi-protocol & diagnostics controls
  registerProtocol(matcher: CustomProtocolMatcher): ProtocolMatcher;
  listProtocols(): ProtocolName[];
  detectProtocol(input: RequestInput): DetectedProtocolMatch;
  explainMiss(input: RequestInput, opts?: FindMatchOptions): MissDiagnostics;
  // v4 real-time (WebSocket & SSE) controls
  loadRealtimeSessions(sessions?: RealtimeSessionsInput | null): void;
  getRealtimeSessions(opts?: RealtimeFilterOptions): RealtimeSessionRecord[];
  clearRealtimeSessions(): void;
  getActiveConnections(): RealtimeConnectionHandle[];
  stopAllRealtime(): void;
  resetRealtime(): void;
  setReplaySpeed(speed: number): void;
  getRealtimeStats(): RealtimeStats;
  // v4.1.2 strict mode controls
  isStrictMode(): boolean;
  getStrictViolations(): StrictViolation[];
  clearStrictViolations(): void;
  getUnusedFixtures(opts?: UnusedFixturesOptions): FixtureEntry[];
  assertStrict(opts?: AssertStrictOptions): void;
  // v4.2.0 Chaos Engineering & DevTools controls
  readonly devtoolsBridge: BrowserDevToolsBridgeHandle | null;
  enableChaos(): void;
  disableChaos(): void;
  isChaosEnabled(): boolean;
  setNetworkProfile(profile: NetworkProfileName | NetworkProfileConfig): NormalizedNetworkProfile;
  getNetworkProfile(): NormalizedNetworkProfile;
  addChaosScenario(input: ChaosScenarioInput): ChaosScenario;
  removeChaosScenario(idOrName: string): boolean;
  listChaosScenarios(): ChaosScenario[];
  activateChaosScenario(idOrName: string): boolean;
  deactivateChaosScenario(idOrName: string): boolean;
  setChaosSeed(seed: number | string | null): void;
  resetChaos(): void;
  getChaosStats(): ChaosStats;
}

/**
 * Installs Mock & Replay Harness interceptors for Fetch, XMLHttpRequest,
 * WebSocket, and EventSource (SSE).
 */
export function installHarness(
  options: MockReplayEngine | InstallHarnessOptions = {}
): BrowserHarnessController {
  const isEngine = options instanceof MockReplayEngine;
  const engine = isEngine ? options : new MockReplayEngine(options);
  const harnessOpts = isEngine ? {} : options;
  const cleanups: Array<() => void> = [];

  const shouldInstallFetch = harnessOpts.interceptFetch ?? true;
  const shouldInstallXHR = harnessOpts.interceptXHR ?? true;
  const shouldInstallWebSocket =
    harnessOpts.interceptWebSocket ?? engine.realtimeConfig.websocket.enabled;
  const shouldInstallSSE = harnessOpts.interceptSSE ?? engine.realtimeConfig.sse.enabled;

  const target = getGlobalTarget();

  if (shouldInstallFetch && typeof target.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (shouldInstallXHR && typeof target.XMLHttpRequest === "function") {
    cleanups.push(installXHRHarness(engine));
  }

  if (shouldInstallWebSocket && typeof target.WebSocket === "function") {
    cleanups.push(installWebSocketHarness(engine));
  }

  if (shouldInstallSSE && typeof target.EventSource === "function") {
    cleanups.push(installSSEHarness(engine));
  }

  let devtoolsBridge: BrowserDevToolsBridgeHandle | null = null;
  if (engine.devtoolsConfig.enabled) {
    devtoolsBridge = installDevToolsBridge(engine, {
      allowPersistentSaves: engine.devtoolsConfig.allowPersistentSaves,
      authToken: engine.devtoolsConfig.authToken
    });
    cleanups.push(() => {
      devtoolsBridge?.uninstall();
    });
  }

  let uninstalled = false;

  return {
    engine,
    devtoolsBridge,
    uninstall(): void {
      if (uninstalled) return;
      uninstalled = true;
      engine.stopAllRealtime();
      for (const fn of cleanups) {
        fn();
      }
    },
    getMode: () => engine.getMode(),
    setMode: (mode) => engine.setMode(mode),
    getFixtures: (opts) => engine.getFixtures(opts),
    getFixtureSequence: (sig, opts) => engine.getFixtureSequence(sig, opts),
    hasFixture: (input, opts) => engine.hasFixture(input, opts),
    loadFixtures: (fixtures) => engine.loadFixtures(fixtures),
    exportFixtures: () => engine.exportFixtures(),
    clearFixtures: () => engine.clearFixtures(),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats(),
    // v2 stateful replay & sequencing controls
    createSession: (sessionId, opts) => engine.createSession(sessionId, opts),
    getSession: (sessionId) => engine.getSession(sessionId),
    getActiveSession: () => engine.getActiveSession(),
    getActiveSessionId: () => engine.getActiveSessionId(),
    setActiveSession: (sessionId) => engine.setActiveSession(sessionId),
    getScenario: () => engine.getScenario(),
    setScenario: (scenario) => engine.setScenario(scenario),
    listScenarios: () => engine.listScenarios(),
    listSessions: () => engine.listSessions(),
    resetSession: (sessionId) => engine.resetSession(sessionId),
    resetSequence: (signature, sessionId) => engine.resetSequence(signature, sessionId),
    resetAllSessions: () => engine.resetAllSessions(),
    deleteSession: (sessionId) => engine.deleteSession(sessionId),
    getSessionHistory: (sessionId) => engine.getSessionHistory(sessionId),
    // v3 multi-protocol & diagnostics controls
    registerProtocol: (matcher) => engine.registerProtocol(matcher),
    listProtocols: () => engine.listProtocols(),
    detectProtocol: (input) => engine.detectProtocol(input),
    explainMiss: (input, opts) => engine.explainMiss(input, opts),
    // v4 real-time (WebSocket & SSE) controls
    loadRealtimeSessions: (sessions) => engine.loadRealtimeSessions(sessions),
    getRealtimeSessions: (opts) => engine.getRealtimeSessions(opts),
    clearRealtimeSessions: () => engine.clearRealtimeSessions(),
    getActiveConnections: () => engine.getActiveConnections(),
    stopAllRealtime: () => engine.stopAllRealtime(),
    resetRealtime: () => engine.resetRealtime(),
    setReplaySpeed: (speed) => engine.setReplaySpeed(speed),
    getRealtimeStats: () => engine.getRealtimeStats(),
    // v4.1.2 strict mode controls
    isStrictMode: () => engine.isStrictMode(),
    getStrictViolations: () => engine.getStrictViolations(),
    clearStrictViolations: () => engine.clearStrictViolations(),
    getUnusedFixtures: (opts) => engine.getUnusedFixtures(opts),
    assertStrict: (opts) => engine.assertStrict(opts),
    // v4.2.0 Chaos Engineering controls
    enableChaos: () => engine.enableChaos(),
    disableChaos: () => engine.disableChaos(),
    isChaosEnabled: () => engine.isChaosEnabled(),
    setNetworkProfile: (profile) => engine.setNetworkProfile(profile),
    getNetworkProfile: () => engine.getNetworkProfile(),
    addChaosScenario: (input) => engine.addChaosScenario(input),
    removeChaosScenario: (idOrName) => engine.removeChaosScenario(idOrName),
    listChaosScenarios: () => engine.listChaosScenarios(),
    activateChaosScenario: (idOrName) => engine.activateChaosScenario(idOrName),
    deactivateChaosScenario: (idOrName) => engine.deactivateChaosScenario(idOrName),
    setChaosSeed: (seed) => engine.setChaosSeed(seed),
    resetChaos: () => engine.resetChaos(),
    getChaosStats: () => engine.getChaosStats()
  };
}

export {
  installDevToolsBridge,
  type BrowserDevToolsBridgeHandle,
  type BrowserDevToolsBridgeOptions
} from "./devtools.js";
export { installFetchHarness } from "./fetch.js";
export { installSSEHarness } from "./sse.js";
export { installWebSocketHarness } from "./websocket.js";
export { installXHRHarness } from "./xhr.js";

// Re-export browser-safe core utilities & types
export {
  MockReplayEngine,
  type FindMatchOptions,
  type GetFixturesOptions,
  type RecordOptions
} from "../core/engine.js";
export {
  VALID_LOG_LEVELS,
  createLogger,
  formatRequestLabel,
  formatStartupBanner
} from "../core/logger.js";
export {
  buildRequestSignature,
  createRequestMatcher,
  normalizeRequest,
  normalizeUrl,
  shouldInterceptUrl,
  type MatcherOptionsInput
} from "../core/matcher.js";
export {
  adaptJsonRpcResponse,
  canonicalizeGraphQLQuery,
  createGraphQLProtocolMatcher,
  createJsonRpcProtocolMatcher,
  createProtocolRegistry,
  createRestProtocolMatcher,
  detectGraphQLRequest,
  detectJsonRpcRequest,
  isJsonRpcRequestObject,
  parseGraphQLDocument,
  type CreateProtocolRegistryOptions,
  type GraphQLDetectionResult,
  type GraphQLOperationDef,
  type GraphQLToken,
  type JsonRpcDetectionResult,
  type JsonRpcRequestObject,
  type ParsedGraphQLDocument,
  type ParsedGraphQLOperation
} from "../core/protocols/index.js";
export {
  RealtimeScheduler,
  RealtimeSessionManager,
  buildRealtimeSignature,
  createSSEParser,
  decodeBase64ToBytes,
  deserializeWebSocketPayload,
  encodeBytesToBase64,
  formatSSEEvent,
  isBinaryPayload,
  serializeWebSocketPayload,
  type BuildRealtimeSignatureOptions,
  type RealtimeFilterOptions,
  type RealtimeFindMatchOptions,
  type RealtimeMatchResult,
  type RealtimeSessionManagerOptions
} from "../core/realtime/index.js";
export {
  DEFAULT_REDACT_KEYS,
  DEFAULT_SENSITIVE_FIELDS,
  DEFAULT_SENSITIVE_HEADERS,
  REDACTED_PLACEHOLDER,
  createSanitizer,
  normalizeHeaders,
  sanitizeValue,
  type CreateSanitizerOptions
} from "../core/sanitizer.js";
export { scrubObject } from "../core/scrubber.js";
export {
  ReplaySession,
  SessionManager,
  type ReplaySessionOptions,
  type SequenceResolution,
  type SessionManagerOptions
} from "../core/session.js";
export { cloneDeep, isPlainObject, parseJsonPath, parseStructuredBody } from "../core/shared.js";
export {
  buildMissStrictViolation,
  buildPassthroughBlockedViolation,
  buildRealtimeMissStrictViolation,
  buildUnusedFixtureViolation,
  classifyMissViolationKind,
  createStrictViolation,
  getFixtureIdentityKey,
  validateFixtureResponse
} from "../core/strict.js";
export {
  ChaosEngine,
  DEFAULT_HTTP_ERROR_STATUS_TEXT,
  NETWORK_PROFILES,
  NETWORK_PROFILE_NAMES,
  SeededRandom,
  VALID_CHAOS_FAULT_TYPES,
  VALID_MALFORMED_TYPES,
  VALID_NETWORK_FAILURE_TYPES,
  applyMalformedRealtimeEvent,
  applyMalformedResponse,
  computeSimulatedDelayMs,
  estimatePayloadBytes,
  hashSeed,
  normalizeChaosConfig,
  resolveNetworkProfile,
  type ChaosHttpDecision,
  type ChaosRealtimeDecision
} from "../core/chaos/index.js";
export {
  ActivityMonitor,
  DEVTOOLS_ACTIONS,
  DEVTOOLS_CHANNEL,
  DEVTOOLS_PROTOCOL_VERSION,
  LiveOverrideStore,
  compareJsonValues,
  compareRequests,
  compareResponses,
  createDevToolsController,
  isDevToolsMessage,
  validateDevToolsRequest,
  type ActivityFilterOptions,
  type ActivityListener,
  type DevToolsAction,
  type DevToolsController,
  type DevToolsControllerOptions,
  type DevToolsEventMessage,
  type DevToolsEventName,
  type DevToolsRecordingItem,
  type DevToolsRequestMessage,
  type DevToolsResponseMessage,
  type DevToolsStatusSnapshot,
  type DevToolsStoreAdapter,
  type ResponseOverridePatch
} from "../core/devtools/index.js";
export {
  MockReplayChaosError,
  MockReplayConfigError,
  MockReplayFixtureError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  isFixtureEntry,
  isFixtureFileSchema,
  isRealtimeSessionRecord
} from "../core/types.js";
export type {
  ActivityEvent,
  ActivityEventKind,
  AssertStrictOptions,
  BuiltInProtocolName,
  ChaosErrorDetails,
  ChaosEvent,
  ChaosFaultType,
  ChaosHttpErrorConfig,
  ChaosLatencyConfig,
  ChaosMalformedConfig,
  ChaosOptions,
  ChaosScenario,
  ChaosScenarioInput,
  ChaosStats,
  CompiledRegexRule,
  CustomProtocolMatcher,
  CustomProtocolMatcherFn,
  CustomProtocolMatcherObject,
  DetectedProtocolMatch,
  DevToolsOptions,
  DiffEntry,
  DiffReport,
  EngineStats,
  ExhaustionStrategy,
  FallbackResponseInput,
  FallbackResponseProvider,
  FixtureEntry,
  FixtureErrorDetails,
  FixtureFileSchema,
  FixturesInput,
  GraphQLProtocolOptions,
  GraphQLQueryMatchMode,
  HeadersInput,
  HitNotificationMeta,
  InstallHarnessOptions,
  JsonPathDescendToken,
  JsonPathIndexToken,
  JsonPathKeyToken,
  JsonPathToken,
  JsonPathWildcardToken,
  JsonRpcProtocolOptions,
  LiveResponseOverride,
  LogLevel,
  LogWriter,
  Logger,
  LoggingOptions,
  MalformedResponseType,
  MatchResult,
  MatchingOptions,
  MatchingPattern,
  MatchingPatternRule,
  MatchingRule,
  MatchingRuleFn,
  MatchingRuleObject,
  MissCandidate,
  MissDiagnostics,
  MissErrorDetails,
  MissNotificationMeta,
  MockReplayEngineOptions,
  MockReplayMode,
  NetworkFailureType,
  NetworkProfileConfig,
  NetworkProfileName,
  NormalizedChaosConfig,
  NormalizedDevToolsConfig,
  NormalizedEngineConfig,
  NormalizedLoggingConfig,
  NormalizedMatchingConfig,
  NormalizedNetworkProfile,
  NormalizedProtocolsConfig,
  NormalizedRealtimeConfig,
  NormalizedRequest,
  NormalizedSanitizationConfig,
  NormalizedSequencingConfig,
  NormalizedStatefulConfig,
  NormalizedStrictConfig,
  PassthroughNotificationMeta,
  ProtocolDetectionResult,
  ProtocolMatcher,
  ProtocolMetadata,
  ProtocolName,
  ProtocolRegistry,
  ProtocolsOptions,
  RealtimeConnectionHandle,
  RealtimeEvent,
  RealtimeEventType,
  RealtimeKind,
  RealtimeOptions,
  RealtimeSchedulerOptions,
  RealtimeSessionInput,
  RealtimeSessionMetadata,
  RealtimeSessionRecord,
  RealtimeSessionsInput,
  RealtimeStats,
  RealtimeTimingMode,
  RecordedRequest,
  RecordedResponse,
  ReplaySessionHandle,
  RequestInput,
  RequestLabelInfo,
  RequestMatcher,
  ResponseInput,
  RestProtocolOptions,
  SSEEventMessage,
  SSEFormatInput,
  SSEParser,
  SSERealtimeOptions,
  SanitizationOptions,
  SanitizationPattern,
  SanitizationPatternRule,
  Sanitizer,
  SchedulerState,
  SchedulerStatus,
  SequenceExhaustedErrorDetails,
  SequencingOptions,
  SerializedWebSocketPayload,
  SessionHistoryEntry,
  SessionStats,
  StartupBannerDetails,
  StatefulOptions,
  StrictModeOptions,
  StrictResponseCheckResult,
  StrictViolation,
  StrictViolationInput,
  StrictViolationKind,
  UnusedFixturesOptions,
  UrlPattern,
  WebSocketRealtimeOptions
} from "../core/types.js";
export {
  VALID_MODES,
  normalizeConfig,
  normalizeDevToolsConfig,
  normalizeStrictConfig,
  resolveMode
} from "../core/config.js";
export {
  MockReplayAssertionError,
  assertAllFixturesUsed,
  assertNoMisses,
  assertNoStrictViolations,
  assertNotRequested,
  assertRealtimeReplayed,
  assertRequestCount,
  assertRequested,
  assertStrict,
  extractEngine,
  formatTestSummary,
  getInteractions,
  getTestSummary,
  matchesInteraction,
  mockReplayMatchers,
  registerMockReplayMatchers,
  type EngineLikeTarget,
  type ExpectLike,
  type ExpectMatcherFn,
  type ExpectMatcherResult,
  type MockReplayCustomMatchers,
  type RequestAssertionFilter,
  type RequestAssertionMatcher,
  type RequestCountAssertionOptions,
  type TestHarnessSummary
} from "../testing/assertions.js";
export {
  hashTestIdentifier,
  isCIEnvironment,
  resolveTestMode,
  slugifyTestSegment,
  type ResolveTestModeOptions
} from "../testing/ci.js";
