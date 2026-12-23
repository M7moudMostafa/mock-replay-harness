# Standalone DevTools Studio Example (`mock-replay-harness` v4.2.0)

Demonstrates launching `startDevToolsStudio()` programmatically and driving the DevTools v1 RPC protocol:

- Token-authenticated `POST /api/rpc` and live `GET /api/events` SSE stream
- Browsing recordings, applying a non-destructive live response override, and comparing diffs
- Switching network profiles (`slow-3g`) and inspecting live Activity Monitor events

## Run

```bash
npm run build
node examples/devtools-studio/run-example.mjs
```

Or launch the interactive visual Studio UI directly from the CLI against any fixture file:

```bash
npx mock-replay-harness studio --file fixtures/mock-replay-session.json --port 4310
```
