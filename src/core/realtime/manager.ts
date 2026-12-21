import { normalizeUrl, shouldInterceptUrl, type MatchingConfigInput } from "../normalize.js";
import type {
  Logger,
  MockReplayMode,
  NormalizedMatchingConfig,
  NormalizedRealtimeConfig,
  NormalizedSequencingConfig,
  NormalizedStatefulConfig,
  RealtimeConnectionHandle,
  RealtimeKind,
  RealtimeSessionInput,
  RealtimeSessionRecord,
  RealtimeSessionsInput,
  RealtimeStats,
  Sanitizer,
  UrlPattern
} from "../types.js";

function sortRealtimeSessions(sessions: readonly RealtimeSessionRecord[]): RealtimeSessionRecord[] {
  return [...sessions].sort((a, b) => {
    const seqA = typeof a.sequenceIndex === "number" ? a.sequenceIndex : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.sequenceIndex === "number" ? b.sequenceIndex : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const tA = a.recordedAt || "";
    const tB = b.recordedAt || "";
    return tA.localeCompare(tB);
  });
}

function normalizeRealtimeKind(kind: string): RealtimeKind {
  const k = String(kind || "").toLowerCase();
  if (k === "ws" || k === "websocket") return "websocket";
  if (k === "sse" || k === "eventsource") return "sse";
  return k as RealtimeKind;
}

export interface BuildRealtimeSignatureOptions {
  matching?: MatchingConfigInput;
  baseUrl?: string;
  protocols?: readonly string[];
}

/**
 * Builds a deterministic matching signature for a WebSocket or SSE connection URL.
 */
export function buildRealtimeSignature(
  kind: string,
  url: string,
  options: BuildRealtimeSignatureOptions & MatchingConfigInput = {}
): string {
  const normKind = normalizeRealtimeKind(kind);
  const prefix =
    normKind === "websocket" ? "WS" : normKind === "sse" ? "SSE" : String(normKind).toUpperCase();
  const normalizedUrl = normalizeUrl(url, options.matching ?? options);
  const protocols =
    Array.isArray(options.protocols) && options.protocols.length > 0
      ? `::${JSON.stringify([...(options.protocols as readonly string[])].sort())}`
      : "";
  return `${prefix}::${normalizedUrl}${protocols}`;
}

export interface RealtimeSessionManagerOptions {
  realtimeConfig: NormalizedRealtimeConfig;
  matchingConfig: NormalizedMatchingConfig;
  sequencingConfig: NormalizedSequencingConfig;
  statefulConfig: NormalizedStatefulConfig;
  sanitizer?: Sanitizer;
  logger?: Logger;
  baseUrl?: string;
  include?: readonly UrlPattern[];
  exclude?: readonly UrlPattern[];
  getMode: () => MockReplayMode;
  getActiveSessionId: () => string;
  getActiveScenario: () => string;
  initialSessions?: RealtimeSessionsInput;
}

export interface RealtimeFilterOptions {
  kind?: RealtimeKind | "ws" | "eventsource";
  sessionId?: string | null;
}

export interface RealtimeFindMatchOptions {
  protocols?: string[];
  sessionId?: string;
  scenario?: string;
}

export interface RealtimeMatchResult {
  signature: string;
  session: RealtimeSessionRecord | null;
  sequenceIndex: number;
}

/**
 * Manages recorded real-time (WebSocket & SSE) sessions, active connections,
 * replay sequencing, sanitization, stats, and deterministic cleanup.
 */
export class RealtimeSessionManager {
  readonly config: NormalizedRealtimeConfig;
  readonly matchingConfig: NormalizedMatchingConfig;
  readonly sequencingConfig: NormalizedSequencingConfig;
  readonly statefulConfig: NormalizedStatefulConfig;
  readonly sanitizer?: Sanitizer;
  readonly logger?: Logger;
  readonly baseUrl?: string;
  readonly globalInclude?: readonly UrlPattern[];
  readonly globalExclude?: readonly UrlPattern[];
  readonly getMode: () => MockReplayMode;
  readonly getActiveSessionId: () => string;
  readonly getActiveScenario: () => string;

