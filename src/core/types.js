export class MockReplayMissError extends Error {
  constructor(signature, method, url, details = {}) {
    const reasonSuffix = details.reason ? ` — ${details.reason}` : "";
    super(
      `[Mock & Replay Harness] No recorded fixture found in replay mode for ${method} ${url} (signature: ${signature})${reasonSuffix}`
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
