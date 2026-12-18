import { VALID_MODES, normalizeConfig } from "./config.js";
import { createRequestMatcher, shouldInterceptUrl } from "./matcher.js";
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

    // v2 subsystems
    this.matchingConfig = config.matching;
    this.sequencingConfig = config.sequencing;
    this.statefulConfig = config.stateful;
    this.sanitizationConfig = config.sanitization;

    this.matcher = createRequestMatcher({
      matching: config.matching,
      baseUrl: config.baseUrl
    });

    this.sanitizer = createSanitizer({
      sanitization: config.sanitization
    });

    this.sessions = new SessionManager({
      defaultSessionId: config.stateful.defaultSessionId,
      recordHistory: config.stateful.recordHistory
    });

    this.stats = {
      hits: 0,
      misses: 0,
      recorded: 0,
      passthrough: 0
    };

    // Map<signature, FixtureEntry[]>
    this.fixtureBuckets = new Map();
    this._sessionHandles = new Map();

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

  computeSignature(input) {
    const safeInput = this.sanitizationConfig.enabled
      ? {
          ...input,
          url: this.sanitizer.sanitizeUrl(input.url),
          headers: this.sanitizer.sanitizeHeaders(input.headers),
          body: this.sanitizer.sanitizeBody(input.body ?? null)
        }
      : input;

    if (this.matchFn) {
      return this.matchFn(safeInput);
    }
    return this.matcher.computeSignature(safeInput);
  }

  normalizeRequest(input) {
    return this.matcher.normalizeRequest(input);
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

  _getCandidates(signature, sessionId) {
    const allForSig = this.fixtureBuckets.get(signature);
    if (!allForSig || allForSig.length === 0) {
      return [];
    }

    if (!this.statefulConfig.enabled || !this.statefulConfig.isolateSessions) {
      return sortCandidates(allForSig);
    }

    const sessionSpecific = allForSig.filter((item) => item.sessionId === sessionId);
    if (sessionSpecific.length > 0) {
      return sortCandidates(sessionSpecific);
    }

    const defaultId = this.statefulConfig.defaultSessionId;
    const shared = allForSig.filter(
      (item) => item.sessionId === undefined || item.sessionId === null || item.sessionId === defaultId
    );
    return sortCandidates(shared);
  }

  findMatch(input, options = {}) {
    const signature = this.computeSignature(input);
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const session = this.sessions.getOrCreateSession(sessionId);
    const candidates = this._getCandidates(signature, sessionId);

    const resolution = session.resolveMatch(signature, candidates, input, this.sequencingConfig);

    return {
      signature,
      entry: resolution.entry,
      sessionId,
      sequenceIndex: resolution.sequenceIndex,
      occurrence: resolution.occurrence,
      exhausted: resolution.exhausted,
      fallback: resolution.fallback,
      total: resolution.total
    };
  }

  notifyHit(entry, meta = {}) {
    this.stats.hits += 1;
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordHit(entry, meta);
    if (this.onReplay) {
      this.onReplay(entry, meta);
    }
  }

  notifyMiss(signature, request, meta = {}) {
    this.stats.misses += 1;
    const session = this.sessions.getOrCreateSession(meta.sessionId);
    session.recordMiss(signature, request, meta);
    if (this.onMiss) {
      this.onMiss(signature, request, meta);
    }
  }

  notifyPassthrough(options = {}) {
    this.stats.passthrough += 1;
    const session = this.sessions.getOrCreateSession(options.sessionId);
    session.recordPassthrough();
  }

  _insertEntry(entry) {
    const bucket = this.fixtureBuckets.get(entry.signature) ?? [];
    const entrySession = entry.sessionId ?? null;

    if (!this.sequencingConfig.enabled) {
      const existingIndex = bucket.findIndex((item) => (item.sessionId ?? null) === entrySession);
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
          (item.sessionId ?? null) === entrySession && item.sequenceIndex === entry.sequenceIndex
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
    const signature = this.computeSignature(input);
    const method = (input.method || "GET").toUpperCase();
    const sessionId = this.resolveSessionId(input, options.sessionId);
    const session = this.sessions.getOrCreateSession(sessionId);

    const { sequenceIndex, order } = session.nextRecordMetadata(
      signature,
      this.sequencingConfig.enabled
    );

    const isNonDefaultSession = sessionId !== this.statefulConfig.defaultSessionId;

    const rawEntry = {
      signature,
      recordedAt: new Date().toISOString(),
      ...(typeof durationMs === "number" ? { durationMs } : {}),
      ...(this.sequencingConfig.enabled ? { sequenceIndex, order } : {}),
      ...(isNonDefaultSession ? { sessionId } : {}),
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
  }

  getFixtures(options = {}) {
    const all = [];
    for (const bucket of this.fixtureBuckets.values()) {
      for (const entry of bucket) {
        if (options.sessionId !== undefined && (entry.sessionId ?? null) !== options.sessionId) {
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

  getStats() {
    return { ...this.stats };
  }

  resetStats() {
    this.stats = { hits: 0, misses: 0, recorded: 0, passthrough: 0 };
  }
}
