import { MockReplayEngine } from "../core/engine.js";
import { RealtimeScheduler } from "../core/realtime/scheduler.js";
import {
  buildPassthroughBlockedViolation,
  buildRealtimeMissStrictViolation
} from "../core/strict.js";
import {
  MockReplayStrictError,
  type MockReplayEngineOptions,
  type RealtimeConnectionHandle,
  type RealtimeEvent,
  type RealtimeSessionRecord
} from "../core/types.js";
import {
  CompatEventRegistry,
  createCompatEvent,
  createCompatMessageEvent,
  extractUrlOrigin,
  getGlobalTarget,
  type CompatEvent,
  type CompatEventListener,
  type ListenerOptions
} from "./events.js";

type SSEEventHandler = ((this: HarnessedEventSourceInstance, ev: Event) => unknown) | null;

interface HarnessedEventSourceInstance {
  onopen: SSEEventHandler;
  onmessage: SSEEventHandler;
  onerror: SSEEventHandler;
}

/**
 * Installs a deterministic Server-Sent Events (EventSource) recording and replay interceptor.
 * Captures named and unnamed events, event IDs, data, ordering, connection errors,
 * and reconnection lifecycles, and replays them deterministically without a live server.
 */
export function installSSEHarness(
  optionsOrEngine: MockReplayEngine | MockReplayEngineOptions = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = getGlobalTarget();

  if (typeof target.EventSource !== "function") {
    throw new Error("[Mock & Replay Harness] EventSource is not available in this environment.");
  }

  const OriginalEventSource = target.EventSource;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const activeHandles = new Set<RealtimeConnectionHandle>();

  function trackTimer(fn: () => void, delay: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, delay);
    activeTimers.add(timer);
    return timer;
  }

  class HarnessedEventSource implements HarnessedEventSourceInstance {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;

    private _url = "";
    private _withCredentials = false;
    private _readyState = HarnessedEventSource.CONNECTING;
    private _lastEventId = "";
    private readonly _events = new CompatEventRegistry();
    private _realEs: EventSource | null = null;
    private _scheduler: RealtimeScheduler | null = null;
    private _handle: RealtimeConnectionHandle | null = null;
    private _closed = false;
    private _mirrorEventType: ((eventType: string) => void) | null = null;
    private _finalizeRecording: ((initiator: "client" | "server") => Promise<unknown>) | null =
      null;

    onopen: SSEEventHandler = null;
    onmessage: SSEEventHandler = null;
    onerror: SSEEventHandler = null;

    constructor(url: string | URL, eventSourceInitDict: EventSourceInit = {}) {
      const urlStr = typeof url === "string" ? url : url.toString();

      if (!engine.realtime.shouldIntercept("sse", urlStr)) {
        if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
          const violation = engine.recordStrictViolation(
            buildPassthroughBlockedViolation(
              { url: urlStr, protocol: "sse" },
              engine.getActiveSessionId(),
              engine.getScenario()
            )
          );
          throw new MockReplayStrictError(violation);
        }
        engine.notifyPassthrough({ protocol: "sse", url: urlStr });
        return new OriginalEventSource(url, eventSourceInitDict) as unknown as HarnessedEventSource;
      }

      this._url = urlStr;
      this._withCredentials = Boolean(eventSourceInitDict.withCredentials);

      const rtChaos = engine.evaluateRealtimeChaos("sse", urlStr);
      if (rtChaos.applied && rtChaos.networkError) {
        this._deliverMiss();
        return this;
      }

      const mode = engine.getMode();
      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const match = engine.realtime.findMatch("sse", urlStr);

        if (match.session) {
          const effectiveSession = rtChaos.malformed
            ? {
                ...match.session,
                events: engine.chaos.applyRealtimeMalformedEvents(
                  match.session.events,
                  rtChaos.malformed
                )
              }
            : match.session;
          if (rtChaos.delayMs > 0) {
            trackTimer(() => {
              if (!this._closed) {
                this._startReplay(effectiveSession);
              }
            }, rtChaos.delayMs);
          } else {
            this._startReplay(effectiveSession);
          }
          return this;
        }

        if (engine.isReplayOnlyMode()) {
          if (engine.isStrictMode() && engine.strictConfig.failOnRealtimeMiss) {
            const violation = engine.recordStrictViolation(
              buildRealtimeMissStrictViolation(
                "sse",
                urlStr,
                match.signature,
                engine.getActiveSessionId(),
                engine.getScenario()
              )
            );
            if (engine.strictConfig.throwOnRealtimeMiss) {
              throw new MockReplayStrictError(violation);
            }
          }
          this._deliverMiss();
          return this;
        }
      }

      this._startRecording(url, eventSourceInitDict);
      return this;
    }

    get url(): string {
      return this._realEs ? this._realEs.url : this._url;
    }

    get withCredentials(): boolean {
      return this._realEs ? this._realEs.withCredentials : this._withCredentials;
    }

    get readyState(): number {
      return this._realEs ? this._realEs.readyState : this._readyState;
    }

    addEventListener(
      type: string,
      listener: CompatEventListener | null | undefined,
      options?: ListenerOptions
    ): void {
      if (!listener) return;
      this._events.add(type, listener, options);

      // Ensure custom named SSE events (e.g. `event: price-update`) are attached to the real EventSource
      if (this._mirrorEventType && type !== "open" && type !== "error") {
        this._mirrorEventType(type);
      }
    }

    removeEventListener(type: string, listener: CompatEventListener | null | undefined): void {
      this._events.remove(type, listener);
    }

    dispatchEvent(event: Event): boolean {
      // Per WHATWG EventSource spec, `onmessage` only handles events with type === "message"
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

    close(): void {
      if (this._closed) return;
      this._closed = true;
      this._readyState = HarnessedEventSource.CLOSED;

      if (this._realEs) {
        void this._finalizeRecording?.("client");
        this._realEs.close();
        return;
      }

      if (this._scheduler) {
        this._scheduler.stop();
      }
      this._unregister();
    }

    private _register(handle: RealtimeConnectionHandle): void {
      this._handle = handle;
      activeHandles.add(handle);
      engine.realtime.registerConnection(handle);
    }

    private _unregister(): void {
      if (this._handle) {
        activeHandles.delete(this._handle);
        engine.realtime.unregisterConnection(this._handle);
        this._handle = null;
      }
    }

    private _deliverMiss(): void {
      const handle: RealtimeConnectionHandle = {
        kind: "sse",
        url: this._url,
        mode: "miss",
        stop: () => {
          this._closed = true;
          this._readyState = HarnessedEventSource.CLOSED;
          this._unregister();
        },
        close: () => handle.stop()
      };
      this._register(handle);

      trackTimer(() => {
        if (this._closed) return;
        this._closed = true;
        this._readyState = HarnessedEventSource.CLOSED;
        this._unregister();
        this.dispatchEvent(createCompatEvent("error"));
      }, 0);
    }

    private _startReplay(session: RealtimeSessionRecord): void {
      const origin = extractUrlOrigin(this._url, "http://localhost");
      const rtCfg = engine.realtimeConfig;

      const scheduler = new RealtimeScheduler(session.events, {
        timing: rtCfg.timing,
        speed: rtCfg.speed,
        maxDelayMs: rtCfg.maxDelayMs,
        syncOutgoing: false,
        onEvent: (ev) => {
          if (ev.type === "open") {
            this._readyState = HarnessedEventSource.OPEN;
            this.dispatchEvent(createCompatEvent("open"));
            return;
          }

          if (ev.type === "reconnect") {
            this._readyState = HarnessedEventSource.CONNECTING;
            return;
          }

          if (ev.type === "event" || ev.type === "message") {
            if (this._readyState === HarnessedEventSource.CONNECTING) {
              this._readyState = HarnessedEventSource.OPEN;
              this.dispatchEvent(createCompatEvent("open"));
            }

            const eventType = ev.eventType || "message";
            if (ev.lastEventId !== undefined && ev.lastEventId !== null) {
              this._lastEventId = String(ev.lastEventId);
            }
            const msgEv = createCompatMessageEvent(
              eventType,
              ev.data ?? "",
              origin,
              this._lastEventId
            );
            this.dispatchEvent(msgEv);
            return;
          }

          if (ev.type === "error") {
            if (typeof ev.readyState === "number") {
              this._readyState = ev.readyState;
            } else {
              this._readyState = HarnessedEventSource.CONNECTING;
            }
            this.dispatchEvent(createCompatEvent("error"));
            if (this._readyState === HarnessedEventSource.CLOSED) {
              this._closed = true;
              scheduler.stop();
              this._unregister();
            }
            return;
          }

          if (ev.type === "close") {
            this._closed = true;
            this._readyState = HarnessedEventSource.CLOSED;
            scheduler.stop();
            this._unregister();
          }
        },
        onComplete: () => {
          if (!this._closed) {
            this._unregister();
          }
        }
      });

      this._scheduler = scheduler;
      const handle: RealtimeConnectionHandle = {
        kind: "sse",
        url: this._url,
        mode: "replay",
        source: this,
        scheduler,
        stop: () => {
          this._closed = true;
          scheduler.stop();
          this._readyState = HarnessedEventSource.CLOSED;
          this._unregister();
        },
        close: () => this.close()
      };

      this._register(handle);
      scheduler.start();
    }

    private _startRecording(url: string | URL, initDict: EventSourceInit): void {
      const realEs = new OriginalEventSource(url, initDict);
      this._realEs = realEs;

      const startTime = Date.now();
      const events: RealtimeEvent[] = [];
      let seqCounter = 0;
      let hasOpenedOnce = false;
      let inErrorState = false;
      let reconnectAttempts = 0;
      let finalized = false;
      const sessionId = `sse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const recordReconnects = engine.realtimeConfig.sse.recordReconnects;
      const mirroredTypes = new Set<string>();

      const pushEvent = (payload: Omit<RealtimeEvent, "seq" | "offsetMs">): void => {
        events.push({
          seq: seqCounter++,
          offsetMs: Math.max(0, Date.now() - startTime),
          ...payload
        });
      };

      const flushSession = (): Promise<RealtimeSessionRecord> => {
        return engine.realtime.recordSession({
          id: sessionId,
          kind: "sse",
          url: this._url,
          durationMs: Math.max(0, Date.now() - startTime),
          metadata: {
            withCredentials: this._withCredentials,
            reconnectCount: reconnectAttempts,
            lastEventId: this._lastEventId
          },
          events: [...events]
        });
      };

      const finalize = (initiator: "client" | "server"): Promise<unknown> => {
        if (finalized) return Promise.resolve();
        finalized = true;
        pushEvent({ type: "close", initiator });
        this._unregister();
        return flushSession().catch((err: unknown) => {
          engine.logger.warn(
            `Failed to persist SSE session: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      };

      this._finalizeRecording = finalize;

      const mirrorType = (eventType: string): void => {
        if (mirroredTypes.has(eventType)) return;
        mirroredTypes.add(eventType);

        realEs.addEventListener(eventType, (ev) => {
          if (typeof ev.lastEventId === "string" && ev.lastEventId !== "") {
            this._lastEventId = ev.lastEventId;
          }
          pushEvent({
            type: "event",
            eventType,
            lastEventId: ev.lastEventId ?? "",
            data: typeof ev.data === "string" ? ev.data : String(ev.data ?? "")
          });
          this.dispatchEvent(ev);
        });
      };

      this._mirrorEventType = mirrorType;
      mirrorType("message");

      realEs.addEventListener("open", (ev) => {
        this._readyState = HarnessedEventSource.OPEN;
        if (hasOpenedOnce && inErrorState && recordReconnects) {
          reconnectAttempts += 1;
          pushEvent({
            type: "reconnect",
            attempt: reconnectAttempts,
            lastEventId: this._lastEventId
          });
        }
        hasOpenedOnce = true;
        inErrorState = false;
        pushEvent({ type: "open" });
        this.dispatchEvent(ev);
      });

      realEs.addEventListener("error", (ev) => {
        inErrorState = true;
        const state = realEs.readyState;
        this._readyState = state;
        pushEvent({ type: "error", readyState: state });
        this.dispatchEvent(ev);
        if (state === OriginalEventSource.CLOSED) {
          this._closed = true;
          void finalize("server");
        }
      });

      const handle: RealtimeConnectionHandle = {
        kind: "sse",
        url: this._url,
        mode: "record",
        source: this,
        flush: () => flushSession(),
        stop: () => {
          if (!this._closed) {
            this._closed = true;
            this._readyState = HarnessedEventSource.CLOSED;
          }
          try {
            realEs.close();
          } catch {
            // Ignore close error
          }
          void finalize("client");
        },
        close: () => this.close()
      };

      this._register(handle);
    }
  }

  target.EventSource = HarnessedEventSource as unknown as typeof EventSource;

  return function uninstallSSEHarness(): void {
    for (const handle of Array.from(activeHandles)) {
      handle.stop();
    }
    activeHandles.clear();
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.EventSource = OriginalEventSource;
  };
}
