/**
 * Strict mode helpers for deterministic replay enforcement, request/response
 * mismatch detection, and actionable diagnostic violation reporting.
 * Browser-safe: uses zero Node.js built-ins.
 */

import { isPlainObject } from "./shared.js";
import type {
  FixtureEntry,
  MatchResult,
  NormalizedStrictConfig,
  ProtocolName,
  RealtimeKind,
  RequestInput,
  StrictViolation,
  StrictViolationInput,
  StrictViolationKind
} from "./types.js";

/**
 * Computes a deterministic identity key for tracking used vs unused fixtures
 * across adapted or cloned fixture entries.
 */
export function getFixtureIdentityKey(entry: FixtureEntry): string {
  const sessionPart = entry.sessionId ?? "";
  const scenarioPart = entry.scenario ?? "";
  const seqPart = typeof entry.sequenceIndex === "number" ? String(entry.sequenceIndex) : "0";
  return `${entry.signature}@@${sessionPart}@@${scenarioPart}@@${seqPart}`;
}

/**
 * Creates a timestamped StrictViolation record.
 */
export function createStrictViolation(input: StrictViolationInput): StrictViolation {
  return {
    ...input,
    timestamp: input.timestamp ?? new Date().toISOString()
  };
}

/**
 * Classifies an HTTP replay miss in strict mode as either a sequence exhaustion,
 * a request mismatch (when similar recorded fixtures exist), or a missing recording.
 */
export function classifyMissViolationKind(
  matchResult: Pick<MatchResult, "exhausted" | "diagnostics">
): StrictViolationKind {
  if (matchResult.exhausted) {
    return "sequence-exhausted";
  }
  if (matchResult.diagnostics && matchResult.diagnostics.closestMatches.length > 0) {
    return "request-mismatch";
  }
  return "missing-fixture";
}

/**
 * Builds an actionable StrictViolation for an unmatched or exhausted HTTP request.
 */
export function buildMissStrictViolation(
  request: RequestInput,
  matchResult: MatchResult
): StrictViolation {
  const method = (request.method || "GET").toUpperCase();
  const kind = classifyMissViolationKind(matchResult);

  if (kind === "sequence-exhausted") {
    return createStrictViolation({
      kind,
      method,
      url: request.url,
      protocol: matchResult.protocol,
      signature: matchResult.signature,
      sessionId: matchResult.sessionId,
      scenario: matchResult.scenario,
      diagnostics: matchResult.diagnostics,
      expected: `At most ${matchResult.total} request(s) for ${matchResult.label}`,
      actual: `Received unexpected request #${matchResult.occurrence}`,
      message: `Unexpected request #${matchResult.occurrence} for ${matchResult.label} after all ${matchResult.total} recorded response(s) were consumed`,
      hint: `Re-record the sequence with MOCK_REPLAY_MODE=record, or configure strict: { failOnSequenceExhausted: false } if repeating responses is intended.`
    });
  }

  if (kind === "request-mismatch") {
    const closest = matchResult.diagnostics!.closestMatches[0];
    return createStrictViolation({
      kind,
      method,
      url: request.url,
      protocol: matchResult.protocol,
      signature: matchResult.signature,
      sessionId: matchResult.sessionId,
      scenario: matchResult.scenario,
      diagnostics: matchResult.diagnostics,
      expected: closest.signature,
      actual: matchResult.signature,
      message: `Request mismatch for ${matchResult.label} — closest recorded fixture did not match (${closest.reasons.join("; ") || "request payload differs"})`,
      hint: `Compare the incoming request with the closest recorded fixture, update matching options (e.g. ignoreQueryParams/ignoreBodyFields), or re-record with MOCK_REPLAY_MODE=record.`
    });
  }

  return createStrictViolation({
    kind,
    method,
    url: request.url,
    protocol: matchResult.protocol,
    signature: matchResult.signature,
    sessionId: matchResult.sessionId,
    scenario: matchResult.scenario,
    diagnostics: matchResult.diagnostics,
    message: `No recorded fixture found for ${matchResult.label}`,
    hint: `Record this interaction locally with MOCK_REPLAY_MODE=record (or seed it via "npx mock-replay-harness seed ${method} ${request.url}").`
  });
}

/**
 * Validates a matched fixture response in strict mode (structural integrity + custom validator).
 * Returns null when valid, or a StrictViolation describing the mismatch.
 */
