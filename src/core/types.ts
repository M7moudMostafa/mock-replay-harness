/**
 * Core TypeScript types, interfaces, type guards, and custom error classes
 * for Mock & Replay Harness.
 */

// ---------------------------------------------------------------------------
// Core Enumerations & Primitives
// ---------------------------------------------------------------------------

export type MockReplayMode = "record" | "replay" | "auto" | "passthrough" | "strict";
export type LogLevel = "silent" | "error" | "warn" | "info" | "debug";
export type ExhaustionStrategy = "repeat-last" | "cycle" | "error" | "fallback";
export type GraphQLQueryMatchMode = "anonymous-only" | "always" | "never";
export type RealtimeTimingMode = "realtime" | "accelerated" | "instant";
export type RealtimeKind = "websocket" | "sse";
export type BuiltInProtocolName = "rest" | "json-rpc" | "graphql";
export type ProtocolName = BuiltInProtocolName | (string & {});

export type UrlPattern = string | RegExp;

export type HeadersInput =
  | Headers
  | ReadonlyArray<readonly [string, string]>
  | Record<string, string | ReadonlyArray<string> | number | boolean | undefined | null>
  | null
  | undefined;

export interface JsonPathKeyToken {
  type: "key";
  value: string;
}

export interface JsonPathIndexToken {
  type: "index";
  value: number;
}

export interface JsonPathWildcardToken {
  type: "wildcard";
}

export interface JsonPathDescendToken {
  type: "descend";
}

export type JsonPathToken =
  JsonPathKeyToken | JsonPathIndexToken | JsonPathWildcardToken | JsonPathDescendToken;

export interface CompiledRegexRule {
  regex: RegExp;
  value: string;
}

// ---------------------------------------------------------------------------
// Request, Response & Fixture Data Structures
// ---------------------------------------------------------------------------

export interface RequestInput {
  method?: string;
  url: string;
  headers?: HeadersInput;
  body?: unknown;
}

export interface NormalizedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  protocol?: ProtocolName;
  [key: string]: unknown;
}

export interface RecordedRequest<TBody = unknown> {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: TBody;
}

export interface RecordedResponse<TBody = unknown> {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  body: TBody;
  contentType?: string;
}

export interface ResponseInput<TBody = unknown> {
  status: number;
  statusText?: string;
  headers?: HeadersInput;
  body: TBody;
  contentType?: string;
}

export interface ProtocolMetadata {
  protocol: ProtocolName;
  isBatch?: boolean;
  rpcMethod?: string;
  methods?: string[];
  batchSize?: number;
  notification?: boolean;
  operationType?: string;
  operationName?: string | null;
  anonymous?: boolean;
  operations?: Array<{ operationType: string; operationName: string | null }>;
  method?: string;
  url?: string;
  [key: string]: unknown;
}

export interface FixtureEntry<TReqBody = unknown, TResBody = unknown> {
  signature: string;
  recordedAt: string;
  protocol?: ProtocolName;
  protocolMeta?: ProtocolMetadata;
  durationMs?: number;
  sequenceIndex?: number;
  order?: number;
  sessionId?: string;
  scenario?: string;
  seeded?: boolean;
  fallback?: boolean;
  synthesizedBatch?: boolean;
  request: RecordedRequest<TReqBody>;
  response: RecordedResponse<TResBody>;
}

export interface FixtureFileSchema {
  schemaVersion: number;
  updatedAt: string;
  fixtures: FixtureEntry[];
  realtimeSessions?: RealtimeSessionRecord[];
}

export type FixturesInput =
  FixtureEntry[] | { fixtures: FixtureEntry[]; realtimeSessions?: RealtimeSessionRecord[] };

// ---------------------------------------------------------------------------
// Real-Time (WebSocket & SSE) Types
// ---------------------------------------------------------------------------

export type RealtimeEventType =
  "open" | "send" | "message" | "event" | "error" | "close" | "reconnect";

export interface RealtimeEvent {
  seq?: number;
  offsetMs?: number;
  type: RealtimeEventType | (string & {});
  direction?: "incoming" | "outgoing";
  dataType?: "text" | "binary";
  data?: string;
  encoding?: string;
  byteLength?: number;
  mimeType?: string;
  omitted?: boolean;
  protocol?: string;
  extensions?: string;
  code?: number;
  reason?: string;
  wasClean?: boolean;
  initiator?: "client" | "server";
  message?: string;
  eventType?: string;
  lastEventId?: string;
  readyState?: number;
  attempt?: number;
}

export interface SerializedWebSocketPayload {
  dataType: "text" | "binary";
  data: string;
  encoding?: "base64";
  byteLength?: number;
  mimeType?: string;
}

export interface RealtimeSessionMetadata {
  protocols?: string[];
  negotiatedProtocol?: string;
  extensions?: string;
  withCredentials?: boolean;
  reconnectCount?: number;
  lastEventId?: string;
  eventCount?: number;
  [key: string]: unknown;
}

export interface RealtimeSessionRecord {
  id: string;
  kind: RealtimeKind;
  signature: string;
  url: string;
  recordedAt?: string;
  durationMs?: number;
  sequenceIndex?: number;
  sessionId?: string;
  scenario?: string;
  metadata?: RealtimeSessionMetadata;
  events: RealtimeEvent[];
}

export interface RealtimeSessionInput {
  id?: string;
  kind: RealtimeKind | "ws" | "eventsource";
  signature?: string;
  url: string;
  recordedAt?: string;
  durationMs?: number;
  sequenceIndex?: number;
  sessionId?: string;
  scenario?: string;
  metadata?: RealtimeSessionMetadata;
  events?: RealtimeEvent[];
}

export type RealtimeSessionsInput =
  RealtimeSessionRecord[] | { realtimeSessions: RealtimeSessionRecord[] };

export type SchedulerStatus =
  "idle" | "running" | "paused" | "waiting-outgoing" | "completed" | "stopped";

