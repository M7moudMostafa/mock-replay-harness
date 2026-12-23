/**
 * Pure Node.js real-time (WebSocket & SSE) replay and recording utilities
 * requiring zero browser/DOM dependencies (`window`, `document`, `happy-dom`, `jsdom`).
 */

import {
  CompatEventRegistry,
  createCompatEvent,
  createCompatMessageEvent,
  extractUrlOrigin,
  type CompatEvent,
  type CompatEventListener,
  type ListenerOptions
} from "../browser/events.js";
import type { MockReplayEngine } from "../core/engine.js";
import { RealtimeScheduler } from "../core/realtime/scheduler.js";
import { createSSEParser } from "../core/realtime/sse-parser.js";
import { buildRealtimeMissStrictViolation } from "../core/strict.js";
import {
  MockReplayStrictError,
  type RealtimeEvent,
  type RealtimeKind,
  type RealtimeSessionRecord,
  type RealtimeTimingMode
} from "../core/types.js";

/**
 * Creates a lightweight replay-only WebSocket constructor stub for Node.js runtimes
 * (such as Node.js 18/20) where `globalThis.WebSocket` is absent. When wrapped by
 * `installWebSocketHarness()`, offline replay & strict mode work cleanly without a browser.
 */
export function createNodeReplayWebSocketClass(): typeof WebSocket {
  class NodeReplayWebSocketStub {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    constructor(url: string | URL) {
      throw new Error(
        `[Mock & Replay Harness] Native WebSocket is not available in this Node.js runtime to open a live connection to ${String(url)}. Use replay/strict mode with recorded sessions or Node.js 22+.`
      );
    }
  }

  return NodeReplayWebSocketStub as unknown as typeof WebSocket;
}

type NodeSSEHandler = ((this: unknown, ev: Event) => unknown) | null;

/**
 * Creates a zero-dependency EventSource class backed by Node.js `fetch` + `createSSEParser`.
 * Enables both live SSE recording and offline SSE replay directly in Node.js without a browser.
 */
export function createNodeFetchEventSourceClass(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): typeof EventSource {
  class NodeFetchEventSource {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;

    readonly url: string;
    readonly withCredentials: boolean;
    readyState: number;
    onopen: NodeSSEHandler = null;
    onmessage: NodeSSEHandler = null;
    onerror: NodeSSEHandler = null;

    private readonly _events = new CompatEventRegistry();
    private _abortController: AbortController | null = null;

    constructor(url: string | URL, init: EventSourceInit = {}) {
      this.url = String(url);
      this.withCredentials = Boolean(init.withCredentials);
      this.readyState = NodeFetchEventSource.CONNECTING;
      void this._connect();
    }

    addEventListener(
      type: string,
      listener: CompatEventListener | null | undefined,
      options?: ListenerOptions
    ): void {
      this._events.add(type, listener, options);
    }

    removeEventListener(type: string, listener: CompatEventListener | null | undefined): void {
      this._events.remove(type, listener);
    }

    dispatchEvent(event: Event): boolean {
      if (event.type === "open" && typeof this.onopen === "function") {
        this.onopen.call(this, event);
      } else if (event.type === "message" && typeof this.onmessage === "function") {
        this.onmessage.call(this, event);
      } else if (event.type === "error" && typeof this.onerror === "function") {
        this.onerror.call(this, event);
      }
      this._events.dispatch(this, event as unknown as CompatEvent);
      return true;
    }

    private async _connect(): Promise<void> {
      this._abortController = new AbortController();
      const headers: Record<string, string> = { Accept: "text/event-stream" };

      try {
        const res = await fetchImpl(this.url, {
          headers,
          signal: this._abortController.signal
        });
        if (this.readyState === NodeFetchEventSource.CLOSED) return;
        if (!res.ok || !res.body) {
          this.readyState = NodeFetchEventSource.CLOSED;
          this.dispatchEvent(createCompatEvent("error"));
          return;
        }

        this.readyState = NodeFetchEventSource.OPEN;
        this.dispatchEvent(createCompatEvent("open"));

        const origin = extractUrlOrigin(this.url, "http://localhost");
        const parser = createSSEParser((evt) => {
          if (this.readyState === NodeFetchEventSource.CLOSED) return;
          this.dispatchEvent(createCompatMessageEvent(evt.type, evt.data, origin, evt.lastEventId));
        });

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        while (this.readyState !== NodeFetchEventSource.CLOSED) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.feed(decoder.decode(value, { stream: true }));
        }
        parser.flush();

        if (this.readyState !== NodeFetchEventSource.CLOSED) {
          this.readyState = NodeFetchEventSource.CLOSED;
          this.dispatchEvent(createCompatEvent("error"));
        }
      } catch {
        if (this.readyState !== NodeFetchEventSource.CLOSED) {
          this.readyState = NodeFetchEventSource.CLOSED;
          this.dispatchEvent(createCompatEvent("error"));
        }
      }
    }

    close(): void {
      if (this.readyState === NodeFetchEventSource.CLOSED) return;
      this.readyState = NodeFetchEventSource.CLOSED;
      this._abortController?.abort();
      this._abortController = null;
    }
  }

  return NodeFetchEventSource as unknown as typeof EventSource;
}

