import { VALID_MODES, normalizeConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { createRequestMatcher, shouldInterceptUrl } from "./matcher.js";
import { RealtimeSessionManager } from "./realtime/manager.js";
import { createSanitizer, normalizeHeaders } from "./sanitizer.js";
import { SessionManager } from "./session.js";
import { MockReplayConfigError } from "./types.js";

function extractFixtureList(fixtures) {
  if (!fixtures) return [];
  if (Array.isArray(fixtures)) return fixtures;
  if (Array.isArray(fixtures.fixtures)) return fixtures.fixtures;
  return [];
}

function sortCandidates(entries) {
  return [...entries].sort((a, b) => {
    const seqA = typeof a.sequenceIndex === "number" ? a.sequenceIndex : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.sequenceIndex === "number" ? b.sequenceIndex : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const orderA = typeof a.order === "number" ? a.order : 0;
    const orderB = typeof b.order === "number" ? b.order : 0;
    return orderA - orderB;
  });
}

export class MockReplayEngine {
  constructor(options = {}) {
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
    this.matchFn = config.matchFn;

    // Preserved v1 properties for backward compatibility
    this.ignoreFields = config.matching.ignoreBodyFields;
    this.ignoreQueryParams = config.matching.ignoreQueryParams;
    this.matchHeaders = config.matching.matchHeaders;
    this.redactKeys = config.sanitization.fields;

    // v2/v3/v4 subsystems
    this.matchingConfig = config.matching;
    this.protocolsConfig = config.protocols;
    this.realtimeConfig = config.realtime;
    this.loggingConfig = config.logging;
    this.sequencingConfig = config.sequencing;
    this.statefulConfig = config.stateful;
    this.sanitizationConfig = config.sanitization;

    this.logger = createLogger(config.logging);

    this.matcher = createRequestMatcher({
      matching: config.matching,
      protocols: config.protocols,
      baseUrl: config.baseUrl
    });

    this.sanitizer = createSanitizer({
      sanitization: config.sanitization
    });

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

    // Map<signature, FixtureEntry[]>
    this.fixtureBuckets = new Map();
    this._sessionHandles = new Map();

    // v4 Real-time (WebSocket & SSE) session manager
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
      initialSessions:
        config.realtimeSessions ??
        (config.fixtures && !Array.isArray(config.fixtures)
          ? config.fixtures.realtimeSessions
          : undefined)
    });

    this.loadFixtures(config.fixtures);
  }

  _wrapSession(session) {
    if (!session) return null;
    const cached = this._sessionHandles.get(session.id);
    if (cached && cached._raw === session) {
      return cached;
    }

    const handle = {
      _raw: session,
      id: session.id,
      findMatch: (input) => this.findMatch(input, { sessionId: session.id }),
      record: (input, response, durationMs) =>
        this.record(input, response, durationMs, { sessionId: session.id }),
      reset: () => session.reset(),
      resetSequence: (signature) => session.resetSequence(signature),
      getOccurrenceCount: (signature) => session.getOccurrenceCount(signature),
      getHistory: () => session.getHistory(),
      getStats: () => session.getStats(),
      getState: (key) => session.getState(key),
      setState: (key, value) => session.setState(key, value),
      deleteState: (key) => session.deleteState(key)
    };

    this._sessionHandles.set(session.id, handle);
    return handle;
  }

  _sanitizeInputForMatching(input) {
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

  getMode() {
    return this.mode;
  }

  setMode(mode) {
    if (typeof mode !== "string" || !VALID_MODES.includes(mode)) {
      throw new MockReplayConfigError(
        `"mode" must be one of: ${VALID_MODES.join(", ")}. Received "${mode}".`,
        "mode"
      );
    }
    this.mode = mode;
  }

  isReplayOnlyMode() {
    return this.mode === "replay" || this.mode === "strict";
  }

  isPassthroughMode() {
    return this.mode === "passthrough";
  }

  shouldIntercept(url) {
    if (this.mode === "passthrough") {
      return false;
    }
    return shouldInterceptUrl(url, this.include, this.exclude, this.baseUrl);
  }

  registerProtocol(matcher) {
    return this.matcher.registerProtocol(matcher);
  }

  listProtocols() {
    return this.matcher.listProtocols();
  }

  detectProtocol(input) {
    const safeInput = this._sanitizeInputForMatching(input);
    return this.matcher.detectProtocol(safeInput);
  }

  computeSignature(input) {
    const safeInput = this._sanitizeInputForMatching(input);

    if (this.matchFn) {
      return this.matchFn(safeInput);
    }
    return this.matcher.computeSignature(safeInput);
  }

  normalizeRequest(input) {
    return this.matcher.normalizeRequest(input);
  }

  explainMiss(input, options = {}) {
    const safeInput = this._sanitizeInputForMatching(input);
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    const allEntries = this.getFixtures();
    return this.matcher.explainMiss(safeInput, allEntries, { sessionId, scenario });
  }

  resolveSessionId(input, explicitSessionId) {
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

  resolveScenario(input, explicitScenario) {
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

  getScenario() {
    return this.activeScenario;
  }

  setScenario(scenario) {
    if (typeof scenario !== "string" || scenario.trim() === "") {
      throw new MockReplayConfigError(`"scenario" must be a non-empty string.`, "scenario");
    }
    this.activeScenario = scenario.trim();
  }

  listScenarios() {
    const scenarios = new Set(["default"]);
    for (const bucket of this.fixtureBuckets.values()) {
      for (const entry of bucket) {
        if (entry.scenario) {
          scenarios.add(entry.scenario);
        }
      }
    }
    return Array.from(scenarios);
  }

  _filterByScenario(entries, scenario) {
    if (!entries || entries.length === 0) return [];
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

  _getCandidates(signature, sessionId, scenario = this.activeScenario) {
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
      (item) => item.sessionId === undefined || item.sessionId === null || item.sessionId === defaultId
    );
    return this._filterByScenario(shared, scenario);
  }

  _hasCandidate(input, sessionId, scenario) {
    const sig = this.computeSignature(input);
    const candidates = this._getCandidates(sig, sessionId, scenario);
    return candidates.length > 0;
  }

  findMatch(input, options = {}) {
    const safeInput = this._sanitizeInputForMatching(input);
    const detected = this.matchFn ? null : this.matcher.detectProtocol(safeInput);
    const protocol = detected ? detected.protocol : "custom";
    const label = detected
      ? this.matcher.formatLabel(safeInput)
      : `${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;

    const signature = this.matchFn
      ? this.matchFn(safeInput)
      : this.matcher.computeSignature(safeInput);
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const scenario = this.resolveScenario(input, options.scenario);
    const session = this.sessions.getOrCreateSession(sessionId);
    const candidates = this._getCandidates(signature, sessionId, scenario);
    const cursorKey = scenario && scenario !== "default" ? `${signature}@@${scenario}` : signature;

    const resolution = session.resolveMatch(cursorKey, candidates, input, this.sequencingConfig);

    if (resolution.entry) {
      const adaptedEntry =
        detected && typeof detected.matcher.adaptResponse === "function"
          ? detected.matcher.adaptResponse(resolution.entry, input, {
              sessionId,
              scenario,
              sequenceIndex: resolution.sequenceIndex
            })
          : resolution.entry;

      return {
        signature,
        protocol,
        label,
        entry: adaptedEntry,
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
      // Two-phase check: first peek without advancing cursors, then resolve if full batch matches
      const canResolveAll = detected.matcher.resolveBatchFallback(input, (subInput) => {
        return this._hasCandidate(subInput, sessionId, scenario)
          ? { entry: { response: { body: null } } }
          : null;
      });

      if (canResolveAll) {
        const composedResponse = detected.matcher.resolveBatchFallback(input, (subInput) =>
          this.findMatch(subInput, options)
        );
        if (composedResponse) {
          const syntheticEntry = {
            signature,
            protocol,
            recordedAt: new Date().toISOString(),
            synthesizedBatch: true,
            request: {
              method: (input.method || "POST").toUpperCase(),
              url: input.url,
              headers: input.headers || {},
              body: input.body ?? null
            },
            response: composedResponse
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

    const diagnostics = resolution.exhausted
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

  notifyHit(entry, meta = {}) {
    this.stats.hits += 1;
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordHit(entry, meta);
    this.logger.replay(
      meta.label || {
        protocol: meta.protocol || entry.protocol || "rest",
        method: meta.method || entry.request?.method,
        url: meta.url || entry.request?.url
      }
    );
    if (this.onReplay) {
      this.onReplay(entry, meta);
    }
  }

  notifyMiss(signature, request, meta = {}) {
    this.stats.misses += 1;
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordMiss(signature, request, meta);
    this.logger.miss(
      meta.label || {
        protocol: meta.protocol || "rest",
        method: request?.method,
        url: request?.url
      },
      meta.diagnostics?.hint
    );
    if (this.onMiss) {
      this.onMiss(signature, request, meta);
    }
  }

  notifyPassthrough(options = {}) {
    this.stats.passthrough += 1;
    const session = this.sessions.getOrCreateSession(options.sessionId);
    session.recordPassthrough();
    if (options.url || options.label) {
      this.logger.passthrough(options.label || options);
    }
  }

  _insertEntry(entry) {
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
          (item.sessionId ?? null) === entrySession &&
          (item.scenario ?? null) === entryScenario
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

  async record(input, response, durationMs, options = {}) {
    const safeInput = this._sanitizeInputForMatching(input);
    const detected = this.matchFn ? null : this.matcher.detectProtocol(safeInput);
    const protocol = detected ? detected.protocol : "custom";
    const label = detected
      ? this.matcher.formatLabel(safeInput)
      : `${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
    const protocolMeta = detected ? this.matcher.getMetadata(safeInput) : undefined;

    const signature = this.computeSignature(input);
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
    const isNonRestProtocol = protocol && protocol !== "rest";

    const rawEntry = {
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
        headers: input.headers,
        body: input.body ?? null
      },
      response: {
        status: response.status,
        statusText: response.statusText || "",
        headers: response.headers,
        body: response.body,
        ...(response.contentType ? { contentType: response.contentType } : {})
      }
    };

    const entry = this.sanitizer.sanitizeFixture(rawEntry);

    this._insertEntry(entry);
    this.stats.recorded += 1;
    session.recordCapture(entry);
    this.logger.record(label);

    if (this.onRecord) {
      await this.onRecord(entry);
    }

    return entry;
  }

  loadFixtures(fixtures) {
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

  getFixtures(options = {}) {
    const all = [];
    for (const bucket of this.fixtureBuckets.values()) {
      for (const entry of bucket) {
        if (options.sessionId !== undefined && (entry.sessionId ?? null) !== options.sessionId) {
          continue;
        }
        if (options.protocol !== undefined && (entry.protocol || "rest") !== options.protocol) {
          continue;
        }
        all.push(entry);
      }
    }
    return all;
  }

  getFixtureSequence(signature, options = {}) {
    const sessionId = options.sessionId ?? this.sessions.getActiveSessionId();
    return this._getCandidates(signature, sessionId);
  }

  clearFixtures() {
    this.fixtureBuckets.clear();
  }

  // Session management API
  createSession(sessionId, options = {}) {
    const session = this.sessions.createSession(sessionId, options);
    return this._wrapSession(session);
  }

  getSession(sessionId) {
    return this._wrapSession(this.sessions.getSession(sessionId));
  }

  getActiveSession() {
    return this._wrapSession(this.sessions.getActiveSession());
  }

  getActiveSessionId() {
    return this.sessions.getActiveSessionId();
  }

  setActiveSession(sessionId) {
    const session = this.sessions.setActiveSession(sessionId);
    return this._wrapSession(session);
  }

  listSessions() {
    return this.sessions.listSessions();
  }

  resetSession(sessionId) {
    return this.sessions.resetSession(sessionId);
  }

  resetSequence(signature, sessionId) {
    return this.sessions.resetSequence(signature, sessionId);
  }

  resetAllSessions() {
    this.sessions.resetAll();
  }

  deleteSession(sessionId) {
    this._sessionHandles.delete(sessionId);
    return this.sessions.deleteSession(sessionId);
  }

  getSessionHistory(sessionId) {
    const session = this.sessions.getSession(sessionId);
    return session ? session.getHistory() : [];
  }

  // Real-time (WebSocket & SSE) management API
  loadRealtimeSessions(sessions) {
    this.realtime.loadSessions(sessions);
  }

  getRealtimeSessions(options = {}) {
    return this.realtime.getSessions(options);
  }

  clearRealtimeSessions() {
    this.realtime.clearSessions();
  }

  getActiveConnections() {
    return this.realtime.getActiveConnections();
  }

  stopAllRealtime() {
    this.realtime.stopAll();
  }

  resetRealtime() {
    this.realtime.reset();
  }

  setReplaySpeed(speed) {
    this.realtime.setReplaySpeed(speed);
  }

  getRealtimeStats() {
    return this.realtime.getStats();
  }

  getStats() {
    return { ...this.stats };
  }

  resetStats() {
    this.stats = { hits: 0, misses: 0, recorded: 0, passthrough: 0 };
    this.realtime.resetStats();
  }
}
