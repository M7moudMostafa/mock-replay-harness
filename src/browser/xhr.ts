import { MockReplayEngine } from "../core/engine.js";
import {
  MockReplayMissError,
  type FixtureEntry,
  type HarnessOptions,
  type MatchRequestInput
} from "../core/types.js";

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

function parseBody(body: unknown): unknown {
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

function createSimpleEvent(type: string): Event {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return { type } as Event;
}

export function installXHRHarness(
  optionsOrEngine: HarnessOptions | MockReplayEngine = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = (typeof window !== "undefined" ? window : globalThis) as typeof globalThis & {
    XMLHttpRequest?: typeof XMLHttpRequest;
  };

  if (typeof target.XMLHttpRequest !== "function") {
    throw new Error(
      "[Mock & Replay Harness] XMLHttpRequest is not available in this environment."
    );
  }

  const OriginalXHR = target.XMLHttpRequest;

  class HarnessedXMLHttpRequest {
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
    private _user?: string | null;
    private _password?: string | null;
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

    public responseType: XMLHttpRequestResponseType = "";
    public timeout = 0;
    public withCredentials = false;

    public onreadystatechange: ((this: XMLHttpRequest, ev: Event) => unknown) | null = null;
    public onload: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public onloadstart: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public onloadend: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public onerror: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public onabort: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public ontimeout: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;
    public onprogress: ((this: XMLHttpRequest, ev: ProgressEvent) => unknown) | null = null;

    private _listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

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
      return this._realXhr ? this._realXhr.response : this._response;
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
      listener: EventListenerOrEventListenerObject | null
    ): void {
      if (!listener) return;
      let set = this._listeners.get(type);
      if (!set) {
        set = new Set();
        this._listeners.set(type, set);
      }
      set.add(listener);
    }

    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null
    ): void {
      if (!listener) return;
      this._listeners.get(type)?.delete(listener);
    }

    dispatchEvent(event: Event): boolean {
      const handlerName = `on${event.type}` as keyof this;
      const handler = this[handlerName];
      if (typeof handler === "function") {
        (handler as (ev: Event) => unknown).call(this, event);
      }

      const listeners = this._listeners.get(event.type);
      if (listeners) {
        for (const listener of listeners) {
          if (typeof listener === "function") {
            listener.call(this as unknown as XMLHttpRequest, event);
          } else if (typeof listener.handleEvent === "function") {
            listener.handleEvent(event);
          }
        }
      }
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
      this.dispatchEvent(createSimpleEvent("readystatechange"));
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

    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      const reqDetails: MatchRequestInput = {
        method: this._method,
        url: this._url,
        headers: { ...this._requestHeaders },
        body: parseBody(body)
      };

      if (!engine.shouldIntercept(this._url)) {
        engine.notifyPassthrough();
        this._forwardToRealXHR(body, false, reqDetails);
        return;
      }

      const mode = engine.getMode();

      if (mode === "replay" || mode === "strict" || mode === "auto") {
        const { signature, entry } = engine.findMatch(reqDetails);

        if (entry) {
          engine.notifyHit(entry);
          this._deliverReplayedEntry(entry);
          return;
        }

        if (engine.isReplayOnlyMode()) {
          engine.notifyMiss(signature, reqDetails);
          const err = new MockReplayMissError(signature, this._method, this._url);
          this._deliverMissError(err);
          return;
        }
      }

      this._forwardToRealXHR(body, true, reqDetails);
    }

    private _deliverReplayedEntry(entry: FixtureEntry): void {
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
        this._timer = setTimeout(complete, Math.max(0, engine.replayDelayMs));
      }
    }

    private _deliverMissError(error: MockReplayMissError): void {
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
        this._timer = setTimeout(fail, 0);
      }
    }

    private _forwardToRealXHR(
      body: Document | XMLHttpRequestBodyInit | null | undefined,
      shouldRecord: boolean,
      reqDetails: MatchRequestInput
    ): void {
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

      let recordPromise: Promise<unknown> = Promise.resolve();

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

        let responseBody: unknown = null;
        if (realXhr.responseType === "json") {
          responseBody = realXhr.response;
        } else {
          const text = realXhr.responseText;
          if (
            contentType.toLowerCase().includes("application/json") ||
            contentType.toLowerCase().includes("+json")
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
        );
        void recordPromise.finally(finalize);
      });

      realXhr.addEventListener("loadend", (ev) => {
        void recordPromise.finally(() => {
          this.dispatchEvent(ev);
        });
      });

      realXhr.send(body as XMLHttpRequestBodyInit | null | undefined);
    }
  }

  target.XMLHttpRequest = HarnessedXMLHttpRequest as unknown as typeof XMLHttpRequest;

  return function uninstallXHRHarness(): void {
    target.XMLHttpRequest = OriginalXHR;
  };
}
