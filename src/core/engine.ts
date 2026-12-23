import { ChaosEngine, type ChaosHttpDecision, type ChaosRealtimeDecision } from "./chaos/engine.js";
import { VALID_MODES, normalizeConfig } from "./config.js";
import { ActivityMonitor } from "./devtools/activity.js";
import { LiveOverrideStore } from "./devtools/overrides.js";
import { createLogger } from "./logger.js";
import { createRequestMatcher, shouldInterceptUrl } from "./matcher.js";
import { RealtimeSessionManager, type RealtimeFilterOptions } from "./realtime/manager.js";
import { createSanitizer, normalizeHeaders } from "./sanitizer.js";
import { SessionManager, type ReplaySession, type ReplaySessionOptions } from "./session.js";
import {
  buildUnusedFixtureViolation,
  createStrictViolation,
  getFixtureIdentityKey,
  validateFixtureResponse
} from "./strict.js";
import {
  MockReplayConfigError,
  MockReplayStrictError,
  type AssertStrictOptions,
  type ChaosEvent,
  type ChaosScenario,
  type ChaosScenarioInput,
  type ChaosStats,
  type CustomProtocolMatcher,
  type DetectedProtocolMatch,
  type EngineStats,
  type FixtureEntry,
  type FixtureFileSchema,
  type FixturesInput,
  type HitNotificationMeta,
  type Logger,
  type MatchResult,
  type MissDiagnostics,
  type MissNotificationMeta,
  type MockReplayEngineOptions,
  type MockReplayMode,
  type NetworkProfileConfig,
  type NetworkProfileName,
  type NormalizedChaosConfig,
  type NormalizedDevToolsConfig,
  type NormalizedEngineConfig,
  type NormalizedLoggingConfig,
  type NormalizedMatchingConfig,
  type NormalizedNetworkProfile,
  type NormalizedProtocolsConfig,
  type NormalizedRealtimeConfig,
  type NormalizedRequest,
  type NormalizedSanitizationConfig,
  type NormalizedSequencingConfig,
  type NormalizedStatefulConfig,
  type NormalizedStrictConfig,
  type PassthroughNotificationMeta,
  type ProtocolMatcher,
  type ProtocolName,
  type RealtimeConnectionHandle,
  type RealtimeKind,
  type RealtimeSessionRecord,
  type RealtimeSessionsInput,
  type RealtimeStats,
  type ReplaySessionHandle,
  type RequestInput,
  type RequestMatcher,
  type ResponseInput,
  type Sanitizer,
  type SessionHistoryEntry,
  type StrictViolation,
  type StrictViolationInput,
  type UnusedFixturesOptions,
  type UrlPattern
} from "./types.js";

function extractFixtureList(fixtures?: FixturesInput | null): FixtureEntry[] {
  if (!fixtures) return [];
  if (Array.isArray(fixtures)) return fixtures;
  if (Array.isArray(fixtures.fixtures)) return fixtures.fixtures;
  return [];
}

function sortCandidates(entries: readonly FixtureEntry[]): FixtureEntry[] {
  return [...entries].sort((a, b) => {
    const seqA = typeof a.sequenceIndex === "number" ? a.sequenceIndex : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.sequenceIndex === "number" ? b.sequenceIndex : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const orderA = typeof a.order === "number" ? a.order : 0;
    const orderB = typeof b.order === "number" ? b.order : 0;
    return orderA - orderB;
  });
}

export interface FindMatchOptions {
  sessionId?: string;
  scenario?: string;
}

export interface RecordOptions {
  sessionId?: string;
  scenario?: string;
  seeded?: boolean;
}

export interface GetFixturesOptions {
  sessionId?: string | null;
  protocol?: ProtocolName;
  scenario?: string | null;
}

interface InternalSessionHandle extends ReplaySessionHandle {
  readonly _raw: ReplaySession;
}

export class MockReplayEngine {
  readonly config: NormalizedEngineConfig;
  mode: MockReplayMode;
  readonly baseUrl?: string;
  readonly include?: UrlPattern[];
  readonly exclude?: UrlPattern[];
  readonly replayDelayMs: number;
  readonly onRecord?: (entry: FixtureEntry) => void | Promise<void>;
  readonly onReplay?: (entry: FixtureEntry, meta: HitNotificationMeta) => void;
  readonly onMiss?: (signature: string, request: RequestInput, meta: MissNotificationMeta) => void;
  readonly onStrictViolation?: (violation: StrictViolation) => void;
  readonly matchFn?: (input: RequestInput) => string;

