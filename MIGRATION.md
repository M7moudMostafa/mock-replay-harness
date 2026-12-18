# Migration Guide: v1.x → v2.0.0

Mock & Replay Harness **v2.0.0** preserves the v1.x core architecture, fixture file format (`schemaVersion: 1`), and public APIs while adding Smart Request Matching, Stateful Replay Sessions, Request Sequencing & Polling, and Automatic Secret Sanitization.

## Compatibility Summary

- **Existing v1.x fixture files**: Fully compatible with no manual conversion required.
- **Existing v1.x top-level options** (`ignoreFields`, `ignoreQueryParams`, `matchHeaders`, `redactKeys`): Still accepted and automatically mapped into the new modular v2 configuration.
- **Existing exports** (`MockReplayEngine`, `FixtureStore`, `installHarness`, `installFetchHarness`, `installXHRHarness`, `mockReplayVitePlugin`, `buildRequestSignature`, `normalizeUrl`, `scrubObject`, `MockReplayMissError`): All preserved.

---

## Notable Behavioral Improvements to Know

### 1. Multiple Recordings per Endpoint (Sequencing Enabled by Default)

- **v1.x**: Recording the same request signature twice overwrote the previous fixture.
- **v2.0.0**: `sequencing.enabled` defaults to `true`. Recording multiple calls to the same endpoint preserves all responses in sequence (`sequenceIndex: 0, 1, 2, ...`). During replay, each call consumes the next response in order, and once exhausted defaults to `onExhausted: "repeat-last"` (so single-fixture endpoints behave identically to v1.x).

To restore v1.x single-entry overwrite behavior:

```js
installHarness({
  mode: "record",
  sequencing: {
    enabled: false
  }
});
```

### 2. Stricter Secret Sanitization (Including Signatures & Query Params)

- **v1.x**: Only redacted a small list of exact header/body keys; secrets in query parameters, camelCase fields (`accessToken`, `refreshToken`, `sessionId`), embedded `Bearer` tokens, or request signatures were not fully redacted.
- **v2.0.0**: Sanitization runs automatically on headers, bodies, JSON strings, URL query parameters, embedded `Bearer`/`Basic`/JWT tokens, **and** request signatures computed by `MockReplayEngine`.
- If you have v1 fixtures whose `signature` field literally contained a sensitive body field (such as a raw `password` in `POST /api/login`), re-record those fixtures so secrets are removed from disk and signatures match the sanitized v2 format.

### 3. Eager Configuration Validation

- **v1.x**: Invalid option values (e.g., an unknown `mode` or negative `replayDelayMs`) were silently ignored or fell back later.
- **v2.0.0**: Invalid configuration values now throw `MockReplayConfigError` immediately when constructing `MockReplayEngine`, calling `installHarness`, or initializing `mockReplayVitePlugin`.

---

## Migrating Configuration to v2 Style

### Before (v1.x)

```js
mockReplayVitePlugin({
  mode: "replay",
  fixtureFile: "fixtures/session.json",
  include: ["/api"],
  ignoreFields: ["timestamp", "_t"],
  ignoreQueryParams: ["_t", "timestamp"],
  matchHeaders: ["accept-language"],
  redactKeys: ["authorization", "token", "password", "ssn"]
});
```

### After (v2.0.0 Recommended)

```js
mockReplayVitePlugin({
  mode: "replay",
  fixtureFile: "fixtures/session.json",
  include: ["/api"],
  matching: {
    ignoreQueryParams: ["_t", "timestamp", "nonce"],
    ignoreBodyFields: ["timestamp", "requestId"],
    ignoreHeaders: ["x-request-id"],
    matchHeaders: ["accept-language"],
    ignorePaths: ["$.metadata.generatedAt"]
  },
  sequencing: {
    enabled: true,
    onExhausted: "repeat-last"
  },
  stateful: {
    enabled: true,
    isolateSessions: true
  },
  sanitization: {
    enabled: true,
    fields: ["ssn"], // Automatically merged with comprehensive built-in defaults
    replacement: "[REDACTED]"
  }
});
```

---

## Adopting New v2.0.0 Capabilities

### Resetting State Between Tests

In test suites replaying stateful workflows or polling endpoints, reset session cursors between runs:

```js
afterEach(() => {
  harness.resetSession();
});
```

### Opting Into Exact-Match Mode

If you want zero query/body normalization or key sorting:

```js
installHarness({
  mode: "replay",
  fixtures,
  matching: {
    exact: true
  }
});
```
