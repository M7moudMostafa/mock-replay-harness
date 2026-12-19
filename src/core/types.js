/**
 * Custom error types for Mock & Replay Harness.
 */

function formatDiagnosticsHint(diagnostics) {
  if (!diagnostics) return "";
  const lines = [];
  if (diagnostics.protocol && diagnostics.protocol !== "rest") {
    lines.push(`Protocol: ${diagnostics.protocol}`);
  }
  if (diagnostics.label) {
    lines.push(`Request: ${diagnostics.label}`);
  }
  if (Array.isArray(diagnostics.closestMatches) && diagnostics.closestMatches.length > 0) {
    lines.push("Closest recorded fixtures:");
    for (const candidate of diagnostics.closestMatches.slice(0, 3)) {
      const reasons =
        Array.isArray(candidate.reasons) && candidate.reasons.length > 0
          ? candidate.reasons.join("; ")
          : "different request payload";
      lines.push(`  - ${candidate.label || candidate.signature}: ${reasons}`);
    }
  } else if (diagnostics.hint) {
    lines.push(`Hint: ${diagnostics.hint}`);
  }
  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

export class MockReplayMissError extends Error {
  constructor(signature, method, url, details = {}) {
    const reasonSuffix = details.reason ? ` — ${details.reason}` : "";
    const diagSuffix = formatDiagnosticsHint(details.diagnostics);
    super(
      `[Mock & Replay Harness] No recorded fixture found in replay mode for ${method} ${url} (signature: ${signature})${reasonSuffix}${diagSuffix}`
    );
    this.name = "MockReplayMissError";
    this.signature = signature;
    this.method = method;
    this.url = url;
    if (details.sessionId !== undefined) {
      this.sessionId = details.sessionId;
    }
    if (details.occurrence !== undefined) {
      this.occurrence = details.occurrence;
    }
    if (details.reason !== undefined) {
      this.reason = details.reason;
    }
    if (details.protocol !== undefined) {
      this.protocol = details.protocol;
    }
    if (details.diagnostics !== undefined) {
      this.diagnostics = details.diagnostics;
    }
  }
}

export class MockReplaySequenceExhaustedError extends MockReplayMissError {
  constructor(signature, method, url, details = {}) {
    const total = details.total ?? 0;
    const occurrence = details.occurrence ?? total + 1;
    super(signature, method, url, {
      ...details,
      occurrence,
      reason:
        details.reason ||
        `recorded sequence exhausted after ${total} response(s) (request #${occurrence})`
    });
    this.name = "MockReplaySequenceExhaustedError";
    this.total = total;
  }
}

export class MockReplayConfigError extends Error {
  constructor(message, field) {
    super(`[Mock & Replay Harness] Invalid configuration: ${message}`);
    this.name = "MockReplayConfigError";
    if (field !== undefined) {
      this.field = field;
    }
  }
}

export class MockReplayFixtureError extends Error {
  constructor(message, details = {}) {
    super(`[Mock & Replay Harness] Fixture error: ${message}`);
    this.name = "MockReplayFixtureError";
    if (details.filePath !== undefined) {
      this.filePath = details.filePath;
    }
    if (details.cause !== undefined) {
      this.cause = details.cause;
    }
  }
}
