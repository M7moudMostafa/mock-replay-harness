export class MockReplayMissError extends Error {
  constructor(signature, method, url) {
    super(
      `[Mock & Replay Harness] No recorded fixture found in replay mode for ${method} ${url} (signature: ${signature})`
    );
    this.name = "MockReplayMissError";
    this.signature = signature;
    this.method = method;
    this.url = url;
  }
}
