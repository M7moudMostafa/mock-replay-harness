import { MockReplayEngine } from "../core/engine.js";
import { parseStructuredBody } from "../core/shared.js";
import { buildMissStrictViolation, buildPassthroughBlockedViolation } from "../core/strict.js";
import {
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  type FixtureEntry,
  type MockReplayEngineOptions,
  type RecordedResponse,
  type RequestInput
} from "../core/types.js";
import {
  CompatEventRegistry,
  createCompatEvent,
  getGlobalTarget,
  type CompatEvent,
  type CompatEventListener,
  type ListenerOptions
} from "./events.js";

function parseRawHeadersString(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!raw) return result;
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex > 0) {
      const key = line.slice(0, separatorIndex).trim().toLowerCase();
      const value = line.slice(separatorIndex + 1).trim();
      result[key] = value;
    }
  }
  return result;
}

type XHREventHandler = ((this: HarnessedXHRInstance, ev: Event) => unknown) | null;

interface HarnessedXHRInstance {
  onreadystatechange: XHREventHandler;
  onload: XHREventHandler;
  onloadstart: XHREventHandler;
  onloadend: XHREventHandler;
  onerror: XHREventHandler;
  onabort: XHREventHandler;
  ontimeout: XHREventHandler;
  onprogress: XHREventHandler;
}

/**
 * Installs a deterministic XMLHttpRequest recording and replay interceptor.
 * Returns a cleanup function that cancels pending replay timers and restores native `XMLHttpRequest`.
 */