  private readonly _buckets = new Map<string, RealtimeSessionRecord[]>();
  private readonly _replayCursors = new Map<string, number>();
  private readonly _recordCursors = new Map<string, number>();
  private _idCounter = 0;
  private readonly _activeConnections = new Set<RealtimeConnectionHandle>();
  private _stats = {
    wsRecorded: 0,
    wsReplayed: 0,
    wsMisses: 0,
    sseRecorded: 0,
    sseReplayed: 0,
    sseMisses: 0
  };

  constructor(options: RealtimeSessionManagerOptions) {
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

    if (options.initialSessions) {
      this.loadSessions(options.initialSessions);
    }
  }

  shouldIntercept(kind: RealtimeKind, url: string, protocols?: readonly string[]): boolean {
    if (!this.config.enabled) return false;
    const mode = this.getMode();
    if (mode === "passthrough") return false;

    const normKind = normalizeRealtimeKind(kind);
    const subCfg = normKind === "websocket" ? this.config.websocket : this.config.sse;
    if (!subCfg.enabled) return false;

    if (
      normKind === "websocket" &&
      this.config.websocket.excludeProtocols.length > 0 &&
      Array.isArray(protocols) &&
      (protocols as readonly string[]).some((p) =>
        this.config.websocket.excludeProtocols.includes(p)
      )
    ) {
      return false;
    }

    const include = subCfg.include !== undefined ? subCfg.include : this.globalInclude;
    const exclude = subCfg.exclude !== undefined ? subCfg.exclude : this.globalExclude;
    return shouldInterceptUrl(url, include, exclude, this.baseUrl);
  }

  computeSignature(kind: RealtimeKind, url: string, protocols?: readonly string[]): string {
    const safeUrl = this.sanitizer ? this.sanitizer.sanitizeUrl(url) : url;
    return buildRealtimeSignature(kind, safeUrl, {
      matching: this.matchingConfig,
      baseUrl: this.baseUrl,
      protocols
    });
  }

  private _sanitizeSession(session: RealtimeSessionRecord): RealtimeSessionRecord {
    if (!this.sanitizer || !this.sanitizer.config.enabled) {
      return session;
    }
    return this.sanitizer.sanitizeRealtimeSession(session);
  }

