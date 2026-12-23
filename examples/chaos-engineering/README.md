# Chaos Engineering Example (`mock-replay-harness` v4.2.0)

Demonstrates deterministic, seeded Chaos Engineering with zero runtime dependencies:

- Transient HTTP 503 outages with `consecutiveFailures` and `recoveryAfter`
- Malformed response simulation (`missing-fields`) without modifying original recordings
- Network failure injection (`connection-reset`) throwing typed `MockReplayChaosError`
- Custom network latency profiles

## Run

```bash
npm run build
node examples/chaos-engineering/run-example.mjs
```