export interface NodeRealtimeReplayOptions {
  protocols?: string[];
  sessionId?: string;
  scenario?: string;
  timing?: RealtimeTimingMode;
  speed?: number;
  maxDelayMs?: number | null;
  autoStart?: boolean;
  onEvent?: (event: RealtimeEvent, index: number) => void;
}

export interface NodeRealtimeReplayResult {
  matched: boolean;
  signature: string;
  session: RealtimeSessionRecord | null;
  events: RealtimeEvent[];
  scheduler: RealtimeScheduler | null;
  done: Promise<RealtimeEvent[]>;
  stop(): void;
}

/**
 * Replays a recorded WebSocket or SSE session directly in Node.js without requiring
 * browser globals (`WebSocket` / `EventSource` / `window`).
 */
export function replayRealtimeInNode(
  engine: MockReplayEngine,
  kind: RealtimeKind,
  url: string,
  options: NodeRealtimeReplayOptions = {}
): NodeRealtimeReplayResult {
  const match = engine.realtime.findMatch(kind, url, {
    protocols: options.protocols,
    sessionId: options.sessionId,
    scenario: options.scenario
  });

  if (!match.session) {
    if (engine.isStrictMode() && engine.strictConfig.failOnRealtimeMiss) {
      const violation = engine.recordStrictViolation(
        buildRealtimeMissStrictViolation(
          kind,
          url,
          match.signature,
          options.sessionId ?? engine.getActiveSessionId(),
          options.scenario ?? engine.getScenario()
        )
      );
      throw new MockReplayStrictError(violation);
    }

    return {
      matched: false,
      signature: match.signature,
      session: null,
      events: [],
      scheduler: null,
      done: Promise.resolve([]),
      stop: () => {}
    };
  }

  const events: RealtimeEvent[] = [];
  let resolveDone!: (result: RealtimeEvent[]) => void;
  const done = new Promise<RealtimeEvent[]>((resolve) => {
    resolveDone = resolve;
  });

  const scheduler = new RealtimeScheduler(match.session.events, {
    timing: options.timing ?? engine.realtimeConfig.timing,
    speed: options.speed ?? engine.realtimeConfig.speed,
    maxDelayMs:
      options.maxDelayMs !== undefined ? options.maxDelayMs : engine.realtimeConfig.maxDelayMs,
    syncOutgoing: false,
    onEvent: (ev, idx) => {
      events.push(ev);
      options.onEvent?.(ev, idx);
    },
    onComplete: () => {
      resolveDone([...events]);
    }
  });

  if (options.autoStart ?? true) {
    scheduler.start();
  }

  return {
    matched: true,
    signature: match.signature,
    session: match.session,
    events,
    scheduler,
    done,
    stop: () => {
      scheduler.stop();
      resolveDone([...events]);
    }
  };
}