export interface SchedulerState {
  status: SchedulerStatus;
  currentIndex: number;
  total: number;
  timing: RealtimeTimingMode;
  speed: number;
  activeTimers: number;
}

export interface RealtimeSchedulerOptions {
  timing?: RealtimeTimingMode;
  speed?: number;
  maxDelayMs?: number | null;
  syncOutgoing?: boolean;
  isOutgoingEvent?: (event: RealtimeEvent) => boolean;
  onEvent?: (event: RealtimeEvent, index: number) => void;
  onComplete?: () => void;
}

export interface RealtimeConnectionHandle {
  kind: RealtimeKind;
  url: string;
  mode: "record" | "replay" | "miss";
  socket?: unknown;
  source?: unknown;
  scheduler?: {
    pause(): void;
    resume(): void;
    step(): RealtimeEvent | null;
    advanceBy(ms: number): RealtimeEvent[];
    setSpeed(speed: number): void;
    stop(): void;
    reset(): void;
    getState(): SchedulerState;
  };
  flush?: () => Promise<RealtimeSessionRecord>;
  stop(): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeStats {
  wsRecorded: number;
  wsReplayed: number;
  wsMisses: number;
  sseRecorded: number;
  sseReplayed: number;
  sseMisses: number;
  activeConnections: number;
}

export interface SSEEventMessage {
  type: string;
  data: string;
  lastEventId: string;
  retry?: number;
}

export interface SSEFormatInput {
  event?: string;
  type?: string;
  id?: string;
  lastEventId?: string;
  data?: unknown;
  retry?: number;
}

export interface SSEParser {
  feed(chunk: string): void;
  flush(): void;
  getLastEventId(): string;
  getRetry(): number | undefined;
  reset(): void;
}

// ---------------------------------------------------------------------------
// Diagnostics, Matching & Protocol Types
// ---------------------------------------------------------------------------

export interface MissCandidate {
  signature: string;
  protocol: ProtocolName;
  label: string;
  reasons: string[];
}

export interface MissDiagnostics {
  protocol: ProtocolName;
  label: string;
  signature: string;
  normalizedRequest?: NormalizedRequest;
  closestMatches: MissCandidate[];
  hint: string;
}

export interface MatchResult<TResBody = unknown> {
  signature: string;
  protocol: ProtocolName;
  label: string;
  entry: FixtureEntry<unknown, TResBody> | null;
  sessionId: string;
  scenario: string;
  sequenceIndex: number;
  occurrence: number;
  exhausted: boolean;
  fallback: boolean;
  total: number;
  diagnostics: MissDiagnostics | null;
}

export interface MatchingPatternRule {
  pattern: RegExp | string;
  placeholder?: string;
}

export type MatchingPattern = RegExp | MatchingPatternRule;

export interface SanitizationPatternRule {
  pattern: RegExp | string;
  replacement?: string;
}

export type SanitizationPattern = RegExp | SanitizationPatternRule;

export type MatchingRuleFn = (
  request: RequestInput,
  config: NormalizedMatchingConfig
) => string | RequestInput | void | null | undefined;

export interface MatchingRuleObject {
  match?: (request: RequestInput, config: NormalizedMatchingConfig) => boolean;
  transform?: (request: RequestInput, config: NormalizedMatchingConfig) => RequestInput;
  signature?: (request: RequestInput, config: NormalizedMatchingConfig) => string;
}

export type MatchingRule = MatchingRuleFn | MatchingRuleObject;

export interface ProtocolDetectionResult {
  matched: boolean;
  signature?: string;
  [key: string]: unknown;
}

export type CustomProtocolMatcherFn = (
  request: RequestInput,
  config: NormalizedMatchingConfig
) => string | false | null | undefined;

export interface CustomProtocolMatcherObject {
  name: string;
  detect?: (
    request: RequestInput,
    config: NormalizedMatchingConfig
  ) => boolean | ProtocolDetectionResult;
  test?: (
    request: RequestInput,
    config: NormalizedMatchingConfig
  ) => boolean | ProtocolDetectionResult;
  normalize?: (request: RequestInput, config: NormalizedMatchingConfig) => NormalizedRequest;
  buildSignature?: (
    request: RequestInput,
    config: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ) => string;
  computeSignature?: (
    request: RequestInput,
    config: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ) => string;
  adaptResponse?: (
    entry: FixtureEntry,
    rawInput: RequestInput,
    meta?: { sessionId?: string; scenario?: string; sequenceIndex?: number }
  ) => FixtureEntry;
  resolveBatchFallback?: (
    rawInput: RequestInput,
    resolveSingle: (
      subInput: RequestInput
    ) => { entry: { response: RecordedResponse } | null } | null
  ) => RecordedResponse | null;
  formatLabel?: (
    request: RequestInput,
    config: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ) => string;
  getMetadata?: (
    request: RequestInput,
    config: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ) => Record<string, unknown>;
  explainDiff?: (
    incomingInput: RequestInput,
    candidateEntry: FixtureEntry,
    config: NormalizedMatchingConfig
  ) => string[];
}

export type CustomProtocolMatcher = CustomProtocolMatcherFn | CustomProtocolMatcherObject;

export interface ProtocolMatcher {
  name: ProtocolName;
  detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolDetectionResult;
  normalize(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): NormalizedRequest;
  buildSignature(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ): string;
  adaptResponse?: (
    entry: FixtureEntry,
    rawInput: RequestInput,
    meta?: { sessionId?: string; scenario?: string; sequenceIndex?: number }
  ) => FixtureEntry;
  resolveBatchFallback?: (
    rawInput: RequestInput,
    resolveSingle: (
      subInput: RequestInput
    ) => { entry: { response: RecordedResponse } | null } | null
  ) => RecordedResponse | null;
  formatLabel(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ): string;
  getMetadata(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig,
    detection?: ProtocolDetectionResult
  ): ProtocolMetadata;
  explainDiff(
    incomingInput: RequestInput,
    candidateEntry: FixtureEntry,
    matchingCfg?: NormalizedMatchingConfig
  ): string[];
}

export interface DetectedProtocolMatch {
  matcher: ProtocolMatcher;
  protocol: ProtocolName;
  detection: ProtocolDetectionResult;
  request: RequestInput;
  signatureOverride: string | null;
}

export interface ProtocolRegistry {
  config: NormalizedProtocolsConfig;
  register(matcher: CustomProtocolMatcher): ProtocolMatcher;
  listProtocols(): ProtocolName[];
  detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): DetectedProtocolMatch;
  computeSignature(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string;
  formatLabel(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string;
  getMetadata(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolMetadata;
  explainMiss(
    input: RequestInput,
    candidates?: FixtureEntry[],
    matchingCfg?: NormalizedMatchingConfig,
    context?: { sessionId?: string; scenario?: string }
  ): MissDiagnostics;
}

export interface RequestMatcher {
  config: NormalizedMatchingConfig;
  protocols: NormalizedProtocolsConfig;
  registry: ProtocolRegistry;
  registerProtocol(matcher: CustomProtocolMatcher): ProtocolMatcher;
  listProtocols(): ProtocolName[];
  detectProtocol(input: RequestInput): DetectedProtocolMatch;
  formatLabel(input: RequestInput): string;
  getMetadata(input: RequestInput): ProtocolMetadata;
  normalizeUrl(url: string): string;
  normalizeRequest(input: RequestInput): NormalizedRequest;
  computeSignature(input: RequestInput): string;
  explainMiss(
    input: RequestInput,
    candidates?: FixtureEntry[],
    context?: { sessionId?: string; scenario?: string }
  ): MissDiagnostics;
}

// ---------------------------------------------------------------------------
// Configuration Interfaces
// ---------------------------------------------------------------------------

export interface MatchingOptions {
  exact?: boolean;
  exactMatch?: boolean;
  ignoreQueryParams?: string[];
  ignoreBodyFields?: string[];
  ignoreFields?: string[];
  ignoreHeaders?: string[];
  matchHeaders?: string[] | "all";
  ignorePaths?: string[];
  ignoreUuids?: boolean;
  ignoreTimestamps?: boolean;
  ignoreNonces?: boolean;
  normalizeTrailingSlash?: boolean;
  ignorePatterns?: MatchingPattern[];
  customMatchers?: CustomProtocolMatcher[];
  rules?: MatchingRule[];
  matchingRules?: MatchingRule[];
  baseUrl?: string;
  extraIgnoreQueryParams?: string[];
}

export interface NormalizedMatchingConfig {
  exact: boolean;
  ignoreQueryParams: string[];
  ignoreBodyFields: string[];
  ignoreHeaders: string[];
  matchHeaders: string[] | "all";
  ignorePaths: string[];
  ignoreUuids: boolean;
  ignoreTimestamps: boolean;
  ignoreNonces: boolean;
  normalizeTrailingSlash: boolean;
  ignorePatterns: MatchingPattern[];
  customMatchers: CustomProtocolMatcher[];
  rules: MatchingRule[];
  baseUrl?: string;
}

export interface RestProtocolOptions {
  enabled?: boolean;
}

export interface JsonRpcProtocolOptions {
  enabled?: boolean;
  ignoreId?: boolean;
  matchId?: boolean;
  syncResponseId?: boolean;
  resolveBatchFromIndividual?: boolean;
  endpoints?: UrlPattern[];
  baseUrl?: string;
}

export interface GraphQLProtocolOptions {
  enabled?: boolean;
  matchQuery?: GraphQLQueryMatchMode;
  ignoreFormatting?: boolean;
  resolveBatchFromIndividual?: boolean;
  endpoints?: UrlPattern[];
  baseUrl?: string;
}

export interface ProtocolsOptions {
  rest?: boolean | RestProtocolOptions;
  jsonRpc?: boolean | JsonRpcProtocolOptions;
  jsonrpc?: boolean | JsonRpcProtocolOptions;
  graphql?: boolean | GraphQLProtocolOptions;
  graphQL?: boolean | GraphQLProtocolOptions;
  custom?: CustomProtocolMatcher[];
}

export interface NormalizedProtocolsConfig {
  rest: { enabled: boolean };
  jsonRpc: {
    enabled: boolean;
    ignoreId: boolean;
    syncResponseId: boolean;
    resolveBatchFromIndividual: boolean;
    endpoints?: UrlPattern[];
  };
  graphql: {
    enabled: boolean;
    matchQuery: GraphQLQueryMatchMode;
    ignoreFormatting: boolean;
    resolveBatchFromIndividual: boolean;
    endpoints?: UrlPattern[];
  };
  custom: CustomProtocolMatcher[];
}

export interface WebSocketRealtimeOptions {
  enabled?: boolean;
  include?: UrlPattern[];
  exclude?: UrlPattern[];
  excludeProtocols?: string[];
  recordBinary?: boolean;
  syncOutgoing?: boolean;
}

export interface SSERealtimeOptions {
  enabled?: boolean;
  include?: UrlPattern[];
  exclude?: UrlPattern[];
  recordReconnects?: boolean;
}

export interface RealtimeOptions {
  enabled?: boolean;
  timing?: RealtimeTimingMode;
  speed?: number;
  maxDelayMs?: number | null;
  websocket?: boolean | WebSocketRealtimeOptions;
  webSocket?: boolean | WebSocketRealtimeOptions;
  sse?: boolean | SSERealtimeOptions;
  onRecord?: (session: RealtimeSessionRecord) => void | Promise<void>;
  onReplay?: (
    session: RealtimeSessionRecord,
    meta: { sessionId: string; scenario: string; sequenceIndex: number }
  ) => void;
  onMiss?: (
    signature: string,
    info: { kind: RealtimeKind; url: string; protocols?: string[] }
  ) => void;
}

export interface NormalizedRealtimeConfig {
  enabled: boolean;
  timing: RealtimeTimingMode;
  speed: number;
  maxDelayMs: number | null;
  websocket: {
    enabled: boolean;
    include?: UrlPattern[];
    exclude?: UrlPattern[];
    excludeProtocols: string[];
    recordBinary: boolean;
    syncOutgoing: boolean;
  };
  sse: {
    enabled: boolean;
    include?: UrlPattern[];
    exclude?: UrlPattern[];
    recordReconnects: boolean;
  };
  onRecord?: (session: RealtimeSessionRecord) => void | Promise<void>;
  onReplay?: (
    session: RealtimeSessionRecord,
    meta: { sessionId: string; scenario: string; sequenceIndex: number }
  ) => void;
  onMiss?: (
    signature: string,
    info: { kind: RealtimeKind; url: string; protocols?: string[] }
  ) => void;
}

export type LogWriter = (level: LogLevel, message: string) => void;

export interface LoggingOptions {
  enabled?: boolean;
  level?: LogLevel;
  writer?: LogWriter;
}

export interface NormalizedLoggingConfig {
  enabled: boolean;
  level: LogLevel;
  writer?: LogWriter;
}

export interface RequestLabelInfo {
  label?: string;
  protocol?: ProtocolName | RealtimeKind;
  method?: string;
  url?: string;
  rpcMethod?: string;
  operationName?: string | null;
}

export interface StartupBannerDetails {
  mode?: string;
  fixturesLocation?: string;
  fixtureFile?: string;
  fixtureCount?: number;
  realtimeCount?: number;
  protocols?: string[];
}

export interface Logger {
  readonly enabled: boolean;
  readonly level: LogLevel;
  banner(details?: StartupBannerDetails): void;
  replay(labelOrInfo: string | RequestLabelInfo): void;
  record(labelOrInfo: string | RequestLabelInfo): void;
  passthrough(labelOrInfo: string | RequestLabelInfo): void;
  miss(labelOrInfo: string | RequestLabelInfo, hint?: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}

export interface FallbackResponseInput {
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: unknown;
  contentType?: string;
}

export type FallbackResponseProvider =
  | FallbackResponseInput
  | ((
      request: RequestInput,
      context: { sessionId: string; signature: string; occurrence: number; total: number }
    ) => FallbackResponseInput | null | undefined);

export interface SequencingOptions {
  enabled?: boolean;
  onExhausted?: ExhaustionStrategy;
  fallbackResponse?: FallbackResponseProvider | null;
}

export interface NormalizedSequencingConfig {
  enabled: boolean;
  onExhausted: ExhaustionStrategy;
  fallbackResponse: FallbackResponseProvider | null;
}

export interface StatefulOptions {
  enabled?: boolean;
  isolateSessions?: boolean;
  recordHistory?: boolean;
  defaultSessionId?: string;
  sessionHeader?: string | null;
  scenario?: string;
  scenarioHeader?: string | null;
}

export interface NormalizedStatefulConfig {
  enabled: boolean;
  isolateSessions: boolean;
  recordHistory: boolean;
  defaultSessionId: string;
  sessionHeader: string | null;
  scenario: string;
  scenarioHeader: string | null;
}

export interface SanitizationOptions {
  enabled?: boolean;
  replacement?: string;
  replaceDefaults?: boolean;
  fields?: string[];
  headers?: string[];
  paths?: string[];
  patterns?: SanitizationPattern[];
  detectBuiltInPatterns?: boolean;
  sanitizeHeaders?: boolean;
  sanitizeBodies?: boolean;
  sanitizeUrlQueryParams?: boolean;
  sanitizeJsonStrings?: boolean;
}

export interface NormalizedSanitizationConfig {
  enabled: boolean;
  replacement: string;
  replaceDefaults: boolean;
  fields: string[];
  headers: string[];
  paths: string[];
  patterns: SanitizationPattern[];
  detectBuiltInPatterns: boolean;
  sanitizeHeaders: boolean;
  sanitizeBodies: boolean;
  sanitizeUrlQueryParams: boolean;
  sanitizeJsonStrings: boolean;
}

export interface Sanitizer {
  config: NormalizedSanitizationConfig;
  sanitizeString(str: string): string;
  sanitizeHeaders(headers?: HeadersInput): Record<string, string>;
  sanitizeBody<T = unknown>(body: T): T;
  sanitizeUrl(url: string): string;
  sanitizeFixture<TReq = unknown, TRes = unknown>(
    entry: FixtureEntry<TReq, TRes>
  ): FixtureEntry<TReq, TRes>;
  sanitizeRealtimeSession(session: RealtimeSessionRecord): RealtimeSessionRecord;
}

export interface HitNotificationMeta {
  sessionId?: string;
  sequenceIndex?: number;
  occurrence?: number;
  exhausted?: boolean;
  fallback?: boolean;
  protocol?: ProtocolName;
  label?: string;
  method?: string;
  url?: string;
}

export interface MissNotificationMeta {
  sessionId?: string;
  occurrence?: number;
  exhausted?: boolean;
  total?: number;
  protocol?: ProtocolName;
  label?: string;
  diagnostics?: MissDiagnostics | null;
}

export interface PassthroughNotificationMeta {
  sessionId?: string;
  method?: string;
  url?: string;
  protocol?: ProtocolName | RealtimeKind;
  label?: string;
}

export interface MockReplayEngineOptions {
  mode?: MockReplayMode;
  baseUrl?: string;
  fixturesDir?: string;
  fixtureFile?: string;
  include?: UrlPattern[];
  exclude?: UrlPattern[];
  replayDelayMs?: number;
  fixtures?: FixturesInput;
  realtimeSessions?: RealtimeSessionsInput;
  onRecord?: (entry: FixtureEntry) => void | Promise<void>;
  onReplay?: (entry: FixtureEntry, meta: HitNotificationMeta) => void;
  onMiss?: (signature: string, request: RequestInput, meta: MissNotificationMeta) => void;
  onStrictViolation?: (violation: StrictViolation) => void;
  matchFn?: (input: RequestInput) => string;
  matching?: MatchingOptions;
  protocols?: ProtocolsOptions;
  realtime?: boolean | RealtimeOptions;
  logging?: boolean | LoggingOptions;
  sequencing?: SequencingOptions;
  stateful?: StatefulOptions;
  sanitization?: SanitizationOptions;
  strict?: boolean | StrictModeOptions;
  chaos?: boolean | ChaosOptions;
  devtools?: boolean | DevToolsOptions;
  silent?: boolean;
  verbose?: boolean;
  // Backward-compatible v1.x top-level shortcuts
  exactMatch?: boolean;
  ignoreQueryParams?: string[];
  ignoreFields?: string[];
  ignoreHeaders?: string[];
  matchHeaders?: string[] | "all";
  ignorePaths?: string[];
  redactKeys?: string[];
  sessionId?: string;
  scenario?: string;
  customMatchers?: CustomProtocolMatcher[];
  matchingRules?: MatchingRule[];
}

export interface NormalizedEngineConfig {
  mode: MockReplayMode;
  baseUrl?: string;
  fixturesDir?: string;
  fixtureFile?: string;
  include?: UrlPattern[];
  exclude?: UrlPattern[];
  replayDelayMs: number;
  onRecord?: (entry: FixtureEntry) => void | Promise<void>;
  onReplay?: (entry: FixtureEntry, meta: HitNotificationMeta) => void;
  onMiss?: (signature: string, request: RequestInput, meta: MissNotificationMeta) => void;
  onStrictViolation?: (violation: StrictViolation) => void;
  matchFn?: (input: RequestInput) => string;
  fixtures?: FixturesInput;
  realtimeSessions?: RealtimeSessionsInput;
  matching: NormalizedMatchingConfig;
  protocols: NormalizedProtocolsConfig;
  realtime: NormalizedRealtimeConfig;
  logging: NormalizedLoggingConfig;
  sequencing: NormalizedSequencingConfig;
  stateful: NormalizedStatefulConfig;
  sanitization: NormalizedSanitizationConfig;
  strict: NormalizedStrictConfig;
  chaos: NormalizedChaosConfig;
  devtools: NormalizedDevToolsConfig;
}

// ---------------------------------------------------------------------------
// Strict Mode Types
// ---------------------------------------------------------------------------

export type StrictViolationKind =
  | "missing-fixture"
  | "unexpected-request"
  | "sequence-exhausted"
  | "request-mismatch"
  | "response-mismatch"
  | "realtime-miss"
  | "passthrough-blocked"
  | "unused-fixture";

export interface StrictResponseCheckResult {
  valid: boolean;
  reason?: string;
  expected?: unknown;
  actual?: unknown;
}

export interface StrictModeOptions {
  enabled?: boolean;
  failOnMissing?: boolean;
  failOnSequenceExhausted?: boolean;
  failOnRealtimeMiss?: boolean;
  blockPassthrough?: boolean;
  failOnUnusedFixtures?: boolean;
  validateResponses?: boolean;
  throwOnRealtimeMiss?: boolean;
  validateMatch?: (
    request: RequestInput,
    entry: FixtureEntry
  ) => boolean | string | StrictResponseCheckResult | void;
}

export interface NormalizedStrictConfig {
  enabled: boolean;
  failOnMissing: boolean;
  failOnSequenceExhausted: boolean;
  failOnRealtimeMiss: boolean;
  blockPassthrough: boolean;
  failOnUnusedFixtures: boolean;
  validateResponses: boolean;
  throwOnRealtimeMiss: boolean;
  validateMatch?: (
    request: RequestInput,
    entry: FixtureEntry
  ) => boolean | string | StrictResponseCheckResult | void;
}

export interface StrictViolation {
  kind: StrictViolationKind;
  message: string;
  method?: string;
  url?: string;
  protocol?: ProtocolName | RealtimeKind;
  signature?: string;
  sessionId?: string;
  scenario?: string;
  diagnostics?: MissDiagnostics | null;
  expected?: unknown;
  actual?: unknown;
  hint?: string;
  timestamp: string;
}

export type StrictViolationInput = Omit<StrictViolation, "timestamp"> & {
  timestamp?: string;
};

export interface UnusedFixturesOptions {
  scenario?: string | null;
  sessionId?: string | null;
  allScenarios?: boolean;
}

export interface AssertStrictOptions {
  failOnUnusedFixtures?: boolean;
  scenario?: string | null;
}

// ---------------------------------------------------------------------------
// Chaos Engineering & Network Simulation Types (v4.2.0)
// ---------------------------------------------------------------------------

export type NetworkProfileName = "online" | "fast-4g" | "regular-4g" | "3g" | "slow-3g" | "offline";

export interface NetworkProfileConfig {
  name?: string;
  offline?: boolean;
  requestLatencyMs?: number;
  responseLatencyMs?: number;
  latencyMs?: number;
  jitterMs?: number;
  timeoutMs?: number | null;
  bandwidthBytesPerSec?: number | null;
  intermittentDropProbability?: number;
}

export interface NormalizedNetworkProfile {
  name: string;
  offline: boolean;
  requestLatencyMs: number;
  responseLatencyMs: number;
  jitterMs: number;
  timeoutMs: number | null;
  bandwidthBytesPerSec: number | null;
  intermittentDropProbability: number;
}

export type NetworkFailureType =
  | "disconnect"
  | "connection-reset"
  | "abort"
  | "timeout"
  | "intermittent"
  | "dns-failure"
  | "random-network";

export type MalformedResponseType =
  | "invalid-json"
  | "empty"
  | "truncated"
  | "missing-fields"
  | "wrong-types"
  | "unexpected-structure"
  | "invalid-headers"
  | "unexpected-content-type";

export type ChaosFaultType =
  "network-failure" | "http-error" | "malformed-response" | "latency" | "network-profile";

export interface ChaosHttpErrorConfig {
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: unknown;
  consecutiveFailures?: number;
  recoveryAfter?: number;
}

export interface ChaosMalformedConfig {
  type: MalformedResponseType;
  fields?: string[];
  truncateRatio?: number;
  truncateBytes?: number;
  contentType?: string;
  headers?: Record<string, string>;
  payload?: unknown;
  rawBody?: string;
}

export interface ChaosLatencyConfig {
  requestLatencyMs?: number;
  responseLatencyMs?: number;
  latencyMs?: number;
  jitterMs?: number;
  timeoutMs?: number | null;
  bandwidthBytesPerSec?: number | null;
}

export interface ChaosScenarioInput {
  id?: string;
  name: string;
  description?: string;
  enabled?: boolean;
  url?: UrlPattern | UrlPattern[];
  methods?: string[];
  protocols?: Array<ProtocolName | RealtimeKind>;
  type: ChaosFaultType;
  probability?: number;
  priority?: number;
  durationMs?: number | null;
  maxExecutions?: number | null;
  networkFailure?: NetworkFailureType;
  httpError?: ChaosHttpErrorConfig;
  malformed?: ChaosMalformedConfig;
  latency?: ChaosLatencyConfig;
  networkProfile?: NetworkProfileName | NetworkProfileConfig;
}

export interface ChaosScenario {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  url?: UrlPattern[];
  methods?: string[];
  protocols?: Array<ProtocolName | RealtimeKind>;
  type: ChaosFaultType;
  probability: number;
  priority: number;
  durationMs: number | null;
  maxExecutions: number | null;
  networkFailure?: NetworkFailureType;
  httpError?: ChaosHttpErrorConfig;
  malformed?: ChaosMalformedConfig;
  latency?: ChaosLatencyConfig;
  networkProfile?: NormalizedNetworkProfile;
  activatedAt?: number | null;
  executions: number;
}

export interface ChaosEvent {
  id: string;
  timestamp: string;
  kind: ChaosFaultType;
  scenarioId?: string;
  scenarioName?: string;
  protocol: ProtocolName | RealtimeKind;
  method?: string;
  url: string;
  detail: string;
  delayMs?: number;
  status?: number;
  failureType?: NetworkFailureType;
  malformedType?: MalformedResponseType;
}

export interface ChaosStats {
  enabled: boolean;
  seed: number | string | null;
  networkProfile: string;
  totalEvaluated: number;
  totalInjected: number;
  networkFailures: number;
  httpErrors: number;
  malformedResponses: number;
  latencyInjections: number;
  activeScenarios: number;
}

export interface ChaosOptions {
  enabled?: boolean;
  seed?: number | string | null;
  networkProfile?: NetworkProfileName | NetworkProfileConfig;
  scenarios?: ChaosScenarioInput[];
  onChaosEvent?: (event: ChaosEvent) => void;
}

export interface NormalizedChaosConfig {
  enabled: boolean;
  seed: number | string | null;
  networkProfile: NormalizedNetworkProfile;
  scenarios: ChaosScenarioInput[];
  onChaosEvent?: (event: ChaosEvent) => void;
}

// ---------------------------------------------------------------------------
// DevTools, Live Overrides, Diff Comparator & Activity Types (v4.2.0)
// ---------------------------------------------------------------------------

export interface DevToolsOptions {
  enabled?: boolean;
  maxActivityEntries?: number;
  allowPersistentSaves?: boolean;
  authToken?: string;
}

export interface NormalizedDevToolsConfig {
  enabled: boolean;
  maxActivityEntries: number;
  allowPersistentSaves: boolean;
  authToken?: string;
}

export type ActivityEventKind =
  | "replay"
  | "record"
  | "miss"
  | "passthrough"
  | "chaos"
  | "strict-violation"
  | "override"
  | "realtime"
  | "system";

export interface ActivityEvent {
  id: string;
  timestamp: string;
  kind: ActivityEventKind;
  protocol: ProtocolName | RealtimeKind;
  method?: string;
  url: string;
  status?: number | null;
  durationMs?: number;
  signature?: string;
  scenario?: string;
  chaosScenario?: string;
  faultType?: string;
  overridden?: boolean;
  error?: string;
  request?: RecordedRequest;
  response?: RecordedResponse;
}

export interface LiveResponseOverride {
  key: string;
  signature: string;
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: unknown;
  contentType?: string;
  updatedAt: string;
}

export interface DiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
}

export interface DiffReport {
  equal: boolean;
  summary: {
    added: number;
    removed: number;
    changed: number;
    total: number;
  };
  entries: DiffEntry[];
}

// ---------------------------------------------------------------------------
// Session, Engine, Store & Harness Controller Types
// ---------------------------------------------------------------------------

export interface SessionHistoryEntry {
  type: "replay" | "miss" | "record";
  sessionId: string;
  signature: string;
  method: string;
  url: string;
  status: number | null;
  sequenceIndex: number;
  occurrence: number;
  exhausted: boolean;
  fallback: boolean;
  timestamp: string;
}

export interface SessionStats {
  hits: number;
  misses: number;
  recorded: number;
  passthrough: number;
  exhausted: number;
}

export interface EngineStats {
  hits: number;
  misses: number;
  recorded: number;
  passthrough: number;
}

export interface ReplaySessionHandle {
  readonly id: string;
  findMatch<TResBody = unknown>(input: RequestInput): MatchResult<TResBody>;
  record(input: RequestInput, response: ResponseInput, durationMs?: number): Promise<FixtureEntry>;
  reset(): void;
  resetSequence(signature?: string): void;
  getOccurrenceCount(signature: string): number;
  getHistory(): SessionHistoryEntry[];
  getStats(): SessionStats;
  getState(): Record<string, unknown>;
  getState<T = unknown>(key: string): T | undefined;
  setState(key: string, value: unknown): void;
  deleteState(key: string): boolean;
}

export interface FixtureStoreOptions {
  fixturesDir?: string | null;
  onWarning?: (message: string) => void;
  onCorrupted?: "throw" | "warn";
}

export interface SeedFixtureOptions {
  status?: number;
  statusText?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
  contentType?: string;
  scenario?: string;
  sequenceIndex?: number;
  matching?: MatchingOptions;
  protocols?: ProtocolsOptions;
  sanitization?: SanitizationOptions;
}

export interface OpenApiImportOptions {
  scenario?: string;
  includeErrors?: boolean;
  matching?: MatchingOptions;
  sanitization?: SanitizationOptions;
}

export interface OpenApiSpec {
  openapi?: string;
  swagger?: string;
  basePath?: string;
  paths: Record<string, Record<string, unknown>>;
  components?: Record<string, unknown>;
  definitions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface InstallHarnessOptions extends MockReplayEngineOptions {
  interceptFetch?: boolean;
  interceptXHR?: boolean;
  interceptWebSocket?: boolean;
  interceptSSE?: boolean;
}

export interface ServerHarnessOptions extends MockReplayEngineOptions {
  interceptFetch?: boolean;
  interceptNodeHttp?: boolean;
  interceptWebSocket?: boolean;
  interceptSSE?: boolean;
  readOnly?: boolean;
}

export interface VitePluginOptions extends InstallHarnessOptions {
  enabled?: boolean;
  endpoint?: string;
  autoInstall?: boolean;
}

// ---------------------------------------------------------------------------
// Type Guards
// ---------------------------------------------------------------------------

/**
 * Checks whether an unknown value is a valid FixtureEntry.
 */
export function isFixtureEntry(value: unknown): value is FixtureEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.signature === "string" &&
    obj.request !== null &&
    typeof obj.request === "object" &&
    !Array.isArray(obj.request) &&
    obj.response !== null &&
    typeof obj.response === "object" &&
    !Array.isArray(obj.response)
  );
}

/**
 * Checks whether an unknown value is a valid FixtureFileSchema.
 */
export function isFixtureFileSchema(value: unknown): value is FixtureFileSchema {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return typeof obj.schemaVersion === "number" && Array.isArray(obj.fixtures);
}

/**
 * Checks whether an unknown value is a valid RealtimeSessionRecord.
 */
export function isRealtimeSessionRecord(value: unknown): value is RealtimeSessionRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.signature === "string" &&
    (obj.kind === "websocket" || obj.kind === "sse") &&
    typeof obj.url === "string" &&
    Array.isArray(obj.events)
  );
}

