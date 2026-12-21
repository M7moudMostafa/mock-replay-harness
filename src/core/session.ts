import { normalizeHeaders } from "./shared.js";
import type {
  FixtureEntry,
  HitNotificationMeta,
  MissNotificationMeta,
  NormalizedSequencingConfig,
  RequestInput,
  SessionHistoryEntry,
  SessionStats
} from "./types.js";

export interface ReplaySessionOptions {
  recordHistory?: boolean;
}

export interface SessionManagerOptions {
  defaultSessionId?: string;
  recordHistory?: boolean;
}

export interface SequenceResolution {
  entry: FixtureEntry | null;
  exhausted: boolean;
  fallback: boolean;
  occurrence: number;
  sequenceIndex: number;
  total: number;
}

/**
 * Isolated stateful replay session.
 * Maintains its own per-signature sequence cursors, recording counters,
 * interaction history, custom state bag, and stats with zero global mutable state.
 */
export class ReplaySession {
  readonly id: string;
  private readonly _recordHistory: boolean;
  private readonly _cursors = new Map<string, number>();
  private readonly _recordCursors = new Map<string, number>();
  private _recordOrder = 0;
  private _history: SessionHistoryEntry[] = [];
  private readonly _state = new Map<string, unknown>();
  private _stats: SessionStats = {
    hits: 0,
    misses: 0,
    recorded: 0,
    passthrough: 0,
    exhausted: 0
  };

  constructor(id: string, options: ReplaySessionOptions = {}) {
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error("[Mock & Replay Harness] Session id must be a non-empty string.");
    }
    this.id = id;
    this._recordHistory = options.recordHistory ?? true;
  }

  /**
   * Returns the current replay occurrence count (number of prior matches) for a signature.
   */
  getOccurrenceCount(signature: string): number {
    return this._cursors.get(signature) ?? 0;
  }

  /**
   * Allocates the next recording sequence metadata for a signature within this session.
   */
  nextRecordMetadata(
    signature: string,
    sequencingEnabled: boolean
  ): { sequenceIndex: number; order: number } {
    const order = this._recordOrder;
    this._recordOrder += 1;

    if (!sequencingEnabled) {
      this._recordCursors.set(signature, 1);
      return { sequenceIndex: 0, order };
    }

    const sequenceIndex = this._recordCursors.get(signature) ?? 0;
    this._recordCursors.set(signature, sequenceIndex + 1);
    return { sequenceIndex, order };
  }

  /**
   * Resolves the appropriate fixture entry from an ordered list of candidates
   * according to sequencing rules and this session's current cursor state.
   */
  resolveMatch(
    signature: string,
    entries: readonly FixtureEntry[],
    request: RequestInput,
    sequencingConfig: NormalizedSequencingConfig
  ): SequenceResolution {
    if (entries.length === 0) {
      return {
        entry: null,
        exhausted: false,
        fallback: false,
        occurrence: this.getOccurrenceCount(signature) + 1,
        sequenceIndex: -1,
        total: 0
      };
    }

    const cursor = this._cursors.get(signature) ?? 0;
    const occurrence = cursor + 1;

    if (!sequencingConfig.enabled) {
      this._cursors.set(signature, cursor + 1);
      return {
        entry: entries[0],
        exhausted: false,
        fallback: false,
        occurrence,
        sequenceIndex: 0,
        total: entries.length
      };
    }

    if (cursor < entries.length) {
      this._cursors.set(signature, cursor + 1);
      return {
        entry: entries[cursor],
        exhausted: false,
        fallback: false,
        occurrence,
        sequenceIndex: cursor,
        total: entries.length
      };
    }

    // Sequence exhausted
    this._cursors.set(signature, cursor + 1);
    this._stats.exhausted += 1;

    const strategy = sequencingConfig.onExhausted;

    if (strategy === "repeat-last") {
      const lastIndex = entries.length - 1;
      return {
        entry: entries[lastIndex],
        exhausted: true,
        fallback: false,
        occurrence,
        sequenceIndex: lastIndex,
        total: entries.length
      };
    }

    if (strategy === "cycle") {
      const cycleIndex = cursor % entries.length;
      return {
        entry: entries[cycleIndex],
        exhausted: true,
        fallback: false,
        occurrence,
        sequenceIndex: cycleIndex,
        total: entries.length
      };
    }

    if (strategy === "fallback" && sequencingConfig.fallbackResponse) {
      const rawFallback =
        typeof sequencingConfig.fallbackResponse === "function"
          ? sequencingConfig.fallbackResponse(request, {
              sessionId: this.id,
              signature,
              occurrence,
              total: entries.length
            })
          : sequencingConfig.fallbackResponse;

      if (rawFallback) {
        const syntheticEntry: FixtureEntry = {
          signature,
          sessionId: this.id,
          sequenceIndex: -1,
          fallback: true,
          recordedAt: new Date().toISOString(),
          request: {
            method: (request.method || "GET").toUpperCase(),
            url: request.url,
            headers: normalizeHeaders(request.headers),
            body: request.body ?? null
          },
          response: {
            status: rawFallback.status ?? 200,
            statusText: rawFallback.statusText ?? "OK",
            headers: rawFallback.headers ?? {},
            body: rawFallback.body ?? null,
            ...(rawFallback.contentType ? { contentType: rawFallback.contentType } : {})
          }
        };
        return {
          entry: syntheticEntry,
          exhausted: true,
          fallback: true,
          occurrence,
          sequenceIndex: -1,
          total: entries.length
        };
      }
    }

    // "error" strategy (or "fallback" with no fallbackResponse)
    return {
      entry: null,
      exhausted: true,
      fallback: false,
      occurrence,
      sequenceIndex: -1,
      total: entries.length
    };
  }

  recordHit(entry: FixtureEntry, meta: HitNotificationMeta = {}): void {
    this._stats.hits += 1;
    if (this._recordHistory) {
      this._history.push({
        type: "replay",
        sessionId: this.id,
        signature: entry.signature,
        method: entry.request.method || meta.method || "GET",
        url: meta.url || entry.request.url,
        status: entry.response.status,
        sequenceIndex: meta.sequenceIndex ?? entry.sequenceIndex ?? 0,
        occurrence: meta.occurrence ?? 1,
        exhausted: Boolean(meta.exhausted),
        fallback: Boolean(meta.fallback),
        timestamp: new Date().toISOString()
      });
    }
  }

  recordMiss(signature: string, request: RequestInput, meta: MissNotificationMeta = {}): void {
    this._stats.misses += 1;
    if (this._recordHistory) {
      this._history.push({
        type: "miss",
        sessionId: this.id,
        signature,
        method: (request.method || "GET").toUpperCase(),
        url: request.url,
        status: null,
        sequenceIndex: -1,
        occurrence: meta.occurrence ?? 1,
        exhausted: Boolean(meta.exhausted),
        fallback: false,
        timestamp: new Date().toISOString()
      });
    }
  }

  recordCapture(entry: FixtureEntry): void {
    this._stats.recorded += 1;
    if (this._recordHistory) {
      this._history.push({
        type: "record",
        sessionId: this.id,
        signature: entry.signature,
        method: entry.request.method,
        url: entry.request.url,
        status: entry.response.status,
        sequenceIndex: entry.sequenceIndex ?? 0,
        occurrence: (entry.sequenceIndex ?? 0) + 1,
        exhausted: false,
        fallback: false,
        timestamp: entry.recordedAt
      });
    }
  }

  recordPassthrough(): void {
    this._stats.passthrough += 1;
  }

  /**
   * Resets replay sequence cursor(s) without clearing custom state or history.
   */
  resetSequence(signature?: string): void {
    if (signature !== undefined) {
      this._cursors.delete(signature);
    } else {
      this._cursors.clear();
    }
  }

  /**
   * Resets all replay state for this session (cursors, recording counters, history, custom state, stats).
   */
  reset(): void {
    this._cursors.clear();
    this._recordCursors.clear();
    this._recordOrder = 0;
    this._history = [];
    this._state.clear();
    this._stats = {
      hits: 0,
      misses: 0,
      recorded: 0,
      passthrough: 0,
      exhausted: 0
    };
  }

  getHistory(): SessionHistoryEntry[] {
    return this._history.map((item) => ({ ...item }));
  }

  getStats(): SessionStats {
    return { ...this._stats };
  }

  getState(): Record<string, unknown>;
  getState<T = unknown>(key: string): T | undefined;
  getState<T = unknown>(key?: string): Record<string, unknown> | T | undefined {
    if (key === undefined) {
      return Object.fromEntries(this._state.entries());
    }
    return this._state.get(key) as T | undefined;
  }

  setState(key: string, value: unknown): void {
    this._state.set(key, value);
  }

  deleteState(key: string): boolean {
    return this._state.delete(key);
  }
}