  // Preserved v1 properties for backward compatibility
  readonly ignoreFields: string[];
  readonly ignoreQueryParams: string[];
  readonly matchHeaders: string[] | "all";
  readonly redactKeys: string[];

  // v2/v3/v4 subsystems
  readonly matchingConfig: NormalizedMatchingConfig;
  readonly protocolsConfig: NormalizedProtocolsConfig;
  readonly realtimeConfig: NormalizedRealtimeConfig;
  readonly loggingConfig: NormalizedLoggingConfig;
  readonly sequencingConfig: NormalizedSequencingConfig;
  readonly statefulConfig: NormalizedStatefulConfig;
  readonly sanitizationConfig: NormalizedSanitizationConfig;
  readonly strictConfig: NormalizedStrictConfig;
  readonly chaosConfig: NormalizedChaosConfig;
  readonly devtoolsConfig: NormalizedDevToolsConfig;

  readonly logger: Logger;
  readonly matcher: RequestMatcher;
  readonly sanitizer: Sanitizer;
  readonly sessions: SessionManager;
  readonly realtime: RealtimeSessionManager;
  readonly chaos: ChaosEngine;
  readonly overrides: LiveOverrideStore;
  readonly activity: ActivityMonitor;

  activeScenario: string;
  stats: EngineStats;
  readonly fixtureBuckets = new Map<string, FixtureEntry[]>();
  private readonly _sessionHandles = new Map<string, InternalSessionHandle>();
  private _strictViolations: StrictViolation[] = [];
  private readonly _usedFixtureKeys = new Set<string>();

  constructor(options: MockReplayEngineOptions = {}) {
    const config = normalizeConfig(options);

    this.config = config;
    this.mode = config.mode;
    this.baseUrl = config.baseUrl;
    this.include = config.include;
    this.exclude = config.exclude;
    this.replayDelayMs = config.replayDelayMs;
    this.onRecord = config.onRecord;
    this.onReplay = config.onReplay;
    this.onMiss = config.onMiss;
    this.onStrictViolation = config.onStrictViolation;
    this.matchFn = config.matchFn;

    this.ignoreFields = config.matching.ignoreBodyFields;
    this.ignoreQueryParams = config.matching.ignoreQueryParams;
    this.matchHeaders = config.matching.matchHeaders;
    this.redactKeys = config.sanitization.fields;

    this.matchingConfig = config.matching;
    this.protocolsConfig = config.protocols;
    this.realtimeConfig = config.realtime;
    this.loggingConfig = config.logging;
    this.sequencingConfig = config.sequencing;
    this.statefulConfig = config.stateful;
    this.sanitizationConfig = config.sanitization;
    this.strictConfig = config.strict;
    this.chaosConfig = config.chaos;
    this.devtoolsConfig = config.devtools;

    this.logger = createLogger(config.logging);

    this.matcher = createRequestMatcher({
      matching: config.matching,
      protocols: config.protocols,
      baseUrl: config.baseUrl
    });

    this.sanitizer = createSanitizer({
      sanitization: config.sanitization
    });

    this.overrides = new LiveOverrideStore();
    this.activity = new ActivityMonitor({
      maxEntries: config.devtools.maxActivityEntries,
      sanitizer: this.sanitizer
    });
    this.chaos = new ChaosEngine(
      {
        ...config.chaos,
        onChaosEvent: (event: ChaosEvent) => {
          this.activity.record({
            kind: "chaos",
            protocol: event.protocol,
            method: event.method,
            url: event.url,
            status: event.status ?? null,
            durationMs: event.delayMs,
            chaosScenario: event.scenarioName,
            faultType: event.failureType || event.malformedType || event.kind,
            error: event.kind === "network-failure" ? event.detail : undefined
          });
          config.chaos.onChaosEvent?.(event);
        }
      },
      config.baseUrl
    );

    this.sessions = new SessionManager({
      defaultSessionId: config.stateful.defaultSessionId,
      recordHistory: config.stateful.recordHistory
    });
    this.activeScenario = config.stateful.scenario;

    this.stats = {
      hits: 0,
      misses: 0,
      recorded: 0,
      passthrough: 0
    };

    const initialRealtime =
      config.realtimeSessions ??
      (config.fixtures && !Array.isArray(config.fixtures)
        ? config.fixtures.realtimeSessions
        : undefined);

    this.realtime = new RealtimeSessionManager({
      realtimeConfig: config.realtime,
      matchingConfig: config.matching,
      sequencingConfig: config.sequencing,
      statefulConfig: config.stateful,
      sanitizer: this.sanitizer,
      logger: this.logger,
      baseUrl: config.baseUrl,
      include: config.include,
      exclude: config.exclude,
      getMode: () => this.mode,
      getActiveSessionId: () => this.sessions.getActiveSessionId(),
      getActiveScenario: () => this.activeScenario,
      initialSessions: initialRealtime
    });

    this.loadFixtures(config.fixtures);
  }