// ---------------------------------------------------------------------------
// Custom Error Classes
// ---------------------------------------------------------------------------

export interface MissErrorDetails {
  sessionId?: string;
  occurrence?: number;
  reason?: string;
  protocol?: ProtocolName;
  diagnostics?: MissDiagnostics | null;
}

export interface SequenceExhaustedErrorDetails extends MissErrorDetails {
  total?: number;
}

export interface FixtureErrorDetails {
  filePath?: string;
  cause?: unknown;
}

export interface ChaosErrorDetails {
  faultType: ChaosFaultType | NetworkFailureType;
  failureCode?: string;
  scenarioName?: string;
  url: string;
  method?: string;
  protocol?: ProtocolName | RealtimeKind;
  status?: number;
}

function formatDiagnosticsHint(diagnostics?: MissDiagnostics | null): string {
  if (!diagnostics) return "";
  const lines: string[] = [];
  if (diagnostics.protocol && diagnostics.protocol !== "rest") {
    lines.push(`Protocol: ${diagnostics.protocol}`);
  }
  if (diagnostics.label) {
    lines.push(`Request: ${diagnostics.label}`);
  }
  if (Array.isArray(diagnostics.closestMatches) && diagnostics.closestMatches.length > 0) {
    lines.push("Closest recorded fixtures:");
    for (const candidate of diagnostics.closestMatches.slice(0, 3)) {
      const reasons =
        Array.isArray(candidate.reasons) && candidate.reasons.length > 0
          ? candidate.reasons.join("; ")
          : "different request payload";
      lines.push(`  - ${candidate.label || candidate.signature}: ${reasons}`);
    }
  } else if (diagnostics.hint) {
    lines.push(`Hint: ${diagnostics.hint}`);
  }
  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

function formatExpectedActual(expected: unknown, actual: unknown): string {
  const parts: string[] = [];
  if (expected !== undefined) {
    const expStr = typeof expected === "string" ? expected : JSON.stringify(expected);
    parts.push(`Expected: ${expStr}`);
  }
  if (actual !== undefined) {
    const actStr = typeof actual === "string" ? actual : JSON.stringify(actual);
    parts.push(`Actual: ${actStr}`);
  }
  return parts.length > 0 ? `\n${parts.join("\n")}` : "";
}

function formatStrictErrorMessage(violations: readonly StrictViolation[]): string {
  if (violations.length === 1) {
    const v = violations[0];
    const metaParts: string[] = [];
    if (v.signature) metaParts.push(`signature: ${v.signature}`);
    if (v.protocol) metaParts.push(`protocol: ${v.protocol}`);
    if (v.sessionId) metaParts.push(`session: ${v.sessionId}`);
    if (v.scenario) metaParts.push(`scenario: ${v.scenario}`);
    const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
    const diffSuffix = formatExpectedActual(v.expected, v.actual);
    const diagSuffix = formatDiagnosticsHint(v.diagnostics);
    const hintSuffix = v.hint ? `\nHow to fix: ${v.hint}` : "";
    return `[Mock & Replay Harness] Strict mode violation (${v.kind}): ${v.message}${metaSuffix}${diffSuffix}${diagSuffix}${hintSuffix}`;
  }

  const lines = [
    `[Mock & Replay Harness] Strict mode failed with ${violations.length} violation(s):`
  ];
  for (let i = 0; i < violations.length; i++) {
    const v = violations[i];
    const hintSuffix = v.hint ? ` (${v.hint})` : "";
    lines.push(`  ${i + 1}. [${v.kind}] ${v.message}${hintSuffix}`);
  }
  return lines.join("\n");
}

export class MockReplayMissError extends Error {
  readonly code: string = "MOCK_REPLAY_MISS";
  readonly signature: string;
  readonly method: string;
  readonly url: string;
  readonly sessionId?: string;
  readonly occurrence?: number;
  readonly reason?: string;
  readonly protocol?: ProtocolName;
  readonly diagnostics?: MissDiagnostics | null;

  constructor(signature: string, method: string, url: string, details: MissErrorDetails = {}) {
    const reasonSuffix = details.reason ? ` — ${details.reason}` : "";
    const diagSuffix = formatDiagnosticsHint(details.diagnostics);
    super(
      `[Mock & Replay Harness] No recorded fixture found in replay mode for ${method} ${url} (signature: ${signature})${reasonSuffix}${diagSuffix}`
    );
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayMissError";
    this.signature = signature;
    this.method = method;
    this.url = url;
    if (details.sessionId !== undefined) {
      this.sessionId = details.sessionId;
    }
    if (details.occurrence !== undefined) {
      this.occurrence = details.occurrence;
    }
    if (details.reason !== undefined) {
      this.reason = details.reason;
    }
    if (details.protocol !== undefined) {
      this.protocol = details.protocol;
    }
    if (details.diagnostics !== undefined) {
      this.diagnostics = details.diagnostics;
    }
  }
}

export class MockReplaySequenceExhaustedError extends MockReplayMissError {
  override readonly code = "MOCK_REPLAY_SEQUENCE_EXHAUSTED";
  readonly total: number;

  constructor(
    signature: string,
    method: string,
    url: string,
    details: SequenceExhaustedErrorDetails = {}
  ) {
    const total = details.total ?? 0;
    const occurrence = details.occurrence ?? total + 1;
    super(signature, method, url, {
      ...details,
      occurrence,
      reason:
        details.reason ||
        `recorded sequence exhausted after ${total} response(s) (request #${occurrence})`
    });
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplaySequenceExhaustedError";
    this.total = total;
  }
}

export class MockReplayStrictError extends Error {
  readonly code = "MOCK_REPLAY_STRICT_ERROR";
  readonly kind: StrictViolationKind;
  readonly violations: StrictViolation[];
  readonly signature?: string;
  readonly method?: string;
  readonly url?: string;
  readonly protocol?: ProtocolName | RealtimeKind;
  readonly sessionId?: string;
  readonly scenario?: string;
  readonly diagnostics?: MissDiagnostics | null;
  readonly expected?: unknown;
  readonly actual?: unknown;

  constructor(violationOrList: StrictViolation | readonly StrictViolation[]) {
    const list: StrictViolation[] = Array.isArray(violationOrList)
      ? (violationOrList as readonly StrictViolation[]).map((item) => ({ ...item }))
      : [{ ...(violationOrList as StrictViolation) }];
    const primary: StrictViolation = list[0] ?? {
      kind: "unexpected-request",
      message: "Strict mode violation.",
      timestamp: new Date().toISOString()
    };
    const effectiveList: StrictViolation[] = list.length > 0 ? list : [primary];

    super(formatStrictErrorMessage(effectiveList));
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayStrictError";
    this.kind = primary.kind;
    this.violations = effectiveList;
    if (primary.signature !== undefined) this.signature = primary.signature;
    if (primary.method !== undefined) this.method = primary.method;
    if (primary.url !== undefined) this.url = primary.url;
    if (primary.protocol !== undefined) this.protocol = primary.protocol;
    if (primary.sessionId !== undefined) this.sessionId = primary.sessionId;
    if (primary.scenario !== undefined) this.scenario = primary.scenario;
    if (primary.diagnostics !== undefined) this.diagnostics = primary.diagnostics;
    if (primary.expected !== undefined) this.expected = primary.expected;
    if (primary.actual !== undefined) this.actual = primary.actual;
  }
}

export class MockReplayConfigError extends Error {
  readonly code = "MOCK_REPLAY_CONFIG_ERROR";
  readonly field?: string;

  constructor(message: string, field?: string) {
    super(`[Mock & Replay Harness] Invalid configuration: ${message}`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayConfigError";
    if (field !== undefined) {
      this.field = field;
    }
  }
}

export class MockReplayFixtureError extends Error {
  readonly code = "MOCK_REPLAY_FIXTURE_ERROR";
  readonly filePath?: string;
  override readonly cause?: unknown;

  constructor(message: string, details: FixtureErrorDetails = {}) {
    super(`[Mock & Replay Harness] Fixture error: ${message}`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayFixtureError";
    if (details.filePath !== undefined) {
      this.filePath = details.filePath;
    }
    if (details.cause !== undefined) {
      this.cause = details.cause;
    }
  }
}

export class MockReplayChaosError extends Error {
  readonly code = "MOCK_REPLAY_CHAOS_ERROR";
  readonly faultType: ChaosFaultType | NetworkFailureType;
  readonly failureCode?: string;
  readonly scenarioName?: string;
  readonly url: string;
  readonly method?: string;
  readonly protocol?: ProtocolName | RealtimeKind;
  readonly status?: number;

  constructor(message: string, details: ChaosErrorDetails) {
    const scenarioTag = details.scenarioName ? ` [scenario: ${details.scenarioName}]` : "";
    super(
      `[Mock & Replay Harness] Chaos injection (${details.faultType})${scenarioTag}: ${message}`
    );
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayChaosError";
    this.faultType = details.faultType;
    this.url = details.url;
    if (details.failureCode !== undefined) this.failureCode = details.failureCode;
    if (details.scenarioName !== undefined) this.scenarioName = details.scenarioName;
    if (details.method !== undefined) this.method = details.method;
    if (details.protocol !== undefined) this.protocol = details.protocol;
    if (details.status !== undefined) this.status = details.status;
  }
}