/**
 * Manages multiple isolated ReplaySession instances for a single MockReplayEngine.
 */
export class SessionManager {
  readonly defaultSessionId: string;
  readonly recordHistory: boolean;
  private readonly _sessions = new Map<string, ReplaySession>();
  private _activeSessionId: string;
  private _autoIdCounter = 0;

  constructor(options: SessionManagerOptions = {}) {
    this.defaultSessionId = options.defaultSessionId ?? "default";
    this.recordHistory = options.recordHistory ?? true;
    this._activeSessionId = this.defaultSessionId;

    this.createSession(this.defaultSessionId);
  }

  createSession(sessionId?: string, options: ReplaySessionOptions = {}): ReplaySession {
    const id = sessionId ?? `session-${++this._autoIdCounter}`;
    const existing = this._sessions.get(id);
    if (existing) {
      return existing;
    }
    const session = new ReplaySession(id, {
      recordHistory: options.recordHistory ?? this.recordHistory
    });
    this._sessions.set(id, session);
    return session;
  }

  getSession(sessionId?: string): ReplaySession | null {
    const id = sessionId ?? this._activeSessionId;
    return this._sessions.get(id) ?? null;
  }

  getOrCreateSession(sessionId?: string): ReplaySession {
    const id = sessionId ?? this._activeSessionId;
    return this._sessions.get(id) ?? this.createSession(id);
  }

  getActiveSessionId(): string {
    return this._activeSessionId;
  }

  getActiveSession(): ReplaySession {
    return this.getOrCreateSession(this._activeSessionId);
  }

  setActiveSession(sessionId: string): ReplaySession {
    const session = this.getOrCreateSession(sessionId);
    this._activeSessionId = session.id;
    return session;
  }

  listSessions(): string[] {
    return Array.from(this._sessions.keys());
  }

  resetSession(sessionId?: string): boolean {
    const session = this.getSession(sessionId);
    if (session) {
      session.reset();
      return true;
    }
    return false;
  }

  resetSequence(signature?: string, sessionId?: string): boolean {
    const session = this.getSession(sessionId);
    if (session) {
      session.resetSequence(signature);
      return true;
    }
    return false;
  }

  resetAll(): void {
    for (const session of this._sessions.values()) {
      session.reset();
    }
  }

  deleteSession(sessionId: string): boolean {
    if (sessionId === this.defaultSessionId) {
      this.resetSession(sessionId);
      return false;
    }
    const deleted = this._sessions.delete(sessionId);
    if (this._activeSessionId === sessionId) {
      this._activeSessionId = this.defaultSessionId;
    }
    return deleted;
  }
}