  private _wrapSession(session: ReplaySession | null): ReplaySessionHandle | null {
    if (!session) return null;
    const cached = this._sessionHandles.get(session.id);
    if (cached && cached._raw === session) {
      return cached;
    }

    const handle: InternalSessionHandle = {
      _raw: session,
      id: session.id,
      findMatch: <TResBody = unknown>(input: RequestInput) =>
        this.findMatch<TResBody>(input, { sessionId: session.id }),
      record: (input: RequestInput, response: ResponseInput, durationMs?: number) =>
        this.record(input, response, durationMs, { sessionId: session.id }),
      reset: () => session.reset(),
      resetSequence: (signature?: string) => session.resetSequence(signature),
      getOccurrenceCount: (signature: string) => session.getOccurrenceCount(signature),
      getHistory: () => session.getHistory(),
      getStats: () => session.getStats(),
      getState: ((key?: string) =>
        key === undefined
          ? session.getState()
          : session.getState(key)) as ReplaySessionHandle["getState"],
      setState: (key: string, value: unknown) => session.setState(key, value),
      deleteState: (key: string) => session.deleteState(key)
    };

    this._sessionHandles.set(session.id, handle);
    return handle;
  }

  private _sanitizeInputForMatching(input: RequestInput): RequestInput {
    if (!this.sanitizationConfig.enabled) {
      return input;
    }
    return {
      ...input,
      url: this.sanitizer.sanitizeUrl(input.url),
      headers: this.sanitizer.sanitizeHeaders(input.headers),
      body: this.sanitizer.sanitizeBody(input.body ?? null)
    };
  }

  private _computeSignatureFromSafeInput(safeInput: RequestInput): string {
    if (this.matchFn) {
      return this.matchFn(safeInput);
    }
    return this.matcher.computeSignature(safeInput);
  }

  getMode(): MockReplayMode {
    return this.mode;
  }

  setMode(mode: MockReplayMode): void {
    if (typeof mode !== "string" || !VALID_MODES.includes(mode)) {
      throw new MockReplayConfigError(
        `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${String(mode)}".`,
        "mode"
      );
    }
    this.mode = mode;
  }

  isReplayOnlyMode(): boolean {
    return this.mode === "replay" || this.mode === "strict";
  }

  isStrictMode(): boolean {
    return this.mode === "strict" || (this.mode === "replay" && this.strictConfig.enabled);
  }

  isPassthroughMode(): boolean {
    return this.mode === "passthrough";
  }

  shouldIntercept(url: string): boolean {
    if (this.mode === "passthrough") {
      return false;
    }
    return shouldInterceptUrl(url, this.include, this.exclude, this.baseUrl);
  }

  registerProtocol(matcher: CustomProtocolMatcher): ProtocolMatcher {
    return this.matcher.registerProtocol(matcher);
  }

  listProtocols(): ProtocolName[] {
    return this.matcher.listProtocols();
  }

  detectProtocol(input: RequestInput): DetectedProtocolMatch {
    const safeInput = this._sanitizeInputForMatching(input);
    return this.matcher.detectProtocol(safeInput);
  }

  computeSignature(input: RequestInput): string {
    const safeInput = this._sanitizeInputForMatching(input);
    return this._computeSignatureFromSafeInput(safeInput);
  }

  normalizeRequest(input: RequestInput): NormalizedRequest {
    return this.matcher.normalizeRequest(input);
  }

  explainMiss(input: RequestInput, options: FindMatchOptions = {}): MissDiagnostics {
    const safeInput = this._sanitizeInputForMatching(input);
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    const allEntries = this.getFixtures();
    return this.matcher.explainMiss(safeInput, allEntries, { sessionId, scenario });
  }

  /**
   * Checks whether at least one recorded fixture matches the given request
   * without advancing any sequence cursor.
   */
  hasFixture(input: RequestInput, options: FindMatchOptions = {}): boolean {
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    return this._hasCandidate(input, sessionId, scenario);
  }

  resolveSessionId(input: RequestInput | undefined, explicitSessionId?: string | null): string {
    if (explicitSessionId !== undefined && explicitSessionId !== null) {
      return explicitSessionId;
    }
    if (this.statefulConfig.sessionHeader && input && input.headers) {
      const normalizedHeaders = normalizeHeaders(input.headers);
      const headerSession = normalizedHeaders[this.statefulConfig.sessionHeader];
      if (typeof headerSession === "string" && headerSession.trim() !== "") {
        return headerSession.trim();
      }
    }
    return this.sessions.getActiveSessionId();
  }

