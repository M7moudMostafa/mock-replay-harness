import { MockReplayEngine } from "../core/engine.js";
import {
  deserializeWebSocketPayload,
  isBinaryPayload,
  serializeWebSocketPayload
} from "../core/realtime/binary.js";
import { RealtimeScheduler } from "../core/realtime/scheduler.js";

function createEventCompat(type) {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return { type };
}

function createMessageEventCompat(data, origin = "") {
  if (typeof MessageEvent === "function") {
    return new MessageEvent("message", { data, origin });
  }
  return { type: "message", data, origin };
}

function createCloseEventCompat(code = 1000, reason = "", wasClean = true) {
  if (typeof CloseEvent === "function") {
    try {
      const ev = new CloseEvent("close", { code, reason, wasClean });
      if (ev.code === code && ev.reason === reason && ev.wasClean === wasClean) {
        return ev;
      }
    } catch {
      // Fall through to custom Event
    }
  }
  const ev = createEventCompat("close");
  try {
    Object.defineProperties(ev, {
      code: { value: code, enumerable: true, configurable: true },
      reason: { value: reason, enumerable: true, configurable: true },
      wasClean: { value: wasClean, enumerable: true, configurable: true }
    });
  } catch {
    ev.code = code;
    ev.reason = reason;
    ev.wasClean = wasClean;
  }
  return ev;
}

function normalizeProtocols(protocols) {
  if (protocols === undefined || protocols === null) return [];
  if (Array.isArray(protocols)) return protocols.map(String);
  return [String(protocols)];
}

function extractOrigin(url) {
  try {
    return new URL(url, "ws://localhost").origin;
  } catch {
    return "";
  }
}

/**
 * Installs a deterministic WebSocket recording and time-aware replay interceptor.
 * Supports text and binary frames, full connection lifecycle recording, multiple
 * simultaneous connections, speed/instant playback, and leak-free cleanup.
 *
 * @param {MockReplayEngine | object} [optionsOrEngine]
 * @returns {() => void} Cleanup function that stops active sessions and restores native WebSocket
 */