  private _insertSession(record: RealtimeSessionRecord): void {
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

  loadSessions(sessions?: RealtimeSessionsInput | null): void {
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

  getSessions(options: RealtimeFilterOptions = {}): RealtimeSessionRecord[] {
    const out: RealtimeSessionRecord[] = [];
    for (const bucket of this._buckets.values()) {
      for (const item of bucket) {
        if (
          options.kind &&
          normalizeRealtimeKind(item.kind) !== normalizeRealtimeKind(options.kind)
        ) {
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

  clearSessions(): void {
    this._buckets.clear();
    this._replayCursors.clear();
    this._recordCursors.clear();
  }

  private _getCandidates(
    signature: string,
    sessionId: string,
    scenario: string
  ): RealtimeSessionRecord[] {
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

  findMatch(
    kind: RealtimeKind,
    url: string,
    options: RealtimeFindMatchOptions = {}
  ): RealtimeMatchResult {
    const normKind = normalizeRealtimeKind(kind);
    const signature = this.computeSignature(normKind, url, options.protocols);
    const sessionId = options.sessionId ?? this.getActiveSessionId();
    const scenario = options.scenario ?? this.getActiveScenario();

    // First try exact signature (including subprotocols if specified), then fallback to URL-only signature
    let candidates = this._getCandidates(signature, sessionId, scenario);
    let matchedSignature = signature;

    if (
      candidates.length === 0 &&
      Array.isArray(options.protocols) &&
      options.protocols.length > 0
    ) {
      const urlOnlySig = this.computeSignature(normKind, url);
      candidates = this._getCandidates(urlOnlySig, sessionId, scenario);
      if (candidates.length > 0) {
        matchedSignature = urlOnlySig;
      }
    }

    if (candidates.length === 0) {
      if (normKind === "websocket") this._stats.wsMisses += 1;
      else this._stats.sseMisses += 1;

      const label = `${normKind === "websocket" ? "WS" : "SSE"} ${url}`;
      this.logger?.miss(label, "No recorded real-time session found.");
      if (this.config.onMiss) {
        this.config.onMiss(signature, { kind: normKind, url, protocols: options.protocols });
      }

      return { signature, session: null, sequenceIndex: -1 };
    }

    const cursorKey = `${sessionId}::${scenario}::${matchedSignature}`;
    const cursor = this._replayCursors.get(cursorKey) ?? 0;

    let selected: RealtimeSessionRecord;
    let selectedIndex: number;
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
    else this._stats.sseReplayed += 1;

    const label = `${normKind === "websocket" ? "WS" : "SSE"} ${url} (${selected.events.length} events)`;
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

  async recordSession(rawSession: RealtimeSessionInput): Promise<RealtimeSessionRecord> {
    const normKind = normalizeRealtimeKind(rawSession.kind);
    const sessionId = rawSession.sessionId ?? this.getActiveSessionId();
    const scenario = rawSession.scenario ?? this.getActiveScenario();
    const signature =
      rawSession.signature ||
      this.computeSignature(normKind, rawSession.url, rawSession.metadata?.protocols);

    const recordCursorKey = `${sessionId}::${scenario}::${signature}`;
    const existingById = rawSession.id ? this._findById(signature, rawSession.id) : null;
    let sequenceIndex: number;
    if (typeof rawSession.sequenceIndex === "number") {
      sequenceIndex = rawSession.sequenceIndex;
    } else if (existingById) {
      sequenceIndex = existingById.sequenceIndex ?? 0;
    } else {
      sequenceIndex = this.sequencingConfig.enabled
        ? (this._recordCursors.get(recordCursorKey) ?? 0)
        : 0;
      this._recordCursors.set(recordCursorKey, sequenceIndex + 1);
    }

    const isNonDefaultSession = sessionId !== this.statefulConfig.defaultSessionId;
    const isNonDefaultScenario = scenario !== "default";
    const id = rawSession.id || `${normKind}-${++this._idCounter}`;

    const isUpdate = this._findById(signature, id) !== null;
    const events = Array.isArray(rawSession.events) ? rawSession.events : [];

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
        eventCount: events.length
      },
      events
    });

    this._insertSession(record);

    if (!isUpdate) {
      if (normKind === "websocket") this._stats.wsRecorded += 1;
      else this._stats.sseRecorded += 1;

      const label = `${normKind === "websocket" ? "WS" : "SSE"} ${record.url} (${record.events.length} events)`;
      this.logger?.record(label);
    }

    if (this.config.onRecord) {
      await this.config.onRecord(record);
    }

    return record;
  }

  private _findById(signature: string, id: string): RealtimeSessionRecord | null {
    const bucket = this._buckets.get(signature);
    if (!bucket) return null;
    return bucket.find((item) => item.id === id) ?? null;
  }

  registerConnection(handle: RealtimeConnectionHandle): RealtimeConnectionHandle {
    this._activeConnections.add(handle);
    return handle;
  }

  unregisterConnection(handle: RealtimeConnectionHandle): void {
    this._activeConnections.delete(handle);
  }

  getActiveConnections(): RealtimeConnectionHandle[] {
    return Array.from(this._activeConnections);
  }

  stopAll(): void {
    const active = Array.from(this._activeConnections);
    for (const handle of active) {
      try {
        handle.stop();
      } catch {
        // Ignore cleanup errors on already-closed connections
      }
    }
    this._activeConnections.clear();
  }

  reset(): void {
    this.stopAll();
    this._replayCursors.clear();
  }

  setReplaySpeed(speed: number): void {
    if (speed === Infinity || speed === 0) {
      this.config.timing = "instant";
      this.config.speed = Infinity;
    } else if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
      this.config.speed = speed;
      this.config.timing = speed === 1 ? "realtime" : "accelerated";
    }
    for (const handle of this._activeConnections) {
      if (handle.scheduler) {
        handle.scheduler.setSpeed(speed);
      }
    }
  }

  getStats(): RealtimeStats {
    return { ...this._stats, activeConnections: this._activeConnections.size };
  }

  resetStats(): void {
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