export function installXHRHarness(
  optionsOrEngine: MockReplayEngine | MockReplayEngineOptions = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = getGlobalTarget();

  if (typeof target.XMLHttpRequest !== "function") {
    throw new Error("[Mock & Replay Harness] XMLHttpRequest is not available in this environment.");
  }

  const OriginalXHR = target.XMLHttpRequest;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  class HarnessedXMLHttpRequest implements HarnessedXHRInstance {
    static readonly UNSENT = 0;
    static readonly OPENED = 1;
    static readonly HEADERS_RECEIVED = 2;
    static readonly LOADING = 3;
    static readonly DONE = 4;

    readonly UNSENT = 0;
    readonly OPENED = 1;
    readonly HEADERS_RECEIVED = 2;
    readonly LOADING = 3;
    readonly DONE = 4;

    private _method = "GET";
    private _url = "";
    private _async = true;
    private _user: string | null | undefined = undefined;
    private _password: string | null | undefined = undefined;
    private _requestHeaders: Record<string, string> = {};
    private _rawRequestHeaders: Array<[string, string]> = [];

    private _readyState = 0;
    private _status = 0;
    private _statusText = "";
    private _responseText = "";
    private _response: unknown = "";
    private _responseURL = "";
    private _responseHeaders: Record<string, string> = {};
    private _aborted = false;
    private _timer: ReturnType<typeof setTimeout> | null = null;
    private _realXhr: XMLHttpRequest | null = null;
    private readonly _events = new CompatEventRegistry();

    responseType: XMLHttpRequestResponseType = "";
    timeout = 0;
    withCredentials = false;

    onreadystatechange: XHREventHandler = null;
    onload: XHREventHandler = null;
    onloadstart: XHREventHandler = null;
    onloadend: XHREventHandler = null;
    onerror: XHREventHandler = null;
    onabort: XHREventHandler = null;
    ontimeout: XHREventHandler = null;
    onprogress: XHREventHandler = null;

    get readyState(): number {
      return this._realXhr ? this._realXhr.readyState : this._readyState;
    }

    get status(): number {
      return this._realXhr ? this._realXhr.status : this._status;
    }

    get statusText(): string {
      return this._realXhr ? this._realXhr.statusText : this._statusText;
    }

    get responseText(): string {
      return this._realXhr ? this._realXhr.responseText : this._responseText;
    }

    get response(): unknown {
      return this._realXhr ? (this._realXhr.response as unknown) : this._response;
    }

    get responseURL(): string {
      return this._realXhr ? this._realXhr.responseURL : this._responseURL;
    }

    get responseXML(): Document | null {
      return this._realXhr ? this._realXhr.responseXML : null;
    }

    get upload(): XMLHttpRequestUpload | undefined {
      return this._realXhr ? this._realXhr.upload : undefined;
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
      const handlerKey = `on${event.type}` as keyof HarnessedXHRInstance;
      const handler = this[handlerKey];
      if (typeof handler === "function") {
        handler.call(this, event);
      }
      this._events.dispatch(this, event as unknown as CompatEvent);
      return true;
    }

    open(
      method: string,
      url: string | URL,
      async = true,
      username?: string | null,
      password?: string | null
    ): void {
      this._method = method.toUpperCase();
      this._url = typeof url === "string" ? url : url.toString();
      this._async = async;
      this._user = username;
      this._password = password;
      this._requestHeaders = {};
      this._rawRequestHeaders = [];
      this._aborted = false;
      this._realXhr = null;
      this._readyState = HarnessedXMLHttpRequest.OPENED;
      this.dispatchEvent(createCompatEvent("readystatechange"));
    }

    setRequestHeader(name: string, value: string): void {
      this._requestHeaders[name.toLowerCase()] = value;
      this._rawRequestHeaders.push([name, value]);
    }

    getResponseHeader(name: string): string | null {
      if (this._realXhr) {
        return this._realXhr.getResponseHeader(name);
      }
      return this._responseHeaders[name.toLowerCase()] ?? null;
    }

    getAllResponseHeaders(): string {
      if (this._realXhr) {
        return this._realXhr.getAllResponseHeaders();
      }
      return Object.entries(this._responseHeaders)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\r\n");
    }

    overrideMimeType(mime: string): void {
      if (this._realXhr) {
        this._realXhr.overrideMimeType(mime);
      }
    }

    abort(): void {
      this._aborted = true;
      if (this._timer !== null) {
        clearTimeout(this._timer);
        activeTimers.delete(this._timer);
        this._timer = null;
      }
      if (this._realXhr) {
        this._realXhr.abort();
        return;
      }
      this._readyState = HarnessedXMLHttpRequest.DONE;
      this._status = 0;
      this.dispatchEvent(createCompatEvent("readystatechange"));
      this.dispatchEvent(createCompatEvent("abort"));
      this.dispatchEvent(createCompatEvent("loadend"));
    }

    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      const reqDetails: RequestInput = {
        method: this._method,
        url: this._url,
        headers: { ...this._requestHeaders },
        body: parseStructuredBody(body)
      };

      const chaosDecision = engine.evaluateHttpChaos(reqDetails);
      if (chaosDecision.applied) {
        if (chaosDecision.networkError) {
          this._deliverChaosNetworkFailure(
            chaosDecision.networkError,
            chaosDecision.requestDelayMs
          );
          return;
        }
        if (chaosDecision.httpErrorResponse) {
          this._deliverRecordedResponse(
            chaosDecision.httpErrorResponse,
            chaosDecision.requestDelayMs,
            false
          );
          return;
        }
      }

      if (!engine.shouldIntercept(this._url)) {
        if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
          const violation = engine.recordStrictViolation(
            buildPassthroughBlockedViolation(
              { method: this._method, url: this._url },
              engine.resolveSessionId(reqDetails),
              engine.resolveScenario(reqDetails)
            )
          );
          this._deliverStrictError(new MockReplayStrictError(violation));
          return;
        }
        engine.notifyPassthrough({ method: this._method, url: this._url });
        this._forwardToRealXHR(body, false, reqDetails);
        return;
      }

      const mode = engine.getMode();

      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const matchResult = engine.findMatch(reqDetails);
        const { signature, entry } = matchResult;

        if (entry) {
          if (engine.isStrictMode()) {
            const strictViolation = engine.validateStrictMatch(reqDetails, entry, {
              sessionId: matchResult.sessionId,
              scenario: matchResult.scenario
            });
            if (strictViolation) {
              const recorded = engine.recordStrictViolation(strictViolation);
              this._deliverStrictError(new MockReplayStrictError(recorded));
              return;
            }
          }
          engine.notifyHit(entry, {
            sessionId: matchResult.sessionId,
            sequenceIndex: matchResult.sequenceIndex,
            occurrence: matchResult.occurrence,
            exhausted: matchResult.exhausted,
            fallback: matchResult.fallback,
            protocol: matchResult.protocol,
            label: matchResult.label,
            method: this._method,
            url: this._url
          });
          if (chaosDecision.applied) {
            const afterChaos = engine.chaos.applyHttpResponseChaos(entry.response, chaosDecision);
            const totalDelay =
              Math.max(0, engine.replayDelayMs) +
              chaosDecision.requestDelayMs +
              afterChaos.extraDelayMs;
            if (afterChaos.timedOut) {
              this._deliverChaosTimeout(totalDelay);
              return;
            }
            this._deliverRecordedResponse(afterChaos.response, totalDelay, true);
            return;
          }
          this._deliverReplayedEntry(entry);
          return;
        }

        if (engine.isReplayOnlyMode()) {
          engine.notifyMiss(signature, reqDetails, {
            sessionId: matchResult.sessionId,
            occurrence: matchResult.occurrence,
            exhausted: matchResult.exhausted,
            total: matchResult.total,
            protocol: matchResult.protocol,
            label: matchResult.label,
            diagnostics: matchResult.diagnostics
          });
          const shouldFailStrict =
            engine.isStrictMode() &&
            (matchResult.exhausted
              ? engine.strictConfig.failOnSequenceExhausted
              : engine.strictConfig.failOnMissing);
          if (shouldFailStrict) {
            const violation = engine.recordStrictViolation(
              buildMissStrictViolation(reqDetails, matchResult)
            );
            this._deliverStrictError(new MockReplayStrictError(violation));
            return;
          }
          const err = matchResult.exhausted
            ? new MockReplaySequenceExhaustedError(signature, this._method, this._url, {
                sessionId: matchResult.sessionId,
                occurrence: matchResult.occurrence,
                total: matchResult.total,
                protocol: matchResult.protocol,
                diagnostics: matchResult.diagnostics
              })
            : new MockReplayMissError(signature, this._method, this._url, {
                sessionId: matchResult.sessionId,
                occurrence: matchResult.occurrence,
                protocol: matchResult.protocol,
                diagnostics: matchResult.diagnostics
              });
          this._deliverMissError(err);
          return;
        }
      }

      this._forwardToRealXHR(body, true, reqDetails);
    }

    private _schedule(fn: () => void, delay: number): void {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        this._timer = null;
        fn();
      }, delay);
      this._timer = timer;
      activeTimers.add(timer);
    }

    private _deliverReplayedEntry(entry: FixtureEntry): void {
      this._deliverRecordedResponse(entry.response, Math.max(0, engine.replayDelayMs), true);
    }

    private _deliverRecordedResponse(
      recorded: RecordedResponse,
      delayMs: number,
      includeHitHeader: boolean
    ): void {
      const complete = (): void => {
        this._status = recorded.status || 200;
        this._statusText = recorded.statusText || "";
        this._responseURL = this._url;
        this._responseHeaders = {
          ...recorded.headers,
          ...(includeHitHeader ? { "x-mock-replay-harness": "hit" } : {})
        };

        const rawBody = recorded.body;
        if (rawBody === null || rawBody === undefined) {
          this._responseText = "";
        } else if (typeof rawBody === "string") {
          this._responseText = rawBody;
        } else {
          this._responseText = JSON.stringify(rawBody);
          if (!this._responseHeaders["content-type"]) {
            this._responseHeaders["content-type"] = recorded.contentType || "application/json";
          }
        }

        if (this.responseType === "json") {
          if (typeof rawBody === "string") {
            try {
              this._response = JSON.parse(rawBody);
            } catch {
              this._response = null;
            }
          } else {
            this._response = rawBody;
          }
        } else {
          this._response = this._responseText;
        }

        this._readyState = HarnessedXMLHttpRequest.HEADERS_RECEIVED;
        this.dispatchEvent(createCompatEvent("readystatechange"));

        this._readyState = HarnessedXMLHttpRequest.LOADING;
        this.dispatchEvent(createCompatEvent("readystatechange"));

        this._readyState = HarnessedXMLHttpRequest.DONE;
        this.dispatchEvent(createCompatEvent("readystatechange"));
        this.dispatchEvent(createCompatEvent("load"));
        this.dispatchEvent(createCompatEvent("loadend"));
      };

      this.dispatchEvent(createCompatEvent("loadstart"));
      if (this._aborted) return;
      if (!this._async) {
        complete();
      } else {
        this._schedule(complete, Math.max(0, delayMs));
      }
    }

    private _deliverChaosNetworkFailure(
      error: Error & { faultType?: string },
      delayMs: number
    ): void {
      const eventType =
        error.faultType === "timeout" ? "timeout" : error.faultType === "abort" ? "abort" : "error";
      const fail = (): void => {
        this._status = 0;
        this._statusText = "";
        this._responseText = "";
        this._response = null;
        this._readyState = HarnessedXMLHttpRequest.DONE;
        this.dispatchEvent(createCompatEvent("readystatechange"));
        this.dispatchEvent(createCompatEvent(eventType));
        this.dispatchEvent(createCompatEvent("loadend"));
      };
      if (!this._async) {
        fail();
      } else {
        this._schedule(fail, Math.max(0, delayMs));
      }
    }

    private _deliverChaosTimeout(delayMs: number): void {
      this._deliverChaosNetworkFailure(
        Object.assign(new Error("Simulated timeout"), { faultType: "timeout" }),
        delayMs
      );
    }

    private _deliverStrictError(error: MockReplayStrictError): void {
      if (!this._async) {
        this._status = 0;
        this._statusText = "";
        this._responseText = "";
        this._response = null;
        this._readyState = HarnessedXMLHttpRequest.DONE;
        throw error;
      }
      this._deliverMissError(error);
    }

    private _deliverMissError(error: Error): void {
      const fail = (): void => {
        this._status = 0;
        this._statusText = "";
        this._responseText = "";
        this._response = null;
        this._readyState = HarnessedXMLHttpRequest.DONE;
        console.warn(error.message);
        this.dispatchEvent(createCompatEvent("readystatechange"));
        this.dispatchEvent(createCompatEvent("error"));
        this.dispatchEvent(createCompatEvent("loadend"));
      };

      if (!this._async) {
        fail();
      } else {
        this._schedule(fail, 0);
      }
    }

    private _forwardToRealXHR(
      body: Document | XMLHttpRequestBodyInit | null | undefined,
      shouldRecord: boolean,
      reqDetails: RequestInput
    ): void {
      const realXhr = new OriginalXHR();
      this._realXhr = realXhr;
      const startTime = Date.now();

      if (this._user !== undefined) {
        realXhr.open(this._method, this._url, this._async, this._user, this._password);
      } else {
        realXhr.open(this._method, this._url, this._async);
      }

      realXhr.responseType = this.responseType;
      realXhr.timeout = this.timeout;
      realXhr.withCredentials = this.withCredentials;

      for (const [name, value] of this._rawRequestHeaders) {
        realXhr.setRequestHeader(name, value);
      }

      const forwardedEvents = [
        "readystatechange",
        "loadstart",
        "progress",
        "abort",
        "error",
        "timeout"
      ];

      for (const evtName of forwardedEvents) {
        realXhr.addEventListener(evtName, (ev) => {
          this.dispatchEvent(ev);
        });
      }

      let recordPromise: Promise<unknown> = Promise.resolve();

      realXhr.addEventListener("load", (ev) => {
        const finalize = (): void => {
          this.dispatchEvent(ev);
        };

        if (!shouldRecord) {
          finalize();
          return;
        }

        const durationMs = Date.now() - startTime;
        const responseHeaders = parseRawHeadersString(realXhr.getAllResponseHeaders());
        const contentType = realXhr.getResponseHeader("content-type") || "";

        let responseBody: unknown = null;
        if (realXhr.responseType === "json") {
          responseBody = realXhr.response;
        } else {
          const text = realXhr.responseText;
          if (
            text !== "" &&
            (contentType.toLowerCase().includes("application/json") ||
              contentType.toLowerCase().includes("+json"))
          ) {
            try {
              responseBody = JSON.parse(text);
            } catch {
              responseBody = text;
            }
          } else {
            responseBody = text;
          }
        }

        recordPromise = Promise.resolve(
          engine.record(
            reqDetails,
            {
              status: realXhr.status,
              statusText: realXhr.statusText,
              headers: responseHeaders,
              body: responseBody,
              contentType: contentType || undefined
            },
            durationMs
          )
        ).catch((err: unknown) => {
          engine.logger.warn(
            `Failed to record XHR response: ${err instanceof Error ? err.message : String(err)}`
          );
        });
        void recordPromise.finally(finalize);
      });

      realXhr.addEventListener("loadend", (ev) => {
        void recordPromise.finally(() => {
          this.dispatchEvent(ev);
        });
      });

      realXhr.send(body);
    }
  }

  target.XMLHttpRequest = HarnessedXMLHttpRequest as unknown as typeof XMLHttpRequest;

  return function uninstallXHRHarness(): void {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.XMLHttpRequest = OriginalXHR;
  };
}
