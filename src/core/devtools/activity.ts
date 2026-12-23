/**
 * Bounded, sanitized live activity monitor for Mock & Replay Harness DevTools.
 * Captures replay, record, miss, passthrough, chaos injection, strict violation,
 * override, and real-time events without unbounded memory growth.
 * Browser-safe: zero Node.js built-ins.
 */

import { cloneDeep } from "../shared.js";
import type {
  ActivityEvent,
  ActivityEventKind,
  ProtocolName,
  RealtimeKind,
  Sanitizer
} from "../types.js";

export interface ActivityFilterOptions {
  kind?: ActivityEventKind;
  protocol?: ProtocolName | RealtimeKind;
  method?: string;
  status?: number;
  search?: string;
  chaosOnly?: boolean;
  errorsOnly?: boolean;
  limit?: number;
}

export type ActivityListener = (event: ActivityEvent) => void;

export class ActivityMonitor {
  private readonly _maxEntries: number;
  private readonly _sanitizer?: Sanitizer;
  private _entries: ActivityEvent[] = [];
  private readonly _listeners = new Set<ActivityListener>();
  private _counter = 0;

  constructor(options: { maxEntries?: number; sanitizer?: Sanitizer } = {}) {
    this._maxEntries =
      typeof options.maxEntries === "number" && options.maxEntries > 0 ? options.maxEntries : 500;
    this._sanitizer = options.sanitizer;
  }

  record(input: Omit<ActivityEvent, "id" | "timestamp">): ActivityEvent {
    const safeUrl = this._sanitizer ? this._sanitizer.sanitizeUrl(input.url) : input.url;
    const safeError =
      input.error && this._sanitizer ? this._sanitizer.sanitizeString(input.error) : input.error;
    const safeRequest = input.request
      ? this._sanitizer
        ? {
            ...input.request,
            url: this._sanitizer.sanitizeUrl(input.request.url),
            headers: this._sanitizer.sanitizeHeaders(input.request.headers),
            body: this._sanitizer.sanitizeBody(input.request.body)
          }
        : cloneDeep(input.request)
      : undefined;
    const safeResponse = input.response
      ? this._sanitizer
        ? {
            ...input.response,
            headers: this._sanitizer.sanitizeHeaders(input.response.headers),
            body: this._sanitizer.sanitizeBody(input.response.body)
          }
        : cloneDeep(input.response)
      : undefined;

    const event: ActivityEvent = {
      ...input,
      id: `act-${++this._counter}`,
      timestamp: new Date().toISOString(),
      url: safeUrl,
      ...(safeError !== undefined ? { error: safeError } : {}),
      ...(safeRequest !== undefined ? { request: safeRequest } : {}),
      ...(safeResponse !== undefined ? { response: safeResponse } : {})
    };

    this._entries.push(event);
    if (this._entries.length > this._maxEntries) {
      this._entries.shift();
    }

    for (const listener of Array.from(this._listeners)) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so core harness traffic is never interrupted
      }
    }

    return event;
  }

  getEvents(filter: ActivityFilterOptions = {}): ActivityEvent[] {
    let result = this._entries;

    if (filter.kind) {
      result = result.filter((e) => e.kind === filter.kind);
    }
    if (filter.protocol) {
      result = result.filter((e) => e.protocol === filter.protocol);
    }
    if (filter.method) {
      const targetMethod = filter.method.toUpperCase();
      result = result.filter((e) => e.method?.toUpperCase() === targetMethod);
    }
    if (filter.status !== undefined) {
      result = result.filter((e) => e.status === filter.status);
    }
    if (filter.chaosOnly) {
      result = result.filter((e) => e.kind === "chaos" || Boolean(e.chaosScenario));
    }
    if (filter.errorsOnly) {
      result = result.filter(
        (e) =>
          e.kind === "miss" ||
          e.kind === "strict-violation" ||
          Boolean(e.error) ||
          (typeof e.status === "number" && e.status >= 400)
      );
    }
    if (filter.search && filter.search.trim() !== "") {
      const needle = filter.search.trim().toLowerCase();
      result = result.filter(
        (e) =>
          e.url.toLowerCase().includes(needle) ||
          (e.method && e.method.toLowerCase().includes(needle)) ||
          (e.error && e.error.toLowerCase().includes(needle)) ||
          (e.chaosScenario && e.chaosScenario.toLowerCase().includes(needle)) ||
          (e.signature && e.signature.toLowerCase().includes(needle))
      );
    }

    if (typeof filter.limit === "number" && filter.limit >= 0) {
      result = result.slice(-filter.limit);
    }

    return result.map((e) => cloneDeep(e));
  }

  size(): number {
    return this._entries.length;
  }

  clear(): void {
    this._entries = [];
  }

  subscribe(listener: ActivityListener): () => void {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }
}
