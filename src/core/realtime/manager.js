import { normalizeUrl, shouldInterceptUrl } from "../normalize.js";

function sortRealtimeSessions(sessions) {
  return [...sessions].sort((a, b) => {
    const seqA = typeof a.sequenceIndex === "number" ? a.sequenceIndex : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.sequenceIndex === "number" ? b.sequenceIndex : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const tA = a.recordedAt || "";
    const tB = b.recordedAt || "";
    return tA.localeCompare(tB);
  });
}

function normalizeRealtimeKind(kind) {
  const k = String(kind || "").toLowerCase();
  if (k === "ws" || k === "websocket") return "websocket";
  if (k === "sse" || k === "eventsource") return "sse";
  return k;
}

/**
 * Builds a deterministic matching signature for a WebSocket or SSE connection URL.
 */
export function buildRealtimeSignature(kind, url, options = {}) {
  const normKind = normalizeRealtimeKind(kind);
  const prefix = normKind === "websocket" ? "WS" : normKind === "sse" ? "SSE" : normKind.toUpperCase();
  const normalizedUrl = normalizeUrl(url, options.matching || options);
  const protocols = Array.isArray(options.protocols) && options.protocols.length > 0
    ? `::${JSON.stringify([...options.protocols].sort())}`
    : "";
  return `${prefix}::${normalizedUrl}${protocols}`;
}

/**
 * Manages recorded real-time (WebSocket & SSE) sessions, active connections,
 * replay sequencing, sanitization, stats, and deterministic cleanup.
 */
export class RealtimeSessionManager {
  constructor(options = {}) {
    this.config = options.realtimeConfig;
    this.matchingConfig = options.matchingConfig;
    this.sequencingConfig = options.sequencingConfig;
    this.statefulConfig = options.statefulConfig;
    this.sanitizer = options.sanitizer;
    this.logger = options.logger;
    this.baseUrl = options.baseUrl;
    this.globalInclude = options.include;
    this.globalExclude = options.exclude;
    this.getMode = options.getMode;
    this.getActiveSessionId = options.getActiveSessionId;
    this.getActiveScenario = options.getActiveScenario;

    // Map<signature, RealtimeSessionRecord[]>
    this._buckets = new Map();
    // Map<cursorKey, number>
    this._replayCursors = new Map();
    this._recordCursors = new Map();
    this._idCounter = 0;

    // Track all active recording/replaying connection handles for leak-free cleanup
    this._activeConnections = new Set();

    this._stats = {
      wsRecorded: 0,
      wsReplayed: 0,
      wsMisses: 0,
      sseRecorded: 0,
      sseReplayed: 0,
      sseMisses: 0
    };

    if (options.initialSessions) {
      this.loadSessions(options.initialSessions);
    }
  }

  shouldIntercept(kind, url, protocols) {
    if (!this.config.enabled) return false;
    const mode = this.getMode();
    if (mode === "passthrough") return false;

    const normKind = normalizeRealtimeKind(kind);
    const subCfg = normKind === "websocket" ? this.config.websocket : this.config.sse;
    if (!subCfg || !subCfg.enabled) return false;

    if (
      normKind === "websocket" &&
      Array.isArray(subCfg.excludeProtocols) &&
      subCfg.excludeProtocols.length > 0 &&
      Array.isArray(protocols) &&
      protocols.some((p) => subCfg.excludeProtocols.includes(p))
    ) {
      return false;
    }

    const include = subCfg.include !== undefined ? subCfg.include : this.globalInclude;
    const exclude = subCfg.exclude !== undefined ? subCfg.exclude : this.globalExclude;
    return shouldInterceptUrl(url, include, exclude, this.baseUrl);
  }

  computeSignature(kind, url, protocols) {
    const safeUrl = this.sanitizer ? this.sanitizer.sanitizeUrl(url) : url;
    return buildRealtimeSignature(kind, safeUrl, {
      matching: this.matchingConfig,
      baseUrl: this.baseUrl,
      protocols
    });
  }

  _sanitizeSession(session) {
    if (!this.sanitizer || !this.sanitizer.config.enabled) {
      return session;
    }

    const sanitizedUrl = this.sanitizer.sanitizeUrl(session.url);
    const sanitizedEvents = Array.isArray(session.events)
      ? session.events.map((ev) => {
          const copy = { ...ev };
          if (copy.dataType !== "binary" && typeof copy.data === "string") {
            copy.data = this.sanitizer.sanitizeBody(copy.data);
          }
          if (typeof copy.reason === "string") {
            copy.reason = this.sanitizer.sanitizeString(copy.reason);
          }
          return copy;
        })
      : [];

    return {
      ...session,
      url: sanitizedUrl,
      signature: this.sanitizer.sanitizeString(session.signature),
      events: sanitizedEvents
    };
  }