export function installWebSocketHarness(optionsOrEngine = {}) {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = typeof window !== "undefined" ? window : globalThis;

  if (typeof target.WebSocket !== "function") {
    throw new Error(
      "[Mock & Replay Harness] WebSocket is not available in this environment."
    );
  }

  const OriginalWebSocket = target.WebSocket;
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

  class HarnessedWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    CONNECTING = 0;
    OPEN = 1;
    CLOSING = 2;
    CLOSED = 3;

    constructor(url, protocols) {
      const urlStr = typeof url === "string" ? url : url.toString();
      const protocolList = normalizeProtocols(protocols);

      if (!engine.realtime.shouldIntercept("websocket", urlStr, protocolList)) {
        engine.notifyPassthrough({ protocol: "websocket", url: urlStr });
        return protocols !== undefined
          ? new OriginalWebSocket(url, protocols)
          : new OriginalWebSocket(url);
      }

      this._url = urlStr;
      this._requestedProtocols = protocolList;
      this._readyState = HarnessedWebSocket.CONNECTING;
      this._protocol = "";
      this._extensions = "";
      this._bufferedAmount = 0;
      this._binaryType = "blob";
      this._listeners = new Map();
      this._realWs = null;
      this._scheduler = null;
      this._handle = null;
      this._sentMessages = [];
      this._closed = false;

      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;

      const mode = engine.getMode();
      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const match = engine.realtime.findMatch("websocket", urlStr, {
          protocols: protocolList
        });

        if (match.session) {
          this._startReplay(match.session);
          return this;
        }

        if (engine.isReplayOnlyMode()) {
          this._deliverMiss();
          return this;
        }
      }

      this._startRecording(url, protocols);
      return this;
    }

    get url() {
      return this._realWs ? this._realWs.url : this._url;
    }

    get readyState() {
      return this._realWs ? this._realWs.readyState : this._readyState;
    }

    get bufferedAmount() {
      return this._realWs ? this._realWs.bufferedAmount : this._bufferedAmount;
    }

    get protocol() {
      return this._realWs ? this._realWs.protocol : this._protocol;
    }

    get extensions() {
      return this._realWs ? this._realWs.extensions : this._extensions;
    }

    get binaryType() {
      return this._realWs ? this._realWs.binaryType : this._binaryType;
    }

    set binaryType(val) {
      this._binaryType = val;
      if (this._realWs) {
        this._realWs.binaryType = val;
      }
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
    }

    removeEventListener(type, listener) {
      if (!listener) return;
      this._listeners.get(type)?.delete(listener);
    }

    dispatchEvent(event) {
      const handler = this[`on${event.type}`];
      if (typeof handler === "function") {
        handler.call(this, event);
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

    send(data) {
      if (this._realWs) {
        this._recordOutgoing?.(data);
        this._realWs.send(data);
        return;
      }

      if (this._readyState === HarnessedWebSocket.CONNECTING) {
        throw new Error("InvalidStateError: Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.");
      }

      if (this._readyState !== HarnessedWebSocket.OPEN) {
        return;
      }

      this._sentMessages.push(data);
      if (this._scheduler) {
        this._scheduler.notifyOutgoing(data);
      }
    }

    close(code = 1000, reason = "") {
      if (this._realWs) {
        this._clientInitiatedClose = true;
        this._realWs.close(code, reason);
        return;
      }

      if (
        this._closed ||
        this._readyState === HarnessedWebSocket.CLOSING ||
        this._readyState === HarnessedWebSocket.CLOSED
      ) {
        return;
      }

      this._closed = true;
      this._readyState = HarnessedWebSocket.CLOSING;
      if (this._scheduler) {
        this._scheduler.stop();
      }
      this._unregister();

      trackTimer(() => {
        this._readyState = HarnessedWebSocket.CLOSED;
        this.dispatchEvent(createCloseEventCompat(code, reason, true));
      }, 0);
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
        kind: "websocket",
        url: this._url,
        mode: "miss",
        stop: () => {
          this._closed = true;
          this._readyState = HarnessedWebSocket.CLOSED;
          this._unregister();
        },
        close: () => handle.stop()
      };
      this._register(handle);

      trackTimer(() => {
        if (this._closed) return;
        this._closed = true;
        this._readyState = HarnessedWebSocket.CLOSED;
        this._unregister();
        this.dispatchEvent(createEventCompat("error"));
        this.dispatchEvent(
          createCloseEventCompat(
            1006,
            `[Mock & Replay Harness] No recorded WebSocket session found for ${this._url}`,
            false
          )
        );
      }, 0);
    }

    _startReplay(session) {
      const origin = extractOrigin(this._url);
      this._protocol = session.metadata?.negotiatedProtocol || "";
      this._extensions = session.metadata?.extensions || "";

      const rtCfg = engine.realtimeConfig;
      const scheduler = new RealtimeScheduler(session.events || [], {
        timing: rtCfg.timing,
        speed: rtCfg.speed,
        maxDelayMs: rtCfg.maxDelayMs,
        syncOutgoing: Boolean(rtCfg.websocket?.syncOutgoing),
        onEvent: (ev) => {
          if (this._closed) return;

          if (ev.type === "open") {
            this._readyState = HarnessedWebSocket.OPEN;
            if (typeof ev.protocol === "string") this._protocol = ev.protocol;
            if (typeof ev.extensions === "string") this._extensions = ev.extensions;
            this.dispatchEvent(createEventCompat("open"));
            return;
          }

          if (ev.type === "message") {
            if (this._readyState === HarnessedWebSocket.CONNECTING) {
              this._readyState = HarnessedWebSocket.OPEN;
              this.dispatchEvent(createEventCompat("open"));
            }
            if (this._readyState !== HarnessedWebSocket.OPEN) return;
            const payload = deserializeWebSocketPayload(ev, this._binaryType);
            this.dispatchEvent(createMessageEventCompat(payload, origin));
            return;
          }

          if (ev.type === "error") {
            this.dispatchEvent(createEventCompat("error"));
            return;
          }

          if (ev.type === "close") {
            this._closed = true;
            this._readyState = HarnessedWebSocket.CLOSED;
            scheduler.stop();
            this._unregister();
            this.dispatchEvent(
              createCloseEventCompat(
                ev.code ?? 1000,
                ev.reason ?? "",
                ev.wasClean !== undefined ? Boolean(ev.wasClean) : true
              )
            );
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
        kind: "websocket",
        url: this._url,
        mode: "replay",
        socket: this,
        scheduler,
        stop: () => {
          this._closed = true;
          scheduler.stop();
          this._readyState = HarnessedWebSocket.CLOSED;
          this._unregister();
        },
        close: (code, reason) => this.close(code, reason)
      };

      this._register(handle);
      scheduler.start();
    }

    _startRecording(url, protocols) {
      const realWs =
        protocols !== undefined
          ? new OriginalWebSocket(url, protocols)
          : new OriginalWebSocket(url);

      this._realWs = realWs;
      this._clientInitiatedClose = false;

      const startTime = Date.now();
      const events = [];
      const pendingTasks = [];
      let seqCounter = 0;
      let finalized = false;
      const sessionId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const recordBinary = engine.realtimeConfig.websocket?.recordBinary !== false;

      const pushEventAsync = (baseEvent, rawPayload) => {
        const seq = seqCounter++;
        const offsetMs = Math.max(0, Date.now() - startTime);

        if (rawPayload === undefined) {
          events.push({ seq, offsetMs, ...baseEvent });
          return;
        }

        if (!recordBinary && isBinaryPayload(rawPayload)) {
          events.push({
            seq,
            offsetMs,
            ...baseEvent,
            dataType: "binary",
            omitted: true,
            data: ""
          });
          return;
        }

        // Preserve slot order synchronously even if Blob serialization is async
        const slot = { seq, offsetMs, ...baseEvent };
        events.push(slot);

        if (typeof rawPayload === "string") {
          slot.dataType = "text";
          slot.data = rawPayload;
          return;
        }

        const task = serializeWebSocketPayload(rawPayload)
          .then((serialized) => {
            Object.assign(slot, serialized);
          })
          .catch(() => {
            slot.dataType = "text";
            slot.data = "";
          });
        pendingTasks.push(task);
      };

      this._recordOutgoing = (data) => {
        pushEventAsync({ type: "send", direction: "outgoing" }, data);
      };

      const flushSession = async () => {
        if (pendingTasks.length > 0) {
          await Promise.allSettled(pendingTasks);
        }
        const sortedEvents = [...events].sort((a, b) => a.seq - b.seq);
        return engine.realtime.recordSession({
          id: sessionId,
          kind: "websocket",
          url: this._url,
          durationMs: Math.max(0, Date.now() - startTime),
          metadata: {
            protocols: this._requestedProtocols,
            negotiatedProtocol: realWs.protocol || "",
            extensions: realWs.extensions || ""
          },
          events: sortedEvents
        });
      };

      const finalize = () => {
        if (finalized) return Promise.resolve();
        finalized = true;
        this._unregister();
        return flushSession().catch((err) => {
          engine.logger.warn(
            `Failed to persist WebSocket session: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      };

      const handle = {
        kind: "websocket",
        url: this._url,
        mode: "record",
        socket: this,
        flush: () => flushSession(),
        stop: () => {
          try {
            if (
              realWs.readyState === OriginalWebSocket.CONNECTING ||
              realWs.readyState === OriginalWebSocket.OPEN
            ) {
              this._clientInitiatedClose = true;
              realWs.close(1000, "Harness stopped");
            }
          } catch {
            // Ignore close error
          }
          void finalize();
        },
        close: (code, reason) => this.close(code, reason)
      };

      this._register(handle);

      realWs.addEventListener("open", (ev) => {
        this._readyState = HarnessedWebSocket.OPEN;
        pushEventAsync({
          type: "open",
          protocol: realWs.protocol || "",
          extensions: realWs.extensions || ""
        });
        this.dispatchEvent(ev);
      });

      realWs.addEventListener("message", (ev) => {
        pushEventAsync({ type: "message", direction: "incoming" }, ev.data);
        this.dispatchEvent(ev);
      });

      realWs.addEventListener("error", (ev) => {
        pushEventAsync({
          type: "error",
          message: ev && typeof ev.message === "string" ? ev.message : "WebSocket error"
        });
        this.dispatchEvent(ev);
      });

      realWs.addEventListener("close", (ev) => {
        this._readyState = HarnessedWebSocket.CLOSED;
        pushEventAsync({
          type: "close",
          code: ev.code ?? 1000,
          reason: ev.reason ?? "",
          wasClean: Boolean(ev.wasClean),
          initiator: this._clientInitiatedClose ? "client" : "server"
        });
        void finalize().finally(() => {
          this.dispatchEvent(ev);
        });
      });
    }
  }

  target.WebSocket = HarnessedWebSocket;

  return function uninstallWebSocketHarness() {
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
    target.WebSocket = OriginalWebSocket;
  };
}
