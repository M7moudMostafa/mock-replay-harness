# Mock & Replay Harness v4.0.2 Release Notes

**Mock & Replay Harness v4.0.2** (`mock-replay-harness`) is a patch release on top of v4.0.1 adding automated GitHub Packages publishing and CI workflow refinements.

## What's New in v4.0.2

- **Automated GitHub Packages Publishing**: Added `.github/workflows/publish-github-package.yml` to run `npm run verify` and publish `@m7moudmostafa/mock-replay-harness` to GitHub Packages on release publication or manual dispatch.
- **CI & Package Metadata Refinements**: Added least-privilege `contents: read` permissions to `.github/workflows/ci.yml`, streamlined the Vite compatibility job, and normalized `repository.url` in `package.json`.

## What's Fixed in v4.0.1

- **Node.js 18 & 20 WebSocket Integration Coverage**: Added a real RFC 6455 TCP WebSocket test client fallback when `globalThis.WebSocket` is absent (Node 18/20), while continuing to verify native `globalThis.WebSocket` on Node 22+.
- **Node.js 18 HTTP Keep-Alive Teardown**: Ensured test HTTP/Vite/WS/SSE servers call `closeAllConnections()` and clean up tracked sockets during shutdown so idle undici keep-alive sockets never delay `server.close()`.
- **Vite 4/5/6 Compatibility Matrix**: Added standalone `scripts/test-vite-compat.mjs` to validate `mockReplay()` across Vite 4, 5, and 6 cleanly in CI.

## Highlights Included from v3.0.0 & v4.0.0

### v3.0.0 — Multi-Protocol Support (RPC & GraphQL Integration)

1. **JSON-RPC 2.0 Support**:
   - Automatic detection and matching by `method` + normalized `params` on shared endpoints.
   - Dynamic request `id`s are ignored for matching and automatically synced onto replayed responses (including out-of-order batch replies, errors, and falsy `id: 0`).
   - Full support for notifications, error responses, and batch requests (including fallback composition from individual fixtures).
2. **GraphQL Support**:
   - Built-in zero-dependency GraphQL lexer/parser recognizing queries, mutations, anonymous operations, batches, GET requests, `application/graphql`, and persisted queries.
   - Ignores formatting differences (whitespace, comments, commas) and matches by operation type, operation name, and normalized variables while preserving `data`, `errors`, and `extensions`.
3. **Modular Smart Matching & Miss Diagnostics**:
   - Pluggable protocol matcher registry (`protocols.custom`, `registerProtocol()`), custom matching rules (`matching.rules`), and closest-fixture diff explanations on replay misses (`explainMiss()`, `MockReplayMissError.diagnostics`).

### v4.0.0 — Real-Time Communication & Effortless Developer Experience

1. **WebSocket Recording & Replay (`installWebSocketHarness`)**:
   - Captures full WebSocket lifecycles (`open`, outgoing `send`, incoming `message`, `error`, `close`) with both text and binary (`ArrayBuffer` / `Blob`) payloads and replays completely offline.
2. **Server-Sent Events Recording & Replay (`installSSEHarness`)**:
   - Captures unnamed and custom named `EventSource` events, preserves `lastEventId`, data, ordering, errors, and reconnection lifecycles, and cleanly cancels long-running streams.
3. **Time-Aware Replay Engine (`RealtimeScheduler`)**:
   - Supports `realtime` (1×), `accelerated` (custom `speed`), and `instant` (0ms deterministic) playback, plus `maxDelayMs`, `syncOutgoing`, `pause()`, `resume()`, `step()`, and virtual-clock `advanceBy(ms)`.
4. **Effortless Setup & Developer Feedback**:
   - Minimal configuration via `mockReplay({ mode: 'auto', fixturesDir: './fixtures' })` exported directly from `mock-replay-harness`.
   - Interactive setup via `npx mock-replay-harness init` (auto-detects Vite projects without overwriting existing files).
   - Structured terminal feedback (`[REPLAY]`, `[RECORD]`, `[MISS]`, `[WARN]`) and environment-variable mode switching (`MOCK_REPLAY_MODE`).

## Install

```bash
npm install -D mock-replay-harness@4.0.2
```