  _insertSession(record) {
    const bucket = this._buckets.get(record.signature) ?? [];
    const sessId = record.sessionId ?? null;
    const scen = record.scenario ?? null;

    if (typeof record.sequenceIndex === "number") {
      const idx = bucket.findIndex(
        (item) =>
          (item.sessionId ?? null) === sessId &&
          (item.scenario ?? null) === scen &&
          item.sequenceIndex === record.sequenceIndex
      );
      if (idx >= 0) {
        bucket[idx] = record;
      } else {
        bucket.push(record);
      }
    } else if (record.id) {
      const idx = bucket.findIndex((item) => item.id === record.id);
      if (idx >= 0) {
        bucket[idx] = record;
      } else {
        bucket.push(record);
      }
    } else {
      bucket.push(record);
    }

    this._buckets.set(record.signature, bucket);
  }

  loadSessions(sessions) {
    if (!sessions) return;
    const list = Array.isArray(sessions)
      ? sessions
      : Array.isArray(sessions.realtimeSessions)
        ? sessions.realtimeSessions
        : [];
    for (const item of list) {
      if (item && typeof item.signature === "string") {
        this._insertSession(item);
      }
    }
  }

  getSessions(options = {}) {
    const out = [];
    for (const bucket of this._buckets.values()) {
      for (const item of bucket) {
        if (options.kind && normalizeRealtimeKind(item.kind) !== normalizeRealtimeKind(options.kind)) {
          continue;
        }
        if (options.sessionId !== undefined && (item.sessionId ?? null) !== options.sessionId) {
          continue;
        }
        out.push(item);
      }
    }
    return out;
  }

  clearSessions() {
    this._buckets.clear();
    this._replayCursors.clear();
    this._recordCursors.clear();
  }

  _getCandidates(signature, sessionId, scenario) {
    const all = this._buckets.get(signature);
    if (!all || all.length === 0) return [];

    let filtered = all;
    if (this.statefulConfig.enabled && this.statefulConfig.isolateSessions) {
      const specific = all.filter((s) => s.sessionId === sessionId);
      if (specific.length > 0) {
        filtered = specific;
      } else {
        const defaultId = this.statefulConfig.defaultSessionId;
        filtered = all.filter(
          (s) => s.sessionId === undefined || s.sessionId === null || s.sessionId === defaultId
        );
      }
    }

    const targetScenario = scenario || "default";
    if (targetScenario !== "default") {
      const scenMatches = filtered.filter((s) => s.scenario === targetScenario);
      if (scenMatches.length > 0) {
        return sortRealtimeSessions(scenMatches);
      }
    }

    const defaultScen = filtered.filter(
      (s) => s.scenario === undefined || s.scenario === null || s.scenario === "default"
    );
    return sortRealtimeSessions(defaultScen);
  }

  findMatch(kind, url, options = {}) {
    const normKind = normalizeRealtimeKind(kind);
    const signature = this.computeSignature(normKind, url, options.protocols);
    const sessionId = options.sessionId ?? this.getActiveSessionId();
    const scenario = options.scenario ?? this.getActiveScenario();

    // First try exact signature (including subprotocols if specified), then fallback to URL-only signature
    let candidates = this._getCandidates(signature, sessionId, scenario);
    let matchedSignature = signature;

    if (candidates.length === 0 && Array.isArray(options.protocols) && options.protocols.length > 0) {
      const urlOnlySig = this.computeSignature(normKind, url);
      candidates = this._getCandidates(urlOnlySig, sessionId, scenario);
      if (candidates.length > 0) {
        matchedSignature = urlOnlySig;
      }
    }

    if (candidates.length === 0) {
      if (normKind === "websocket") this._stats.wsMisses += 1;
      else if (normKind === "sse") this._stats.sseMisses += 1;

      const label = `${normKind === "websocket" ? "WS" : "SSE"} ${url}`;
      this.logger?.miss(label, "No recorded real-time session found.");
      if (this.config.onMiss) {
        this.config.onMiss(signature, { kind: normKind, url, protocols: options.protocols });
      }

      return { signature, session: null, sequenceIndex: -1 };
    }

    const cursorKey = `${sessionId}::${scenario}::${matchedSignature}`;
    const cursor = this._replayCursors.get(cursorKey) ?? 0;

    let selected;
    let selectedIndex;
    if (cursor < candidates.length) {
      selected = candidates[cursor];
      selectedIndex = cursor;
    } else if (this.sequencingConfig.onExhausted === "cycle") {
      selectedIndex = cursor % candidates.length;
      selected = candidates[selectedIndex];
    } else {
      selectedIndex = candidates.length - 1;
      selected = candidates[selectedIndex];
    }
    this._replayCursors.set(cursorKey, cursor + 1);

    if (normKind === "websocket") this._stats.wsReplayed += 1;
    else if (normKind === "sse") this._stats.sseReplayed += 1;

    const label = `${normKind === "websocket" ? "WS" : "SSE"} ${url} (${selected.events?.length ?? 0} events)`;
    this.logger?.replay(label);

    if (this.config.onReplay) {
      this.config.onReplay(selected, { sessionId, scenario, sequenceIndex: selectedIndex });
    }

    return {
      signature: matchedSignature,
      session: selected,
      sequenceIndex: selectedIndex
    };
  }

