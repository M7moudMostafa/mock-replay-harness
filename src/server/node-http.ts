/**
 * Native Node.js `node:http` and `node:https` recording and replay interceptor.
 * Enables deterministic offline testing for Node.js HTTP clients (axios, got,
 * superagent, http.request, https.get, etc.) without a browser environment
 * and with zero runtime dependencies.
 */

import { EventEmitter } from "node:events";
import http, { type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { ChaosHttpDecision } from "../core/chaos/engine.js";
import { MockReplayEngine } from "../core/engine.js";
import { normalizeHeaders } from "../core/sanitizer.js";
import { parseStructuredBody } from "../core/shared.js";
import { buildMissStrictViolation, buildPassthroughBlockedViolation } from "../core/strict.js";
import {
  MockReplayChaosError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  type MockReplayEngineOptions,
  type RecordedResponse,
  type RequestInput
} from "../core/types.js";

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

type NodeResponseCallback = (res: IncomingMessage) => void;
type NodeRequestFn = (
  urlOrOptions: string | URL | RequestOptions,
  optionsOrCallback?: RequestOptions | NodeResponseCallback,
  callback?: NodeResponseCallback
) => ClientRequest;

interface ParsedNodeHttpCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  options: RequestOptions;
  callback?: NodeResponseCallback;
  protocol: "http:" | "https:";
}

function normalizeNodeHeaders(
  raw: http.OutgoingHttpHeaders | readonly string[] | undefined
): Record<string, string> {
  if (!raw) return {};
  const result: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      result[String(raw[i]).toLowerCase()] = String(raw[i + 1]);
    }
    return result;
  }
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    result[key.toLowerCase()] = Array.isArray(val) ? val.join(", ") : String(val);
  }
  return result;
}

function buildUrlFromOptions(defaultProtocol: "http:" | "https:", opts: RequestOptions): string {
  const protocol = opts.protocol || defaultProtocol;
  const rawHost = opts.hostname || opts.host || "localhost";
  const hasPortInHost = rawHost.includes(":");
  const defaultPort = protocol === "https:" ? "443" : "80";
  const portStr = opts.port !== undefined && opts.port !== null ? String(opts.port) : "";
  const portPart = portStr && !hasPortInHost && portStr !== defaultPort ? `:${portStr}` : "";
  const rawPath = opts.path || "/";
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return `${protocol}//${rawHost}${portPart}${normalizedPath}`;
}

export function parseNodeHttpArgs(
  defaultProtocol: "http:" | "https:",
  urlOrOptions: string | URL | RequestOptions,
  optionsOrCallback?: RequestOptions | NodeResponseCallback,
  callback?: NodeResponseCallback
): ParsedNodeHttpCall {
  let urlObj: URL | null = null;
  let opts: RequestOptions = {};
  let cb: NodeResponseCallback | undefined = callback;

  if (typeof urlOrOptions === "string") {
    urlObj = new URL(urlOrOptions);
    if (typeof optionsOrCallback === "function") {
      cb = optionsOrCallback;
    } else if (optionsOrCallback) {
      opts = { ...optionsOrCallback };
    }
  } else if (urlOrOptions instanceof URL) {
    urlObj = urlOrOptions;
    if (typeof optionsOrCallback === "function") {
      cb = optionsOrCallback;
    } else if (optionsOrCallback) {
      opts = { ...optionsOrCallback };
    }
  } else {
    opts = { ...urlOrOptions };
    if (typeof optionsOrCallback === "function") {
      cb = optionsOrCallback;
    }
  }

  let finalUrl: string;
  let protocol: "http:" | "https:";
  if (urlObj) {
    finalUrl = urlObj.toString();
    protocol = urlObj.protocol === "https:" ? "https:" : "http:";
    opts = {
      protocol,
      hostname: urlObj.hostname,
      ...(urlObj.port ? { port: urlObj.port } : {}),
      path: `${urlObj.pathname}${urlObj.search}`,
      ...opts
    };
  } else {
    finalUrl = buildUrlFromOptions(defaultProtocol, opts);
    protocol = opts.protocol === "https:" ? "https:" : defaultProtocol;
  }

  const method = (opts.method || "GET").toUpperCase();
  const headers = normalizeNodeHeaders(opts.headers);

  return {
    url: finalUrl,
    method,
    headers,
    options: { ...opts, method },
    callback: cb,
    protocol
  };
}