  resolveScenario(input: RequestInput | undefined, explicitScenario?: string | null): string {
    if (explicitScenario !== undefined && explicitScenario !== null) {
      return explicitScenario;
    }
    if (this.statefulConfig.scenarioHeader && input && input.headers) {
      const normalizedHeaders = normalizeHeaders(input.headers);
      const headerScenario = normalizedHeaders[this.statefulConfig.scenarioHeader];
      if (typeof headerScenario === "string" && headerScenario.trim() !== "") {
        return headerScenario.trim();
      }
    }
    return this.activeScenario;
  }

  getScenario(): string {
    return this.activeScenario;
  }

  setScenario(scenario: string): void {
    if (typeof scenario !== "string" || scenario.trim() === "") {
      throw new MockReplayConfigError(`"scenario" must be a non-empty string.`, "scenario");
    }
    this.activeScenario = scenario.trim();
  }

  listScenarios(): string[] {
    const scenarios = new Set<string>(["default"]);
    for (const bucket of this.fixtureBuckets.values()) {
      for (const entry of bucket) {
        if (entry.scenario) {
          scenarios.add(entry.scenario);
        }
      }
    }
    return Array.from(scenarios);
  }

  private _filterByScenario(entries: readonly FixtureEntry[], scenario: string): FixtureEntry[] {
    if (entries.length === 0) return [];
    const target = scenario || "default";

    if (target !== "default") {
      const exactMatches = entries.filter((item) => item.scenario === target);
      if (exactMatches.length > 0) {
        return sortCandidates(exactMatches);
      }
    }

    const defaultMatches = entries.filter(
      (item) => item.scenario === undefined || item.scenario === null || item.scenario === "default"
    );
    return sortCandidates(defaultMatches);
  }

  private _getCandidates(
    signature: string,
    sessionId: string,
    scenario = this.activeScenario
  ): FixtureEntry[] {
    const allForSig = this.fixtureBuckets.get(signature);
    if (!allForSig || allForSig.length === 0) {
      return [];
    }

    if (!this.statefulConfig.enabled || !this.statefulConfig.isolateSessions) {
      return this._filterByScenario(allForSig, scenario);
    }

    const sessionSpecific = allForSig.filter((item) => item.sessionId === sessionId);
    if (sessionSpecific.length > 0) {
      return this._filterByScenario(sessionSpecific, scenario);
    }

    const defaultId = this.statefulConfig.defaultSessionId;
    const shared = allForSig.filter(
      (item) =>
        item.sessionId === undefined || item.sessionId === null || item.sessionId === defaultId
    );
    return this._filterByScenario(shared, scenario);
  }

  private _hasCandidate(input: RequestInput, sessionId: string, scenario: string): boolean {
    const sig = this.computeSignature(input);
    const candidates = this._getCandidates(sig, sessionId, scenario);
    return candidates.length > 0;
  }

