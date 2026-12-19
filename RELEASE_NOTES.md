# Mock & Replay Harness v3.0.0 & v4.0.0 Release Notes

**Mock & Replay Harness v4.0.0** (`mock-replay-harness`) evolves the library into a unified, zero-dependency, multi-protocol and real-time recording and replay engine for frontend development and deterministic testing.

## What's New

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
npm install -D mock-replay-harness@4.0.0
```