function serializeReplayResponseBody(
  response: RecordedResponse,
  includeHitHeader = true,
  preserveInvalidHeaders = false
): {
  buffer: Buffer;
  headers: Record<string, string>;
} {
  const status = response.status || 200;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(response.headers)) {
    const lower = k.toLowerCase();
    if (
      preserveInvalidHeaders ||
      (lower !== "content-length" && lower !== "content-encoding" && lower !== "transfer-encoding")
    ) {
      headers[lower] = v;
    }
  }
  if (includeHitHeader) {
    headers["x-mock-replay-harness"] = "hit";
  }

  if (NULL_BODY_STATUSES.has(status)) {
    return { buffer: Buffer.alloc(0), headers };
  }

  const rawBody = response.body;
  let text: string;
  if (rawBody === null || rawBody === undefined) {
    text = "";
  } else if (typeof rawBody === "string") {
    text = rawBody;
    if (!headers["content-type"]) {
      headers["content-type"] = response.contentType || "text/plain; charset=utf-8";
    }
  } else {
    text = JSON.stringify(rawBody);
    if (!headers["content-type"]) {
      headers["content-type"] = response.contentType || "application/json";
    }
  }

  const buffer = Buffer.from(text, "utf-8");
  if (!preserveInvalidHeaders) {
    headers["content-length"] = String(buffer.byteLength);
  }
  return { buffer, headers };
}

function createMockIncomingMessageFromResponse(
  response: RecordedResponse,
  includeHitHeader = true,
  preserveInvalidHeaders = false
): IncomingMessage {
  const { buffer, headers } = serializeReplayResponseBody(
    response,
    includeHitHeader,
    preserveInvalidHeaders
  );
  const stream = Readable.from(buffer.byteLength > 0 ? [buffer] : []);

  const rawHeaders: string[] = [];
  for (const [k, v] of Object.entries(headers)) {
    rawHeaders.push(k, v);
  }

  const msg = stream as unknown as IncomingMessage & {
    statusCode: number;
    statusMessage: string;
    headers: http.IncomingHttpHeaders;
    rawHeaders: string[];
    httpVersion: string;
    complete: boolean;
  };
  msg.statusCode = response.status || 200;
  msg.statusMessage = response.statusText || "";
  msg.headers = headers;
  msg.rawHeaders = rawHeaders;
  msg.httpVersion = "1.1";
  msg.complete = true;

  return msg;
}

function createRecordingProxyMessage(
  realRes: IncomingMessage,
  reqDetails: RequestInput,
  engine: MockReplayEngine,
  startTime: number
): IncomingMessage {
  const chunks: Buffer[] = [];
  const proxy = new Readable({
    read() {
      // Data is pushed reactively from realRes events
    }
  });

  const proxyMsg = proxy as unknown as IncomingMessage & {
    statusCode?: number;
    statusMessage?: string;
    headers: http.IncomingHttpHeaders;
    rawHeaders: string[];
    httpVersion: string;
    complete: boolean;
  };
  proxyMsg.statusCode = realRes.statusCode;
  proxyMsg.statusMessage = realRes.statusMessage;
  proxyMsg.headers = { ...realRes.headers };
  proxyMsg.rawHeaders = [...realRes.rawHeaders];
  proxyMsg.httpVersion = realRes.httpVersion;
  proxyMsg.complete = false;

  realRes.on("data", (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buf);
    proxy.push(buf);
  });

  realRes.on("end", () => {
    const durationMs = Date.now() - startTime;
    const status = realRes.statusCode ?? 200;
    const responseHeaders = normalizeHeaders(realRes.headers);
    const contentType = responseHeaders["content-type"] || "";

    let responseBody: unknown = null;
    if (!NULL_BODY_STATUSES.has(status)) {
      const text = Buffer.concat(chunks).toString("utf-8");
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

    void engine
      .record(
        reqDetails,
        {
          status,
          statusText: realRes.statusMessage || "",
          headers: responseHeaders,
          body: responseBody,
          contentType: contentType || undefined
        },
        durationMs
      )
      .catch((err: unknown) => {
        engine.logger.warn(
          `Failed to record Node HTTP response: ${err instanceof Error ? err.message : String(err)}`
        );
      })
      .finally(() => {
        proxyMsg.complete = true;
        proxy.push(null);
      });
  });

  realRes.on("error", (err) => {
    proxy.destroy(err);
  });

  return proxyMsg;
}

/**
 * Installs a deterministic interceptor for Node.js `http.request`, `http.get`,
 * `https.request`, and `https.get`. Returns a cleanup function that restores
 * native Node HTTP methods and cancels all pending replay timers.
 */
