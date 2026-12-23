import { MockReplayEngine } from "../core/engine.js";
import {
  deserializeWebSocketPayload,
  isBinaryPayload,
  serializeWebSocketPayload
} from "../core/realtime/binary.js";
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
  createCompatCloseEvent,
  createCompatEvent,
  createCompatMessageEvent,
  extractUrlOrigin,
  getGlobalTarget,
  type CompatEvent,
  type CompatEventListener,
  type ListenerOptions
} from "./events.js";

function normalizeProtocols(protocols?: string | string[] | null): string[] {
  if (protocols === undefined || protocols === null) return [];
  if (Array.isArray(protocols)) return protocols.map(String);
  return [String(protocols)];
}

type WSEventHandler = ((this: HarnessedWebSocketInstance, ev: Event) => unknown) | null;

interface HarnessedWebSocketInstance {
  onopen: WSEventHandler;
  onmessage: WSEventHandler;
  onerror: WSEventHandler;
  onclose: WSEventHandler;
}

/**
 * Installs a deterministic WebSocket recording and time-aware replay interceptor.
 * Supports text and binary frames, full connection lifecycle recording, multiple
 * simultaneous connections, speed/instant playback, and leak-free cleanup.
 */
export function installWebSocketHarness(
  optionsOrEngine: MockReplayEngine | MockReplayEngineOptions = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = getGlobalTarget();

  if (typeof target.WebSocket !== "function") {
    throw new Error("[Mock & Replay Harness] WebSocket is not available in this environment.");
  }

  const OriginalWebSocket = target.WebSocket;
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

  class HarnessedWebSocket implements HarnessedWebSocketInstance {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    private _url = "";
    private _requestedProtocols: string[] = [];
    private _readyState = HarnessedWebSocket.CONNECTING;
    private _protocol = "";
    private _extensions = "";
    private _bufferedAmount = 0;
    private _binaryType: BinaryType = "blob";
    private readonly _events = new CompatEventRegistry();
    private _realWs: WebSocket | null = null;
    private _scheduler: RealtimeScheduler | null = null;
    private _handle: RealtimeConnectionHandle | null = null;
    private readonly _sentMessages: unknown[] = [];
    private _closed = false;
    private _clientInitiatedClose = false;
    private _recordOutgoing: ((data: unknown) => void) | null = null;

    onopen: WSEventHandler = null;
    onmessage: WSEventHandler = null;
    onerror: WSEventHandler = null;
    onclose: WSEventHandler = null;

    constructor(url: string | URL, protocols?: string | string[]) {
      const urlStr = typeof url === "string" ? url : url.toString();
      const protocolList = normalizeProtocols(protocols);

      if (!engine.realtime.shouldIntercept("websocket", urlStr, protocolList)) {
        if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
          const violation = engine.recordStrictViolation(
            buildPassthroughBlockedViolation(
              { url: urlStr, protocol: "websocket" },
              engine.getActiveSessionId(),
              engine.getScenario()
            )
          );
          throw new MockReplayStrictError(violation);
        }
        engine.notifyPassthrough({ protocol: "websocket", url: urlStr });
        return (protocols !== undefined
          ? new OriginalWebSocket(url, protocols)
          : new OriginalWebSocket(url)) as unknown as HarnessedWebSocket;
      }

      this._url = urlStr;
      this._requestedProtocols = protocolList;

      const rtChaos = engine.evaluateRealtimeChaos("websocket", urlStr);
      if (rtChaos.applied && rtChaos.networkError) {
        this._deliverChaosFailure(rtChaos.closeCode!, rtChaos.closeReason!);
        return this;
      }

      const mode = engine.getMode();
      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const match = engine.realtime.findMatch("websocket", urlStr, {
          protocols: protocolList
        });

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
                "websocket",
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

      this._startRecording(url, protocols);
      return this;
    }

    get url(): string {
      return this._realWs ? this._realWs.url : this._url;
    }

    get readyState(): number {
      return this._realWs ? this._realWs.readyState : this._readyState;
    }

    get bufferedAmount(): number {
      return this._realWs ? this._realWs.bufferedAmount : this._bufferedAmount;
    }

    get protocol(): string {
      return this._realWs ? this._realWs.protocol : this._protocol;
    }

    get extensions(): string {
      return this._realWs ? this._realWs.extensions : this._extensions;
    }

    get binaryType(): BinaryType {
      return this._realWs ? this._realWs.binaryType : this._binaryType;
    }

    set binaryType(val: BinaryType) {
      this._binaryType = val;
      if (this._realWs) {
        this._realWs.binaryType = val;
      }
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
      const handlerKey = `on${event.type}` as keyof HarnessedWebSocketInstance;
      const handler = this[handlerKey];
      if (typeof handler === "function") {
        handler.call(this, event);
      }
      this._events.dispatch(this, event as unknown as CompatEvent);
      return true;
    }

    send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (this._realWs) {
        this._recordOutgoing?.(data);
        this._realWs.send(data);
        return;
      }

      if (this._readyState === HarnessedWebSocket.CONNECTING) {
        throw new Error(
          "InvalidStateError: Failed to execute 'send' on 'WebSocket': Still in CONNECTING state."
        );
      }

      if (this._readyState !== HarnessedWebSocket.OPEN) {
        return;
      }

      this._sentMessages.push(data);
      if (this._scheduler) {
        this._scheduler.notifyOutgoing();
      }
    }

    close(code = 1000, reason = ""): void {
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
        this.dispatchEvent(createCompatCloseEvent(code, reason, true));
      }, 0);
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

    private _deliverChaosFailure(code: number, reason: string): void {
      const handle: RealtimeConnectionHandle = {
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
        this.dispatchEvent(createCompatEvent("error"));
        this.dispatchEvent(createCompatCloseEvent(code, reason, false));
      }, 0);
    }

    private _deliverMiss(): void {
      const handle: RealtimeConnectionHandle = {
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
        this.dispatchEvent(createCompatEvent("error"));
        this.dispatchEvent(
          createCompatCloseEvent(
            1006,
            `[Mock & Replay Harness] No recorded WebSocket session found for ${this._url}`,
            false
          )
        );
      }, 0);
    }

    private _startReplay(session: RealtimeSessionRecord): void {
      const origin = extractUrlOrigin(this._url, "ws://localhost");
      this._protocol = session.metadata?.negotiatedProtocol || "";
      this._extensions = session.metadata?.extensions || "";

      const rtCfg = engine.realtimeConfig;
      const scheduler = new RealtimeScheduler(session.events, {
        timing: rtCfg.timing,
        speed: rtCfg.speed,
        maxDelayMs: rtCfg.maxDelayMs,
        syncOutgoing: rtCfg.websocket.syncOutgoing,
        onEvent: (ev) => {
          if (ev.type === "open") {
            this._readyState = HarnessedWebSocket.OPEN;
            if (typeof ev.protocol === "string") this._protocol = ev.protocol;
            if (typeof ev.extensions === "string") this._extensions = ev.extensions;
            this.dispatchEvent(createCompatEvent("open"));
            return;
          }

          if (ev.type === "message") {
            if (this._readyState === HarnessedWebSocket.CONNECTING) {
              this._readyState = HarnessedWebSocket.OPEN;
              this.dispatchEvent(createCompatEvent("open"));
            }
            const payload = deserializeWebSocketPayload(ev, this._binaryType);
            this.dispatchEvent(createCompatMessageEvent("message", payload, origin));
            return;
          }

          if (ev.type === "error") {
            this.dispatchEvent(createCompatEvent("error"));
            return;
          }

          if (ev.type === "close") {
            this._closed = true;
            this._readyState = HarnessedWebSocket.CLOSED;
            scheduler.stop();
            this._unregister();
            this.dispatchEvent(
              createCompatCloseEvent(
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
      const handle: RealtimeConnectionHandle = {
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
        close: (code?: number, reason?: string) => this.close(code, reason)
      };

      this._register(handle);
      scheduler.start();
    }

    private _startRecording(url: string | URL, protocols?: string | string[]): void {
      const realWs =
        protocols !== undefined
          ? new OriginalWebSocket(url, protocols)
          : new OriginalWebSocket(url);

      this._realWs = realWs;
      this._clientInitiatedClose = false;

      const startTime = Date.now();
      const events: RealtimeEvent[] = [];
      const pendingTasks: Array<Promise<void>> = [];
      let seqCounter = 0;
      let finalized = false;
      const sessionId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const recordBinary = engine.realtimeConfig.websocket.recordBinary;

      const pushEventAsync = (
        baseEvent: Omit<RealtimeEvent, "seq" | "offsetMs">,
        rawPayload?: unknown
      ): void => {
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

        const slot: RealtimeEvent = { seq, offsetMs, ...baseEvent };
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

      this._recordOutgoing = (data: unknown) => {
        pushEventAsync({ type: "send", direction: "outgoing" }, data);
      };

      const flushSession = async (): Promise<RealtimeSessionRecord> => {
        if (pendingTasks.length > 0) {
          await Promise.allSettled(pendingTasks);
        }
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
          events: [...events]
        });
      };

      const finalize = (): Promise<unknown> => {
        if (finalized) return Promise.resolve();
        finalized = true;
        this._unregister();
        return flushSession().catch((err: unknown) => {
          engine.logger.warn(
            `Failed to persist WebSocket session: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      };

      const handle: RealtimeConnectionHandle = {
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
        close: (code?: number, reason?: string) => this.close(code, reason)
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
        const errorEv = ev as Event & { message?: unknown };
        pushEventAsync({
          type: "error",
          message: typeof errorEv.message === "string" ? errorEv.message : "WebSocket error"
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

  target.WebSocket = HarnessedWebSocket as unknown as typeof WebSocket;

  return function uninstallWebSocketHarness(): void {
    for (const handle of Array.from(activeHandles)) {
      handle.stop();
    }
    activeHandles.clear();
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.WebSocket = OriginalWebSocket;
  };
}