export function validateFixtureResponse(
  request: RequestInput,
  entry: FixtureEntry,
  strictConfig: NormalizedStrictConfig,
  context: { sessionId?: string; scenario?: string } = {}
): StrictViolation | null {
  const method = (request.method || "GET").toUpperCase();
  const protocol = entry.protocol || "rest";

  if (strictConfig.validateResponses) {
    const resp = entry.response as unknown;
    if (!isPlainObject(resp)) {
      return createStrictViolation({
        kind: "response-mismatch",
        method,
        url: request.url,
        protocol,
        signature: entry.signature,
        sessionId: context.sessionId,
        scenario: context.scenario,
        expected: "Valid recorded response object",
        actual: resp,
        message: `Recorded fixture for ${method} ${request.url} has an invalid or missing response object`,
        hint: `Inspect and repair the fixture file or re-record with MOCK_REPLAY_MODE=record.`
      });
    }

    const status = resp.status;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) {
      return createStrictViolation({
        kind: "response-mismatch",
        method,
        url: request.url,
        protocol,
        signature: entry.signature,
        sessionId: context.sessionId,
        scenario: context.scenario,
        expected: "HTTP status integer between 100 and 599",
        actual: status,
        message: `Recorded fixture for ${method} ${request.url} has an invalid HTTP status (${String(status)})`,
        hint: `Fix the recorded response status code or re-record the fixture.`
      });
    }

    const headers = isPlainObject(resp.headers)
      ? (resp.headers as Record<string, string>)
      : undefined;
    const rawContentType =
      (typeof resp.contentType === "string" ? resp.contentType : "") ||
      headers?.["content-type"] ||
      "";
    const lowerCt = rawContentType.toLowerCase();
    if (
      (lowerCt.includes("application/json") || lowerCt.includes("+json")) &&
      typeof resp.body === "string" &&
      resp.body.trim() !== ""
    ) {
      try {
        JSON.parse(resp.body);
      } catch {
        return createStrictViolation({
          kind: "response-mismatch",
          method,
          url: request.url,
          protocol,
          signature: entry.signature,
          sessionId: context.sessionId,
          scenario: context.scenario,
          expected: "Valid JSON response body matching Content-Type",
          actual: resp.body,
          message: `Recorded fixture for ${method} ${request.url} declares "${rawContentType}" but contains invalid JSON`,
          hint: `Repair the fixture body or re-record the endpoint.`
        });
      }
    }
  }

  if (strictConfig.validateMatch) {
    const check = strictConfig.validateMatch(request, entry);
    if (check === false) {
      return createStrictViolation({
        kind: "response-mismatch",
        method,
        url: request.url,
        protocol,
        signature: entry.signature,
        sessionId: context.sessionId,
        scenario: context.scenario,
        message: `Custom strict validation failed for ${method} ${request.url}`,
        hint: `Inspect your strict.validateMatch predicate and the recorded fixture response.`
      });
    }
    if (typeof check === "string" && check.trim() !== "") {
      return createStrictViolation({
        kind: "response-mismatch",
        method,
        url: request.url,
        protocol,
        signature: entry.signature,
        sessionId: context.sessionId,
        scenario: context.scenario,
        message: `Strict validation mismatch for ${method} ${request.url}: ${check}`,
        hint: `Inspect the recorded fixture or update your strict.validateMatch expectation.`
      });
    }
    if (isPlainObject(check) && check.valid === false) {
      const reason =
        typeof check.reason === "string" && check.reason.trim() !== ""
          ? check.reason
          : `Strict response mismatch detected for ${method} ${request.url}`;
      return createStrictViolation({
        kind: "response-mismatch",
        method,
        url: request.url,
        protocol,
        signature: entry.signature,
        sessionId: context.sessionId,
        scenario: context.scenario,
        expected: check.expected,
        actual: check.actual,
        message: reason,
        hint: `Verify the recorded fixture matches the expected contract or re-record with MOCK_REPLAY_MODE=record.`
      });
    }
  }

  return null;
}

/**
 * Builds a StrictViolation for an unmatched WebSocket or SSE connection.
 */
export function buildRealtimeMissStrictViolation(
  kind: RealtimeKind,
  url: string,
  signature: string,
  sessionId: string,
  scenario: string
): StrictViolation {
  const kindLabel = kind === "websocket" ? "WebSocket" : "SSE";
  return createStrictViolation({
    kind: "realtime-miss",
    url,
    protocol: kind,
    signature,
    sessionId,
    scenario,
    message: `No recorded ${kindLabel} session found for ${url}`,
    hint: `Record this ${kindLabel} session locally with MOCK_REPLAY_MODE=record or load it via realtimeSessions.`
  });
}

/**
 * Builds a StrictViolation when an unexpected request attempts to bypass interception.
 */
export function buildPassthroughBlockedViolation(
  request: { method?: string; url: string; protocol?: ProtocolName | RealtimeKind },
  sessionId: string,
  scenario: string
): StrictViolation {
  const method = request.method ? request.method.toUpperCase() : undefined;
  const label = method ? `${method} ${request.url}` : request.url;
  return createStrictViolation({
    kind: "passthrough-blocked",
    method,
    url: request.url,
    protocol: request.protocol,
    sessionId,
    scenario,
    message: `Blocked unexpected network passthrough in strict mode for ${label}`,
    hint: `Add the endpoint to include/fixtures, or set strict: { blockPassthrough: false } if external passthrough is intended.`
  });
}

/**
 * Builds a StrictViolation for a recorded fixture that was never exercised during a test.
 */
export function buildUnusedFixtureViolation(entry: FixtureEntry): StrictViolation {
  const label = `${entry.request.method} ${entry.request.url}`;
  return createStrictViolation({
    kind: "unused-fixture",
    method: entry.request.method,
    url: entry.request.url,
    protocol: entry.protocol || "rest",
    signature: entry.signature,
    sessionId: entry.sessionId,
    scenario: entry.scenario,
    message: `Recorded fixture was never requested during strict test run: ${label}`,
    hint: `Remove stale fixtures or disable strict.failOnUnusedFixtures if partial fixture replay is expected.`
  });
}
