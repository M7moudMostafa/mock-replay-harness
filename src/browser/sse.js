import { MockReplayEngine } from "../core/engine.js";
import { RealtimeScheduler } from "../core/realtime/scheduler.js";

function createEventCompat(type) {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return { type };
}

function createSSEMessageEvent(type, data, lastEventId = "", origin = "") {
  if (typeof MessageEvent === "function") {
    return new MessageEvent(type, { data, lastEventId, origin });
  }
  return { type, data, lastEventId, origin };
}

function extractOrigin(url) {
  try {
    return new URL(url, "http://localhost").origin;
  } catch {
    return "";
  }
}

/**
 * Installs a deterministic Server-Sent Events (EventSource) recording and replay interceptor.
 * Captures named and unnamed events, event IDs, data, ordering, connection errors,
 * and reconnection lifecycles, and replays them deterministically without a live server.
 *
 * @param {MockReplayEngine | object} [optionsOrEngine]
 * @returns {() => void} Cleanup function that stops active streams and restores native EventSource
 */
export function installSSEHarness(optionsOrEngine = {}) {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = typeof window !== "undefined" ? window : globalThis;

  if (typeof target.EventSource !== "function") {
    throw new Error(
      "[Mock & Replay Harness] EventSource is not available in this environment."
    );
  }

  const OriginalEventSource = target.EventSource;
  const activeTimers = new Set();
  const activeHandles = new Set();

  function trackTimer(fn, delay) {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, delay);
    activeTimers.add(timer);
    return timer;
  }

  class HarnessedEventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    CONNECTING = 0;
    OPEN = 1;
    CLOSED = 2;

    constructor(url, eventSourceInitDict = {}) {
      const urlStr = typeof url === "string" ? url : url.toString();

      if (!engine.realtime.shouldIntercept("sse", urlStr)) {
        engine.notifyPassthrough({ protocol: "sse", url: urlStr });
        return new OriginalEventSource(url, eventSourceInitDict);
      }

      this._url = urlStr;
      this._withCredentials = Boolean(eventSourceInitDict?.withCredentials);
      this._readyState = HarnessedEventSource.CONNECTING;
      this._lastEventId = "";
      this._listeners = new Map();
      this._realEs = null;
      this._scheduler = null;
      this._handle = null;
      this._closed = false;
      this._mirrorEventType = null;

      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;

      const mode = engine.getMode();
      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const match = engine.realtime.findMatch("sse", urlStr);

        if (match.session) {
          this._startReplay(match.session);
          return this;
        }

        if (engine.isReplayOnlyMode()) {
          this._deliverMiss();
          return this;
        }
      }

      this._startRecording(url, eventSourceInitDict);
      return this;
    }

    get url() {
      return this._realEs ? this._realEs.url : this._url;
    }

    get withCredentials() {
      return this._realEs ? this._realEs.withCredentials : this._withCredentials;
    }

    get readyState() {
      return this._realEs ? this._realEs.readyState : this._readyState;
    }

    addEventListener(type, listener, options) {
      if (!listener) return;
      let list = this._listeners.get(type);
      if (!list) {
        list = new Map();
        this._listeners.set(type, list);
      }
      const once = Boolean(options && typeof options === "object" && options.once);
      list.set(listener, { once });

      // Ensure custom named SSE events (e.g. `event: price-update`) are attached to the real EventSource
      if (this._mirrorEventType && type !== "open" && type !== "error") {
        this._mirrorEventType(type);
      }
    }

    removeEventListener(type, listener) {
      if (!listener) return;
      this._listeners.get(type)?.delete(listener);
    }

    dispatchEvent(event) {
      // Per WHATWG EventSource spec, `onmessage` only handles events with type === "message"
      if (event.type === "open" && typeof this.onopen === "function") {
        this.onopen.call(this, event);
      } else if (event.type === "message" && typeof this.onmessage === "function") {
        this.onmessage.call(this, event);
      } else if (event.type === "error" && typeof this.onerror === "function") {
        this.onerror.call(this, event);
      }

      const listeners = this._listeners.get(event.type);
      if (listeners && listeners.size > 0) {
        for (const [listener, meta] of Array.from(listeners.entries())) {
          if (meta.once) {
            listeners.delete(listener);
          }
          if (typeof listener === "function") {
            listener.call(this, event);
          } else if (typeof listener.handleEvent === "function") {
            listener.handleEvent(event);
          }
        }
      }
      return true;
    }

    close() {
      if (this._closed) return;
      this._closed = true;
      this._readyState = HarnessedEventSource.CLOSED;

      if (this._realEs) {
        this._finalizeRecording?.("client");
        this._realEs.close();
        return;
      }

      if (this._scheduler) {
        this._scheduler.stop();
      }
      this._unregister();
    }

    _register(handle) {
      this._handle = handle;
      activeHandles.add(handle);
      engine.realtime.registerConnection(handle);
    }

    _unregister() {
      if (this._handle) {
        activeHandles.delete(this._handle);
        engine.realtime.unregisterConnection(this._handle);
        this._handle = null;
      }
    }

    _deliverMiss() {
      const handle = {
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
        this.dispatchEvent(createEventCompat("error"));
      }, 0);
    }

    _startReplay(session) {
      const origin = extractOrigin(this._url);
      const rtCfg = engine.realtimeConfig;

      const scheduler = new RealtimeScheduler(session.events || [], {
        timing: rtCfg.timing,
        speed: rtCfg.speed,
        maxDelayMs: rtCfg.maxDelayMs,
        syncOutgoing: false,
        onEvent: (ev) => {
          if (this._closed) return;

          if (ev.type === "open") {
            this._readyState = HarnessedEventSource.OPEN;
            this.dispatchEvent(createEventCompat("open"));
            return;
          }

          if (ev.type === "reconnect") {
            this._readyState = HarnessedEventSource.CONNECTING;
            return;
          }

          if (ev.type === "event" || ev.type === "message") {
            if (this._readyState === HarnessedEventSource.CONNECTING) {
              this._readyState = HarnessedEventSource.OPEN;
              this.dispatchEvent(createEventCompat("open"));
            }
            if (this._readyState === HarnessedEventSource.CLOSED) return;

            const eventType = ev.eventType || "message";
            if (ev.lastEventId !== undefined && ev.lastEventId !== null) {
              this._lastEventId = String(ev.lastEventId);
            }
            const msgEv = createSSEMessageEvent(
              eventType,
              ev.data ?? "",
              this._lastEventId,
              origin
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
            this.dispatchEvent(createEventCompat("error"));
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
      const handle = {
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

    _startRecording(url, initDict) {
      const realEs = new OriginalEventSource(url, initDict);
      this._realEs = realEs;

      const startTime = Date.now();
      const events = [];
      let seqCounter = 0;
      let hasOpenedOnce = false;
      let inErrorState = false;
      let reconnectAttempts = 0;
      let finalized = false;
      const sessionId = `sse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const recordReconnects = engine.realtimeConfig.sse?.recordReconnects !== false;
      const mirroredTypes = new Set();

      const pushEvent = (payload) => {
        events.push({
          seq: seqCounter++,
          offsetMs: Math.max(0, Date.now() - startTime),
          ...payload
        });
      };

      const flushSession = () => {
        const sortedEvents = [...events].sort((a, b) => a.seq - b.seq);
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
          events: sortedEvents
        });
      };

      const finalize = (initiator = "client") => {
        if (finalized) return Promise.resolve();
        finalized = true;
        pushEvent({ type: "close", initiator });
        this._unregister();
        return flushSession().catch((err) => {
          engine.logger.warn(
            `Failed to persist SSE session: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      };

      this._finalizeRecording = finalize;

      const mirrorType = (eventType) => {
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
            data: ev.data ?? ""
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

      const handle = {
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
            // Ignore
          }
          void finalize("client");
        },
        close: () => this.close()
      };

      this._register(handle);
    }
  }

  target.EventSource = HarnessedEventSource;

  return function uninstallSSEHarness() {
    for (const handle of Array.from(activeHandles)) {
      try {
        handle.stop();
      } catch {
        // Ignore cleanup errors
      }
    }
    activeHandles.clear();
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.EventSource = OriginalEventSource;
  };
}
