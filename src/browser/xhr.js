import { MockReplayEngine } from "../core/engine.js";
import { MockReplayMissError, MockReplaySequenceExhaustedError } from "../core/types.js";

function parseRawHeadersString(raw) {
  const result = {};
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

function parseBody(body) {
  if (body === undefined || body === null || body === "") {
    return null;
  }
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return body.toString();
  }
  return body;
}

function createSimpleEvent(type) {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return { type };
}

export function installXHRHarness(optionsOrEngine = {}) {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = typeof window !== "undefined" ? window : globalThis;

  if (typeof target.XMLHttpRequest !== "function") {
    throw new Error(
      "[Mock & Replay Harness] XMLHttpRequest is not available in this environment."
    );
  }

  const OriginalXHR = target.XMLHttpRequest;
  const activeTimers = new Set();

  class HarnessedXMLHttpRequest {
    static UNSENT = 0;
    static OPENED = 1;
    static HEADERS_RECEIVED = 2;
    static LOADING = 3;
    static DONE = 4;

    UNSENT = 0;
    OPENED = 1;
    HEADERS_RECEIVED = 2;
    LOADING = 3;
    DONE = 4;

    constructor() {
      this._method = "GET";
      this._url = "";
      this._async = true;
      this._user = undefined;
      this._password = undefined;
      this._requestHeaders = {};
      this._rawRequestHeaders = [];

      this._readyState = 0;
      this._status = 0;
      this._statusText = "";
      this._responseText = "";
      this._response = "";
      this._responseURL = "";
      this._responseHeaders = {};
      this._aborted = false;
      this._timer = null;
      this._realXhr = null;

      this.responseType = "";
      this.timeout = 0;
      this.withCredentials = false;

      this.onreadystatechange = null;
      this.onload = null;
      this.onloadstart = null;
      this.onloadend = null;
      this.onerror = null;
      this.onabort = null;
      this.ontimeout = null;
      this.onprogress = null;

      this._listeners = new Map();
    }

    get readyState() {
      return this._realXhr ? this._realXhr.readyState : this._readyState;
    }

    get status() {
      return this._realXhr ? this._realXhr.status : this._status;
    }

    get statusText() {
      return this._realXhr ? this._realXhr.statusText : this._statusText;
    }

    get responseText() {
      return this._realXhr ? this._realXhr.responseText : this._responseText;
    }

    get response() {
      return this._realXhr ? this._realXhr.response : this._response;
    }

    get responseURL() {
      return this._realXhr ? this._realXhr.responseURL : this._responseURL;
    }

    get responseXML() {
      return this._realXhr ? this._realXhr.responseXML : null;
    }

    get upload() {
      return this._realXhr ? this._realXhr.upload : undefined;
    }

    addEventListener(type, listener) {
      if (!listener) return;
      let set = this._listeners.get(type);
      if (!set) {
        set = new Set();
        this._listeners.set(type, set);
      }
      set.add(listener);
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
      if (listeners) {
        for (const listener of listeners) {
          if (typeof listener === "function") {
            listener.call(this, event);
          } else if (typeof listener.handleEvent === "function") {
            listener.handleEvent(event);
          }
        }
      }
      return true;
    }

    open(method, url, async = true, username, password) {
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
      this.dispatchEvent(createSimpleEvent("readystatechange"));
    }

    setRequestHeader(name, value) {
      this._requestHeaders[name.toLowerCase()] = value;
      this._rawRequestHeaders.push([name, value]);
    }

    getResponseHeader(name) {
      if (this._realXhr) {
        return this._realXhr.getResponseHeader(name);
      }
      return this._responseHeaders[name.toLowerCase()] ?? null;
    }

    getAllResponseHeaders() {
      if (this._realXhr) {
        return this._realXhr.getAllResponseHeaders();
      }
      return Object.entries(this._responseHeaders)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\r\n");
    }

    overrideMimeType(mime) {
      if (this._realXhr) {
        this._realXhr.overrideMimeType(mime);
      }
    }

    abort() {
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
      this.dispatchEvent(createSimpleEvent("readystatechange"));
      this.dispatchEvent(createSimpleEvent("abort"));
      this.dispatchEvent(createSimpleEvent("loadend"));
    }

    send(body) {
      const reqDetails = {
        method: this._method,
        url: this._url,
        headers: { ...this._requestHeaders },
        body: parseBody(body)
      };

      if (!engine.shouldIntercept(this._url)) {
        engine.notifyPassthrough({ method: this._method, url: this._url });
        this._forwardToRealXHR(body, false, reqDetails);
        return;
      }

      const mode = engine.getMode();

      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const matchResult = engine.findMatch(reqDetails);
        const { signature, entry } = matchResult;

        if (entry) {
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

    _schedule(fn, delay) {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        this._timer = null;
        fn();
      }, delay);
      this._timer = timer;
      activeTimers.add(timer);
    }

    _deliverReplayedEntry(entry) {
      const complete = () => {
        if (this._aborted) return;

        this._status = entry.response.status || 200;
        this._statusText = entry.response.statusText || "";
        this._responseURL = this._url;
        this._responseHeaders = {
          ...(entry.response.headers || {}),
          "x-mock-replay-harness": "hit"
        };

        const rawBody = entry.response.body;
        if (rawBody === null || rawBody === undefined) {
          this._responseText = "";
        } else if (typeof rawBody === "string") {
          this._responseText = rawBody;
        } else {
          this._responseText = JSON.stringify(rawBody);
          if (!this._responseHeaders["content-type"]) {
            this._responseHeaders["content-type"] =
              entry.response.contentType || "application/json";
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
        this.dispatchEvent(createSimpleEvent("readystatechange"));

        this._readyState = HarnessedXMLHttpRequest.LOADING;
        this.dispatchEvent(createSimpleEvent("readystatechange"));

        this._readyState = HarnessedXMLHttpRequest.DONE;
        this.dispatchEvent(createSimpleEvent("readystatechange"));
        this.dispatchEvent(createSimpleEvent("load"));
        this.dispatchEvent(createSimpleEvent("loadend"));
      };

      this.dispatchEvent(createSimpleEvent("loadstart"));
      if (!this._async) {
        complete();
      } else {
        this._schedule(complete, Math.max(0, engine.replayDelayMs));
      }
    }

    _deliverMissError(error) {
      const fail = () => {
        if (this._aborted) return;
        this._status = 0;
        this._statusText = "";
        this._responseText = "";
        this._response = null;
        this._readyState = HarnessedXMLHttpRequest.DONE;
        if (typeof console !== "undefined" && typeof console.warn === "function") {
          console.warn(error.message);
        }
        this.dispatchEvent(createSimpleEvent("readystatechange"));
        this.dispatchEvent(createSimpleEvent("error"));
        this.dispatchEvent(createSimpleEvent("loadend"));
      };

      if (!this._async) {
        fail();
      } else {
        this._schedule(fail, 0);
      }
    }

    _forwardToRealXHR(body, shouldRecord, reqDetails) {
      const realXhr = new OriginalXHR();
      this._realXhr = realXhr;
      const startTime = Date.now();

      if (this._user !== undefined) {
        realXhr.open(
          this._method,
          this._url,
          this._async,
          this._user,
          this._password
        );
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

      let recordPromise = Promise.resolve();

      realXhr.addEventListener("load", (ev) => {
        const finalize = () => {
          this.dispatchEvent(ev);
        };

        if (!shouldRecord) {
          finalize();
          return;
        }

        const durationMs = Date.now() - startTime;
        const responseHeaders = parseRawHeadersString(realXhr.getAllResponseHeaders());
        const contentType = realXhr.getResponseHeader("content-type") || "";

        let responseBody = null;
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
        ).catch((err) => {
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

  target.XMLHttpRequest = HarnessedXMLHttpRequest;

  return function uninstallXHRHarness() {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.XMLHttpRequest = OriginalXHR;
  };
}