  async recordSession(rawSession) {
    const normKind = normalizeRealtimeKind(rawSession.kind);
    const sessionId = rawSession.sessionId ?? this.getActiveSessionId();
    const scenario = rawSession.scenario ?? this.getActiveScenario();
    const signature =
      rawSession.signature ||
      this.computeSignature(normKind, rawSession.url, rawSession.metadata?.protocols);

    const recordCursorKey = `${sessionId}::${scenario}::${signature}`;
    let sequenceIndex;
    if (typeof rawSession.sequenceIndex === "number") {
      sequenceIndex = rawSession.sequenceIndex;
    } else if (rawSession.id && this._hasSessionId(signature, rawSession.id)) {
      const existing = this._findById(signature, rawSession.id);
      sequenceIndex = existing?.sequenceIndex ?? 0;
    } else {
      sequenceIndex = this.sequencingConfig.enabled
        ? (this._recordCursors.get(recordCursorKey) ?? 0)
        : 0;
      this._recordCursors.set(recordCursorKey, sequenceIndex + 1);
    }

    const isNonDefaultSession = sessionId !== this.statefulConfig.defaultSessionId;
    const isNonDefaultScenario = scenario !== "default";
    const id = rawSession.id || `${normKind}-${++this._idCounter}`;

    const isUpdate = this._hasSessionId(signature, id);

    const record = this._sanitizeSession({
      id,
      kind: normKind,
      signature,
      url: rawSession.url,
      recordedAt: rawSession.recordedAt || new Date().toISOString(),
      ...(typeof rawSession.durationMs === "number" ? { durationMs: rawSession.durationMs } : {}),
      sequenceIndex,
      ...(isNonDefaultSession ? { sessionId } : {}),
      ...(isNonDefaultScenario ? { scenario } : {}),
      metadata: {
        ...(rawSession.metadata || {}),
        eventCount: Array.isArray(rawSession.events) ? rawSession.events.length : 0
      },
      events: Array.isArray(rawSession.events) ? rawSession.events : []
    });

    this._insertSession(record);

    if (!isUpdate) {
      if (normKind === "websocket") this._stats.wsRecorded += 1;
      else if (normKind === "sse") this._stats.sseRecorded += 1;

      const label = `${normKind === "websocket" ? "WS" : "SSE"} ${record.url} (${record.events.length} events)`;
      this.logger?.record(label);
    }

    if (this.config.onRecord) {
      await this.config.onRecord(record);
    }

    return record;
  }

  _hasSessionId(signature, id) {
    const bucket = this._buckets.get(signature);
    if (!bucket) return false;
    return bucket.some((item) => item.id === id);
  }

  _findById(signature, id) {
    const bucket = this._buckets.get(signature);
    if (!bucket) return null;
    return bucket.find((item) => item.id === id) ?? null;
  }

  registerConnection(handle) {
    this._activeConnections.add(handle);
    return handle;
  }

  unregisterConnection(handle) {
    this._activeConnections.delete(handle);
  }

  getActiveConnections() {
    return Array.from(this._activeConnections);
  }

  stopAll() {
    const active = Array.from(this._activeConnections);
    for (const handle of active) {
      try {
        if (typeof handle.stop === "function") {
          handle.stop();
        } else if (typeof handle.close === "function") {
          handle.close();
        }
      } catch {
        // Ignore cleanup errors on already-closed connections
      }
    }
    this._activeConnections.clear();
  }

  reset() {
    this.stopAll();
    this._replayCursors.clear();
  }

  setReplaySpeed(speed) {
    if (speed === Infinity || speed === 0) {
      this.config.timing = "instant";
      this.config.speed = Infinity;
    } else if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
      this.config.speed = speed;
      this.config.timing = speed === 1 ? "realtime" : "accelerated";
    }
    for (const handle of this._activeConnections) {
      if (handle.scheduler && typeof handle.scheduler.setSpeed === "function") {
        handle.scheduler.setSpeed(speed);
      }
    }
  }

  getStats() {
    return { ...this._stats, activeConnections: this._activeConnections.size };
  }

  resetStats() {
    this._stats = {
      wsRecorded: 0,
      wsReplayed: 0,
      wsMisses: 0,
      sseRecorded: 0,
      sseReplayed: 0,
      sseMisses: 0
    };
  }
}
