import { MockReplayEngine } from "../core/engine.js";
import { normalizeHeaders } from "../core/sanitizer.js";
import { MockReplayMissError, MockReplaySequenceExhaustedError } from "../core/types.js";

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const STRIPPED_REPLAY_HEADERS = new Set([
  "content-length",
  "content-encoding",
  "transfer-encoding"
]);

function sleep(ms, activeTimers) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      resolve();
    }, ms);
    activeTimers.add(timer);
  });
}

function parseRawBody(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (typeof URLSearchParams !== "undefined" && raw instanceof URLSearchParams) {
    return raw.toString();
  }
  return raw;
}

async function extractRequestDetails(input, init = {}) {
  let url;
  let method;
  let headers = {};
  let rawBody = init.body;

  if (typeof input === "string") {
    url = input;
    method = (init.method || "GET").toUpperCase();
    headers = normalizeHeaders(init.headers);
  } else if (input instanceof URL) {
    url = input.toString();
    method = (init.method || "GET").toUpperCase();
    headers = normalizeHeaders(init.headers);
  } else {
    url = input.url;
    method = (init.method || input.method || "GET").toUpperCase();
    headers = {
      ...normalizeHeaders(input.headers),
      ...normalizeHeaders(init.headers)
    };
    if (rawBody === undefined && input.body !== null) {
      try {
        rawBody = await input.clone().text();
      } catch {
        rawBody = null;
      }
    }
  }

  return {
    method,
    url,
    headers,
    body: parseRawBody(rawBody)
  };
}

function buildReplayResponse(entry) {
  const status = entry.response.status || 200;
  const statusText = entry.response.statusText || "";
  const headers = new Headers();

  if (entry.response.headers) {
    for (const [key, value] of Object.entries(entry.response.headers)) {
      if (!STRIPPED_REPLAY_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    }
  }

  headers.set("x-mock-replay-harness", "hit");

  if (NULL_BODY_STATUSES.has(status)) {
    return new Response(null, { status, statusText, headers });
  }

  const rawBody = entry.response.body;
  let serializedBody = null;

  if (rawBody === null || rawBody === undefined) {
    serializedBody = "";
  } else if (typeof rawBody === "string") {
    serializedBody = rawBody;
    if (!headers.has("content-type")) {
      headers.set("content-type", entry.response.contentType || "text/plain; charset=utf-8");
    }
  } else {
    serializedBody = JSON.stringify(rawBody);
    if (!headers.has("content-type")) {
      headers.set("content-type", entry.response.contentType || "application/json");
    }
  }

  return new Response(serializedBody, { status, statusText, headers });
}

export function installFetchHarness(optionsOrEngine = {}) {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = typeof window !== "undefined" ? window : globalThis;

  if (typeof target.fetch !== "function") {
    throw new Error(
      "[Mock & Replay Harness] fetch is not available in this environment."
    );
  }

  const rawOriginalFetch = target.fetch;
  const originalFetch = rawOriginalFetch.bind(target);
  const activeTimers = new Set();

  target.fetch = async function harnessedFetch(input, init = {}) {
    // Fast-path passthrough: zero interference with native fetch behavior
    if (engine.isPassthroughMode()) {
      engine.notifyPassthrough();
      return originalFetch(input, init);
    }

    const reqDetails = await extractRequestDetails(input, init);

    if (!engine.shouldIntercept(reqDetails.url)) {
      engine.notifyPassthrough({ method: reqDetails.method, url: reqDetails.url });
      return originalFetch(input, init);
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
          method: reqDetails.method,
          url: reqDetails.url
        });
        if (engine.replayDelayMs > 0) {
          await sleep(engine.replayDelayMs, activeTimers);
        }
        return buildReplayResponse(entry);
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

        if (matchResult.exhausted) {
          throw new MockReplaySequenceExhaustedError(
            signature,
            reqDetails.method || "GET",
            reqDetails.url,
            {
              sessionId: matchResult.sessionId,
              occurrence: matchResult.occurrence,
              total: matchResult.total,
              protocol: matchResult.protocol,
              diagnostics: matchResult.diagnostics
            }
          );
        }

        throw new MockReplayMissError(
          signature,
          reqDetails.method || "GET",
          reqDetails.url,
          {
            sessionId: matchResult.sessionId,
            occurrence: matchResult.occurrence,
            protocol: matchResult.protocol,
            diagnostics: matchResult.diagnostics
          }
        );
      }
    }

    const startTime = Date.now();
    const realResponse = await originalFetch(input, init);
    const durationMs = Date.now() - startTime;
    const cloned = realResponse.clone();

    const responseHeaders = normalizeHeaders(cloned.headers);
    const contentType = cloned.headers.get("content-type") || "";

    let responseBody = null;
    if (!NULL_BODY_STATUSES.has(cloned.status)) {
      const text = await cloned.text();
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

    await engine.record(
      reqDetails,
      {
        status: realResponse.status,
        statusText: realResponse.statusText,
        headers: responseHeaders,
        body: responseBody,
        contentType: contentType || undefined
      },
      durationMs
    );

    return realResponse;
  };

  return function uninstallFetchHarness() {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.fetch = rawOriginalFetch;
  };
}