export function installNodeHttpHarness(
  optionsOrEngine: MockReplayEngine | MockReplayEngineOptions = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const originalHttpRequest = http.request;
  const originalHttpGet = http.get;
  const originalHttpsRequest = https.request;
  const originalHttpsGet = https.get;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  function trackTimer(fn: () => void, delay: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, delay);
    activeTimers.add(timer);
    return timer;
  }

  function createHarnessedRequest(
    defaultProtocol: "http:" | "https:",
    urlOrOptions: string | URL | RequestOptions,
    optionsOrCallback?: RequestOptions | NodeResponseCallback,
    callback?: NodeResponseCallback
  ): ClientRequest {
    const parsed = parseNodeHttpArgs(defaultProtocol, urlOrOptions, optionsOrCallback, callback);
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = { ...parsed.headers };

    let aborted = false;
    let destroyed = false;
    let writableEnded = false;
    let writableFinished = false;
    let realReq: ClientRequest | null = null;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const reqEmitter = new EventEmitter();
    if (parsed.callback) {
      reqEmitter.once("response", parsed.callback);
    }

    const emitAsyncError = (err: Error, delayMs = 0): void => {
      pendingTimer = trackTimer(() => {
        pendingTimer = null;
        reqEmitter.emit("error", err);
        reqEmitter.emit("close");
      }, delayMs);
    };

    const emitMockResponse = (
      response: RecordedResponse,
      includeHitHeader: boolean,
      delayMs: number,
      preserveInvalidHeaders = false
    ): void => {
      pendingTimer = trackTimer(() => {
        pendingTimer = null;
        const mockRes = createMockIncomingMessageFromResponse(
          response,
          includeHitHeader,
          preserveInvalidHeaders
        );
        writableFinished = true;
        reqEmitter.emit("finish");
        reqEmitter.emit("response", mockRes);
        reqEmitter.emit("close");
      }, delayMs);
    };

    const forwardLive = (
      shouldRecord: boolean,
      reqDetails: RequestInput,
      chaosDecision?: ChaosHttpDecision
    ): void => {
      const startTime = Date.now();
      const origFn = (
        parsed.protocol === "https:" ? originalHttpsRequest : originalHttpRequest
      ) as NodeRequestFn;

      const forwardOpts: RequestOptions = {
        ...parsed.options,
        headers: { ...headers }
      };

      const needsResponseChaos = Boolean(
        chaosDecision?.applied &&
        (chaosDecision.malformed ||
          chaosDecision.responseDelayMs > 0 ||
          chaosDecision.bandwidthBytesPerSec !== null ||
          chaosDecision.timeoutMs !== null)
      );

      const live = origFn(forwardOpts, (realRes) => {
        if (needsResponseChaos && chaosDecision) {
          const resChunks: Buffer[] = [];
          realRes.on("data", (chunk: Buffer | string) => {
            resChunks.push(Buffer.from(chunk));
          });
          realRes.on("end", () => {
            const durationMs = Date.now() - startTime;
            const status = realRes.statusCode!;
            const responseHeaders = normalizeHeaders(realRes.headers);
            const contentType = responseHeaders["content-type"] || "";
            const text = NULL_BODY_STATUSES.has(status)
              ? ""
              : Buffer.concat(resChunks).toString("utf-8");
            const cleanRecorded: RecordedResponse = {
              status,
              statusText: String(realRes.statusMessage),
              headers: responseHeaders,
              body: NULL_BODY_STATUSES.has(status) ? null : parseStructuredBody(text),
              contentType: contentType || undefined
            };

            const finalize = (): void => {
              const afterChaos = engine.chaos.applyHttpResponseChaos(cleanRecorded, chaosDecision);
              if (afterChaos.timedOut) {
                emitAsyncError(
                  new MockReplayChaosError(
                    `Simulated response timeout exceeded for ${parsed.method} ${parsed.url}`,
                    {
                      faultType: "timeout",
                      failureCode: "ETIMEDOUT",
                      scenarioName: chaosDecision.scenarioName,
                      url: parsed.url,
                      method: parsed.method
                    }
                  ),
                  afterChaos.extraDelayMs
                );
                return;
              }
              emitMockResponse(
                afterChaos.response,
                false,
                afterChaos.extraDelayMs,
                chaosDecision.malformed?.type === "invalid-headers"
              );
            };

            if (shouldRecord) {
              void engine
                .record(reqDetails, cleanRecorded, durationMs)
                .catch((err: Error) => {
                  engine.logger.warn(`Failed to record Node HTTP response: ${err.message}`);
                })
                .finally(finalize);
            } else {
              finalize();
            }
          });
          return;
        }

        const deliveredRes = shouldRecord
          ? createRecordingProxyMessage(realRes, reqDetails, engine, startTime)
          : realRes;
        writableFinished = true;
        reqEmitter.emit("finish");
        reqEmitter.emit("response", deliveredRes);
      });
      realReq = live;

      live.on("error", (err) => {
        if (!destroyed) {
          reqEmitter.emit("error", err);
        }
      });
      live.on("close", () => {
        if (!needsResponseChaos) {
          reqEmitter.emit("close");
        }
      });

      for (const chunk of chunks) {
        live.write(chunk);
      }
      live.end();
    };

    Object.defineProperties(reqEmitter, {
      aborted: { get: () => aborted, enumerable: true },
      destroyed: { get: () => destroyed, enumerable: true },
      writableEnded: { get: () => writableEnded, enumerable: true },
      writableFinished: { get: () => writableFinished, enumerable: true }
    });

    const clientReq = Object.assign(reqEmitter, {
      method: parsed.method,
      path: parsed.options.path || "/",
      protocol: parsed.protocol,
      setHeader(name: string, value: string | number | readonly string[]): ClientRequest {
        headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        return clientReq as unknown as ClientRequest;
      },
      getHeader(name: string): string | undefined {
        return headers[name.toLowerCase()];
      },
      getHeaders(): Record<string, string> {
        return { ...headers };
      },
      removeHeader(name: string): void {
        delete headers[name.toLowerCase()];
      },
      flushHeaders(): void {
        // Headers are flushed upon end()
      },
      setTimeout(_ms: number, cb?: () => void): ClientRequest {
        if (cb) {
          reqEmitter.once("timeout", cb);
        }
        return clientReq as unknown as ClientRequest;
      },
      write(
        chunk: string | Buffer | Uint8Array,
        encodingOrCb?: BufferEncoding | ((error?: Error | null) => void),
        cb?: (error?: Error | null) => void
      ): boolean {
        if (typeof chunk === "string") {
          const enc = typeof encodingOrCb === "string" ? encodingOrCb : "utf-8";
          chunks.push(Buffer.from(chunk, enc));
        } else {
          chunks.push(Buffer.from(chunk));
        }
        const doneCb = typeof encodingOrCb === "function" ? encodingOrCb : cb;
        doneCb?.(null);
        return true;
      },
      end(
        chunkOrCb?: string | Buffer | Uint8Array | (() => void),
        encodingOrCb?: BufferEncoding | (() => void),
        cb?: () => void
      ): ClientRequest {
        if (writableEnded) {
          return clientReq as unknown as ClientRequest;
        }
        let doneCb: (() => void) | undefined = cb;
        if (typeof chunkOrCb === "function") {
          doneCb = chunkOrCb;
        } else if (chunkOrCb !== undefined) {
          if (typeof chunkOrCb === "string") {
            const enc = typeof encodingOrCb === "string" ? encodingOrCb : "utf-8";
            chunks.push(Buffer.from(chunkOrCb, enc));
          } else {
            chunks.push(Buffer.from(chunkOrCb));
          }
          if (typeof encodingOrCb === "function") {
            doneCb = encodingOrCb;
          }
        }
        writableEnded = true;
        doneCb?.();

        const rawBodyStr = chunks.length > 0 ? Buffer.concat(chunks).toString("utf-8") : null;
        const reqDetails: RequestInput = {
          method: parsed.method,
          url: parsed.url,
          headers: { ...headers },
          body: parseStructuredBody(rawBodyStr)
        };

        const chaosDecision = engine.evaluateHttpChaos(reqDetails);

        const dispatchAfterRequestChaos = (): void => {
          if (chaosDecision.applied) {
            if (chaosDecision.networkError) {
              emitAsyncError(chaosDecision.networkError);
              return;
            }
            if (chaosDecision.httpErrorResponse) {
              emitMockResponse(chaosDecision.httpErrorResponse, false, 0);
              return;
            }
          }

          if (engine.isPassthroughMode()) {
            engine.notifyPassthrough({ method: parsed.method, url: parsed.url });
            forwardLive(false, reqDetails, chaosDecision);
            return;
          }

          if (!engine.shouldIntercept(parsed.url)) {
            if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
              const violation = engine.recordStrictViolation(
                buildPassthroughBlockedViolation(
                  { method: parsed.method, url: parsed.url },
                  engine.resolveSessionId(reqDetails),
                  engine.resolveScenario(reqDetails)
                )
              );
              emitAsyncError(new MockReplayStrictError(violation));
              return;
            }
            engine.notifyPassthrough({ method: parsed.method, url: parsed.url });
            forwardLive(false, reqDetails, chaosDecision);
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
                  emitAsyncError(new MockReplayStrictError(recorded));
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
                method: parsed.method,
                url: parsed.url
              });

              let finalResponse = entry.response;
              let totalDelayMs = Math.max(0, engine.replayDelayMs);
              if (chaosDecision.applied) {
                const afterChaos = engine.chaos.applyHttpResponseChaos(
                  entry.response,
                  chaosDecision
                );
                finalResponse = afterChaos.response;
                totalDelayMs += afterChaos.extraDelayMs;
                if (afterChaos.timedOut) {
                  emitAsyncError(
                    new MockReplayChaosError(
                      `Simulated response timeout exceeded for ${parsed.method} ${parsed.url}`,
                      {
                        faultType: "timeout",
                        failureCode: "ETIMEDOUT",
                        scenarioName: chaosDecision.scenarioName,
                        url: parsed.url,
                        method: parsed.method,
                        protocol: matchResult.protocol
                      }
                    ),
                    totalDelayMs
                  );
                  return;
                }
              }

              emitMockResponse(
                finalResponse,
                true,
                totalDelayMs,
                chaosDecision.malformed?.type === "invalid-headers"
              );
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
                emitAsyncError(new MockReplayStrictError(violation));
                return;
              }

              const err = matchResult.exhausted
                ? new MockReplaySequenceExhaustedError(signature, parsed.method, parsed.url, {
                    sessionId: matchResult.sessionId,
                    occurrence: matchResult.occurrence,
                    total: matchResult.total,
                    protocol: matchResult.protocol,
                    diagnostics: matchResult.diagnostics
                  })
                : new MockReplayMissError(signature, parsed.method, parsed.url, {
                    sessionId: matchResult.sessionId,
                    occurrence: matchResult.occurrence,
                    protocol: matchResult.protocol,
                    diagnostics: matchResult.diagnostics
                  });
              emitAsyncError(err);
              return;
            }
          }

          forwardLive(true, reqDetails, chaosDecision);
        };

        if (chaosDecision.applied && chaosDecision.requestDelayMs > 0) {
          pendingTimer = trackTimer(() => {
            pendingTimer = null;
            dispatchAfterRequestChaos();
          }, chaosDecision.requestDelayMs);
        } else {
          dispatchAfterRequestChaos();
        }

        return clientReq as unknown as ClientRequest;
      },
      abort(): void {
        aborted = true;
        if (pendingTimer !== null) {
          clearTimeout(pendingTimer);
          activeTimers.delete(pendingTimer);
          pendingTimer = null;
        }
        if (realReq) {
          realReq.destroy();
        }
        reqEmitter.emit("abort");
        reqEmitter.emit("close");
      },
      destroy(err?: Error): ClientRequest {
        destroyed = true;
        if (pendingTimer !== null) {
          clearTimeout(pendingTimer);
          activeTimers.delete(pendingTimer);
          pendingTimer = null;
        }
        if (realReq) {
          realReq.destroy(err);
        }
        if (err) {
          reqEmitter.emit("error", err);
        }
        reqEmitter.emit("close");
        return clientReq as unknown as ClientRequest;
      }
    });

    return clientReq as unknown as ClientRequest;
  }

  const httpMod = http as unknown as {
    request: NodeRequestFn;
    get: NodeRequestFn;
  };
  const httpsMod = https as unknown as {
    request: NodeRequestFn;
    get: NodeRequestFn;
  };

  httpMod.request = (urlOrOptions, optionsOrCallback, callback) =>
    createHarnessedRequest("http:", urlOrOptions, optionsOrCallback, callback);

  httpMod.get = (urlOrOptions, optionsOrCallback, callback) => {
    const req = createHarnessedRequest("http:", urlOrOptions, optionsOrCallback, callback);
    req.end();
    return req;
  };

  httpsMod.request = (urlOrOptions, optionsOrCallback, callback) =>
    createHarnessedRequest("https:", urlOrOptions, optionsOrCallback, callback);

  httpsMod.get = (urlOrOptions, optionsOrCallback, callback) => {
    const req = createHarnessedRequest("https:", urlOrOptions, optionsOrCallback, callback);
    req.end();
    return req;
  };

  let uninstalled = false;
  return function uninstallNodeHttpHarness(): void {
    if (uninstalled) return;
    uninstalled = true;
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    http.request = originalHttpRequest;
    http.get = originalHttpGet;
    https.request = originalHttpsRequest;
    https.get = originalHttpsGet;
  };
}