  findMatch<TResBody = unknown>(
    input: RequestInput,
    options: FindMatchOptions = {}
  ): MatchResult<TResBody> {
    const safeInput = this._sanitizeInputForMatching(input);
    const detected = this.matchFn ? null : this.matcher.detectProtocol(safeInput);
    const protocol: ProtocolName = detected ? detected.protocol : "custom";
    const label = detected
      ? this.matcher.formatLabel(safeInput)
      : `${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;

    const signature = this._computeSignatureFromSafeInput(safeInput);
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    const session = this.sessions.getOrCreateSession(sessionId);
    const candidates = this._getCandidates(signature, sessionId, scenario);
    const cursorKey = scenario && scenario !== "default" ? `${signature}@@${scenario}` : signature;

    const effectiveSequencing =
      this.isStrictMode() &&
      this.strictConfig.failOnSequenceExhausted &&
      this.sequencingConfig.onExhausted !== "error"
        ? { ...this.sequencingConfig, onExhausted: "error" as const }
        : this.sequencingConfig;

    const resolution = session.resolveMatch(cursorKey, candidates, input, effectiveSequencing);

    if (resolution.entry) {
      const { entry: overriddenEntry } = this.overrides.applyOverride(resolution.entry);
      const adaptedEntry =
        detected && typeof detected.matcher.adaptResponse === "function"
          ? detected.matcher.adaptResponse(overriddenEntry, input, {
              sessionId,
              scenario,
              sequenceIndex: resolution.sequenceIndex
            })
          : overriddenEntry;

      return {
        signature,
        protocol,
        label,
        entry: adaptedEntry as FixtureEntry<unknown, TResBody>,
        sessionId,
        scenario,
        sequenceIndex: resolution.sequenceIndex,
        occurrence: resolution.occurrence,
        exhausted: resolution.exhausted,
        fallback: resolution.fallback,
        total: resolution.total,
        diagnostics: null
      };
    }

    // Attempt protocol-level batch fallback (e.g., JSON-RPC / GraphQL batch resolved from individual fixtures)
    if (
      !resolution.exhausted &&
      detected &&
      typeof detected.matcher.resolveBatchFallback === "function"
    ) {
      const canResolveAll = detected.matcher.resolveBatchFallback(input, (subInput) => {
        return this._hasCandidate(subInput, sessionId, scenario)
          ? { entry: { response: { status: 200, headers: {}, body: null } } }
          : null;
      });

      if (canResolveAll) {
        const composedResponse = detected.matcher.resolveBatchFallback(input, (subInput) =>
          this.findMatch(subInput, options)
        );
        if (composedResponse) {
          const syntheticEntry: FixtureEntry<unknown, TResBody> = {
            signature,
            protocol,
            recordedAt: new Date().toISOString(),
            synthesizedBatch: true,
            request: {
              method: (input.method || "POST").toUpperCase(),
              url: input.url,
              headers: normalizeHeaders(input.headers),
              body: input.body ?? null
            },
            response: composedResponse as FixtureEntry<unknown, TResBody>["response"]
          };
          return {
            signature,
            protocol,
            label,
            entry: syntheticEntry,
            sessionId,
            scenario,
            sequenceIndex: 0,
            occurrence: resolution.occurrence,
            exhausted: false,
            fallback: false,
            total: 1,
            diagnostics: null
          };
        }
      }
    }

    const diagnostics: MissDiagnostics = resolution.exhausted
      ? {
          protocol,
          label,
          signature,
          closestMatches: [],
          hint: `Recorded sequence for ${label} exhausted after ${resolution.total} response(s).`
        }
      : this.matcher.explainMiss(safeInput, this.getFixtures(), { sessionId, scenario });

    return {
      signature,
      protocol,
      label,
      entry: null,
      sessionId,
      scenario,
      sequenceIndex: resolution.sequenceIndex,
      occurrence: resolution.occurrence,
      exhausted: resolution.exhausted,
      fallback: resolution.fallback,
      total: resolution.total,
      diagnostics
    };
  }

  notifyHit(entry: FixtureEntry, meta: HitNotificationMeta = {}): void {
    this.stats.hits += 1;
    this._usedFixtureKeys.add(getFixtureIdentityKey(entry));
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordHit(entry, meta);
    this.logger.replay(
      meta.label || {
        protocol: meta.protocol || entry.protocol || "rest",
        method: meta.method || entry.request.method,
        url: meta.url || entry.request.url
      }
    );
    this.activity.record({
      kind: "replay",
      protocol: meta.protocol || entry.protocol || "rest",
      method: meta.method || entry.request.method,
      url: meta.url || entry.request.url,
      status: entry.response.status,
      signature: entry.signature,
      scenario: entry.scenario || this.activeScenario,
      overridden: entry.response.headers["x-mock-replay-override"] === "true",
      request: entry.request,
      response: entry.response
    });
    if (this.onReplay) {
      this.onReplay(entry, meta);
    }
  }

  notifyMiss(signature: string, request: RequestInput, meta: MissNotificationMeta = {}): void {
    this.stats.misses += 1;
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordMiss(signature, request, meta);
    this.logger.miss(
      meta.label || {
        protocol: meta.protocol || "rest",
        method: request.method,
        url: request.url
      },
      meta.diagnostics?.hint
    );
    this.activity.record({
      kind: "miss",
      protocol: meta.protocol || "rest",
      method: (request.method || "GET").toUpperCase(),
      url: request.url,
      status: null,
      signature,
      scenario: this.activeScenario,
      error: meta.diagnostics?.hint || "No recorded fixture matched"
    });
    if (this.onMiss) {
      this.onMiss(signature, request, meta);
    }
  }

  notifyPassthrough(options: PassthroughNotificationMeta = {}): void {
    this.stats.passthrough += 1;
    const session = this.sessions.getOrCreateSession(options.sessionId);
    session.recordPassthrough();
    if (options.url || options.label) {
      this.logger.passthrough(options.label || options);
    }
    if (options.url) {
      this.activity.record({
        kind: "passthrough",
        protocol: options.protocol || "rest",
        method: options.method ? options.method.toUpperCase() : undefined,
        url: options.url,
        scenario: this.activeScenario
      });
    }
  }

  private _insertEntry(entry: FixtureEntry): void {
    const bucket = this.fixtureBuckets.get(entry.signature) ?? [];
    const entrySession = entry.sessionId ?? null;
    const entryScenario = entry.scenario ?? null;

    if (!entry.seeded) {
      const seededIdx = bucket.findIndex(
        (item) =>
          item.seeded === true &&
          (item.sessionId ?? null) === entrySession &&
          (item.scenario ?? null) === entryScenario &&
          (item.sequenceIndex ?? 0) === (entry.sequenceIndex ?? 0)
      );
      if (seededIdx >= 0) {
        bucket[seededIdx] = entry;
        this.fixtureBuckets.set(entry.signature, bucket);
        return;
      }
    }

    if (!this.sequencingConfig.enabled) {
      const existingIndex = bucket.findIndex(
        (item) =>
          (item.sessionId ?? null) === entrySession && (item.scenario ?? null) === entryScenario
      );
      if (existingIndex >= 0) {
        bucket[existingIndex] = entry;
      } else {
        bucket.push(entry);
      }
      this.fixtureBuckets.set(entry.signature, bucket);
      return;
    }

    if (typeof entry.sequenceIndex === "number") {
      const existingIndex = bucket.findIndex(
        (item) =>
          (item.sessionId ?? null) === entrySession &&
          (item.scenario ?? null) === entryScenario &&
          item.sequenceIndex === entry.sequenceIndex
      );
      if (existingIndex >= 0) {
        bucket[existingIndex] = entry;
      } else {
        bucket.push(entry);
      }
    } else {
      bucket.push(entry);
    }

    this.fixtureBuckets.set(entry.signature, bucket);
  }

  async record(
    input: RequestInput,
    response: ResponseInput,
    durationMs?: number,
    options: RecordOptions = {}
  ): Promise<FixtureEntry> {
    const safeInput = this._sanitizeInputForMatching(input);
    const detected = this.matchFn ? null : this.matcher.detectProtocol(safeInput);
    const protocol: ProtocolName = detected ? detected.protocol : "custom";
    const label = detected
      ? this.matcher.formatLabel(safeInput)
      : `${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
    const protocolMeta = detected ? this.matcher.getMetadata(safeInput) : undefined;

    const signature = this._computeSignatureFromSafeInput(safeInput);
    const method = (input.method || "GET").toUpperCase();
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    const session = this.sessions.getOrCreateSession(sessionId);

    const { sequenceIndex, order } = session.nextRecordMetadata(
      signature,
      this.sequencingConfig.enabled
    );

    const isNonDefaultSession = sessionId !== this.statefulConfig.defaultSessionId;
    const isNonDefaultScenario = scenario !== "default";
    const isNonRestProtocol = protocol !== "rest";

    const rawEntry: FixtureEntry = {
      signature,
      recordedAt: new Date().toISOString(),
      ...(isNonRestProtocol ? { protocol, protocolMeta } : {}),
      ...(typeof durationMs === "number" ? { durationMs } : {}),
      ...(this.sequencingConfig.enabled ? { sequenceIndex, order } : {}),
      ...(isNonDefaultSession ? { sessionId } : {}),
      ...(isNonDefaultScenario ? { scenario } : {}),
      ...(options.seeded ? { seeded: true } : {}),
      request: {
        method,
        url: input.url,
        headers: normalizeHeaders(input.headers),
        body: input.body ?? null
      },
      response: {
        status: response.status,
        statusText: response.statusText || "",
        headers: normalizeHeaders(response.headers),
        body: response.body,
        ...(response.contentType ? { contentType: response.contentType } : {})
      }
    };

    const entry = this.sanitizer.sanitizeFixture(rawEntry);

    this._insertEntry(entry);
    this.stats.recorded += 1;
    session.recordCapture(entry);
    this.logger.record(label);
    this.activity.record({
      kind: "record",
      protocol,
      method,
      url: entry.request.url,
      status: entry.response.status,
      durationMs,
      signature: entry.signature,
      scenario,
      request: entry.request,
      response: entry.response
    });

    if (this.onRecord) {
      await this.onRecord(entry);
    }

    return entry;
  }

  loadFixtures(fixtures?: FixturesInput | null): void {
    const list = extractFixtureList(fixtures);
    for (const entry of list) {
      if (entry && typeof entry.signature === "string") {
        this._insertEntry(entry);
      }
    }
    if (fixtures && !Array.isArray(fixtures) && Array.isArray(fixtures.realtimeSessions)) {
      this.realtime.loadSessions(fixtures.realtimeSessions);
    }
  }

  /**
   * Exports all loaded HTTP fixtures and real-time sessions as a serializable schema snapshot.
   */
  exportFixtures(): FixtureFileSchema {
    const realtimeSessions = this.getRealtimeSessions();
    return {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      fixtures: this.getFixtures(),
      ...(realtimeSessions.length > 0 ? { realtimeSessions } : {})
    };
  }

  getFixtures(options: GetFixturesOptions = {}): FixtureEntry[] {
    const all: FixtureEntry[] = [];
    for (const bucket of this.fixtureBuckets.values()) {
      for (const entry of bucket) {
        if (options.sessionId !== undefined && (entry.sessionId ?? null) !== options.sessionId) {
          continue;
        }
        if (options.protocol !== undefined && (entry.protocol || "rest") !== options.protocol) {
          continue;
        }
        if (options.scenario !== undefined && (entry.scenario ?? null) !== options.scenario) {
          continue;
        }
        all.push(entry);
      }
    }
    return all;
  }

  getFixtureSequence(signature: string, options: FindMatchOptions = {}): FixtureEntry[] {
    const sessionId = options.sessionId ?? this.sessions.getActiveSessionId();
    const scenario = options.scenario ?? this.activeScenario;
    return this._getCandidates(signature, sessionId, scenario);
  }

  clearFixtures(): void {
    this.fixtureBuckets.clear();
    this._usedFixtureKeys.clear();
    this.overrides.restoreAll();
  }

  removeFixtureByKey(key: string): boolean {
    for (const [sig, bucket] of this.fixtureBuckets.entries()) {
      const idx = bucket.findIndex((entry) => getFixtureIdentityKey(entry) === key);
      if (idx >= 0) {
        bucket.splice(idx, 1);
        if (bucket.length === 0) {
          this.fixtureBuckets.delete(sig);
        }
        return true;
      }
    }
    return false;
  }

  replaceFixtureByKey(key: string, replacement: FixtureEntry): boolean {
    for (const bucket of this.fixtureBuckets.values()) {
      const idx = bucket.findIndex((entry) => getFixtureIdentityKey(entry) === key);
      if (idx >= 0) {
        bucket[idx] = replacement;
        return true;
      }
    }
    return false;
  }

  // Chaos Engineering API
  evaluateHttpChaos(request: RequestInput, protocol?: ProtocolName): ChaosHttpDecision {
    if (!this.chaos.isEnabled()) {
      return {
        applied: false,
        requestDelayMs: 0,
        responseDelayMs: 0,
        timeoutMs: null,
        bandwidthBytesPerSec: null,
        jitterMs: 0
      };
    }
    const effectiveProtocol = protocol ?? this.detectProtocol(request).protocol;
    return this.chaos.evaluateHttp(request, effectiveProtocol);
  }

  evaluateRealtimeChaos(kind: RealtimeKind, url: string): ChaosRealtimeDecision {
    return this.chaos.evaluateRealtime(kind, url);
  }

  enableChaos(): void {
    this.chaos.enable();
  }

  disableChaos(): void {
    this.chaos.disable();
  }

  isChaosEnabled(): boolean {
    return this.chaos.isEnabled();
  }

  setNetworkProfile(profile: NetworkProfileName | NetworkProfileConfig): NormalizedNetworkProfile {
    return this.chaos.setNetworkProfile(profile);
  }

  getNetworkProfile(): NormalizedNetworkProfile {
    return this.chaos.getNetworkProfile();
  }

  addChaosScenario(input: ChaosScenarioInput): ChaosScenario {
    return this.chaos.addScenario(input);
  }

  removeChaosScenario(idOrName: string): boolean {
    return this.chaos.removeScenario(idOrName);
  }

  listChaosScenarios(): ChaosScenario[] {
    return this.chaos.listScenarios();
  }

  activateChaosScenario(idOrName: string): boolean {
    return this.chaos.activateScenario(idOrName);
  }

  deactivateChaosScenario(idOrName: string): boolean {
    return this.chaos.deactivateScenario(idOrName);
  }

  setChaosSeed(seed: number | string | null): void {
    this.chaos.setSeed(seed);
  }

  resetChaos(): void {
    this.chaos.reset();
  }

  getChaosStats(): ChaosStats {
    return this.chaos.getStats();
  }

  // Strict mode enforcement & verification API
  validateStrictMatch(
    request: RequestInput,
    entry: FixtureEntry,
    context: FindMatchOptions = {}
  ): StrictViolation | null {
    const sessionId = this.resolveSessionId(request, context.sessionId);
    const scenario = this.resolveScenario(request, context.scenario);
    return validateFixtureResponse(request, entry, this.strictConfig, { sessionId, scenario });
  }

  recordStrictViolation(input: StrictViolationInput): StrictViolation {
    const violation = createStrictViolation(input);
    this._strictViolations.push(violation);
    this.logger.error(`[STRICT:${violation.kind}] ${violation.message}`);
    this.activity.record({
      kind: "strict-violation",
      protocol: violation.protocol || "rest",
      method: violation.method,
      url: violation.url || "/",
      signature: violation.signature,
      scenario: violation.scenario || this.activeScenario,
      faultType: violation.kind,
      error: violation.message
    });
    if (this.onStrictViolation) {
      this.onStrictViolation(violation);
    }
    return violation;
  }

  getStrictViolations(): StrictViolation[] {
    return this._strictViolations.map((v) => ({ ...v }));
  }

  clearStrictViolations(): void {
    this._strictViolations = [];
  }

  getUnusedFixtures(options: UnusedFixturesOptions = {}): FixtureEntry[] {
    const targetScenario = options.allScenarios
      ? undefined
      : options.scenario !== undefined
        ? options.scenario
        : this.activeScenario === "default"
          ? null
          : this.activeScenario;

    const candidates = this.getFixtures({
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      ...(targetScenario !== undefined ? { scenario: targetScenario } : {})
    });

    return candidates.filter((entry) => !this._usedFixtureKeys.has(getFixtureIdentityKey(entry)));
  }

  assertStrict(options: AssertStrictOptions = {}): void {
    const violations: StrictViolation[] = this.getStrictViolations();
    const checkUnused = options.failOnUnusedFixtures ?? this.strictConfig.failOnUnusedFixtures;
    if (checkUnused) {
      const unused = this.getUnusedFixtures({
        scenario: options.scenario
      });
      for (const entry of unused) {
        violations.push(buildUnusedFixtureViolation(entry));
      }
    }
    if (violations.length > 0) {
      throw new MockReplayStrictError(violations);
    }
  }

  // Session management API
  createSession(sessionId?: string, options: ReplaySessionOptions = {}): ReplaySessionHandle {
    const session = this.sessions.createSession(sessionId, options);
    return this._wrapSession(session)!;
  }

  getSession(sessionId?: string): ReplaySessionHandle | null {
    return this._wrapSession(this.sessions.getSession(sessionId));
  }

  getActiveSession(): ReplaySessionHandle {
    return this._wrapSession(this.sessions.getActiveSession())!;
  }

  getActiveSessionId(): string {
    return this.sessions.getActiveSessionId();
  }

  setActiveSession(sessionId: string): ReplaySessionHandle {
    const session = this.sessions.setActiveSession(sessionId);
    return this._wrapSession(session)!;
  }

  listSessions(): string[] {
    return this.sessions.listSessions();
  }

  resetSession(sessionId?: string): boolean {
    return this.sessions.resetSession(sessionId);
  }

  resetSequence(signature?: string, sessionId?: string): boolean {
    return this.sessions.resetSequence(signature, sessionId);
  }

  resetAllSessions(): void {
    this.sessions.resetAll();
  }

  deleteSession(sessionId: string): boolean {
    this._sessionHandles.delete(sessionId);
    return this.sessions.deleteSession(sessionId);
  }

  getSessionHistory(sessionId?: string): SessionHistoryEntry[] {
    const session = this.sessions.getSession(sessionId);
    return session ? session.getHistory() : [];
  }

  // Real-time (WebSocket & SSE) management API
  loadRealtimeSessions(sessions?: RealtimeSessionsInput | null): void {
    this.realtime.loadSessions(sessions);
  }

  getRealtimeSessions(options: RealtimeFilterOptions = {}): RealtimeSessionRecord[] {
    return this.realtime.getSessions(options);
  }

  clearRealtimeSessions(): void {
    this.realtime.clearSessions();
  }

  getActiveConnections(): RealtimeConnectionHandle[] {
    return this.realtime.getActiveConnections();
  }

  stopAllRealtime(): void {
    this.realtime.stopAll();
  }

  resetRealtime(): void {
    this.realtime.reset();
  }

  setReplaySpeed(speed: number): void {
    this.realtime.setReplaySpeed(speed);
  }

  getRealtimeStats(): RealtimeStats {
    return this.realtime.getStats();
  }

  getStats(): EngineStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = { hits: 0, misses: 0, recorded: 0, passthrough: 0 };
    this._strictViolations = [];
    this._usedFixtureKeys.clear();
    this.realtime.resetStats();
  }
}
