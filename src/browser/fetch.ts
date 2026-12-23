import { MockReplayEngine } from "../core/engine.js";
import { normalizeHeaders } from "../core/sanitizer.js";
import { parseStructuredBody } from "../core/shared.js";
import { buildMissStrictViolation, buildPassthroughBlockedViolation } from "../core/strict.js";
import {
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  type FixtureEntry,
  type MockReplayEngineOptions,
  type RequestInput
} from "../core/types.js";
import { getGlobalTarget } from "./events.js";

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const STRIPPED_REPLAY_HEADERS = new Set([
  "content-length",
  "content-encoding",
  "transfer-encoding"
]);

function sleep(ms: number, activeTimers: Set<ReturnType<typeof setTimeout>>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      resolve();
    }, ms);
    activeTimers.add(timer);
  });
}

async function extractRequestDetails(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<RequestInput & { method: string }> {
  let url: string;
  let method: string;
  let headers: Record<string, string> = {};
  let rawBody: unknown = init.body;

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
    body: parseStructuredBody(rawBody)
  };
}

function buildReplayResponse(entry: FixtureEntry): Response {
  const status = entry.response.status || 200;
  const statusText = entry.response.statusText || "";
  const headers = new Headers();

  for (const [key, value] of Object.entries(entry.response.headers)) {
    if (!STRIPPED_REPLAY_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  }

  headers.set("x-mock-replay-harness", "hit");

  if (NULL_BODY_STATUSES.has(status)) {
    return new Response(null, { status, statusText, headers });
  }

  const rawBody = entry.response.body;
  let serializedBody: string;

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

/**
 * Installs a deterministic Fetch API recording and replay interceptor.
 * Returns a cleanup function that cancels pending replay timers and restores native `fetch`.
 */
export function installFetchHarness(
  optionsOrEngine: MockReplayEngine | MockReplayEngineOptions = {}
): () => void {
  const engine =
    optionsOrEngine instanceof MockReplayEngine
      ? optionsOrEngine
      : new MockReplayEngine(optionsOrEngine);

  const target = getGlobalTarget();

  if (typeof target.fetch !== "function") {
    throw new Error("[Mock & Replay Harness] fetch is not available in this environment.");
  }

  const rawOriginalFetch = target.fetch;
  const originalFetch = rawOriginalFetch.bind(target);
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  target.fetch = async function harnessedFetch(
    input: RequestInfo | URL,
    init: RequestInit = {}
  ): Promise<Response> {
    if (engine.isPassthroughMode()) {
      engine.notifyPassthrough();
      return originalFetch(input, init);
    }

    const reqDetails = await extractRequestDetails(input, init);

    if (!engine.shouldIntercept(reqDetails.url)) {
      if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
        const violation = engine.recordStrictViolation(
          buildPassthroughBlockedViolation(
            { method: reqDetails.method, url: reqDetails.url },
            engine.resolveSessionId(reqDetails),
            engine.resolveScenario(reqDetails)
          )
        );
        throw new MockReplayStrictError(violation);
      }
      engine.notifyPassthrough({ method: reqDetails.method, url: reqDetails.url });
      return originalFetch(input, init);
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
            throw new MockReplayStrictError(recorded);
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

        const shouldThrowStrict =
          engine.isStrictMode() &&
          (matchResult.exhausted
            ? engine.strictConfig.failOnSequenceExhausted
            : engine.strictConfig.failOnMissing);
        if (shouldThrowStrict) {
          const violation = engine.recordStrictViolation(
            buildMissStrictViolation(reqDetails, matchResult)
          );
          throw new MockReplayStrictError(violation);
        }

        const method = reqDetails.method;
        if (matchResult.exhausted) {
          throw new MockReplaySequenceExhaustedError(signature, method, reqDetails.url, {
            sessionId: matchResult.sessionId,
            occurrence: matchResult.occurrence,
            total: matchResult.total,
            protocol: matchResult.protocol,
            diagnostics: matchResult.diagnostics
          });
        }

        throw new MockReplayMissError(signature, method, reqDetails.url, {
          sessionId: matchResult.sessionId,
          occurrence: matchResult.occurrence,
          protocol: matchResult.protocol,
          diagnostics: matchResult.diagnostics
        });
      }
    }

    const startTime = Date.now();
    const realResponse = await originalFetch(input, init);
    const durationMs = Date.now() - startTime;
    const cloned = realResponse.clone();

    const responseHeaders = normalizeHeaders(cloned.headers);
    const contentType = cloned.headers.get("content-type") || "";

    let responseBody: unknown = null;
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

  return function uninstallFetchHarness(): void {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    target.fetch = rawOriginalFetch;
  };
}
