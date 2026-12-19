# Multi-Protocol & Real-Time Example

This runnable example demonstrates recording and offline replaying across:

- **REST** (`GET /api/users`)
- **JSON-RPC 2.0** (`POST /rpc` with dynamic request ID synchronization)
- **GraphQL** (`POST /graphql` ignoring query whitespace/comments)
- **Real-Time Time-Aware Replay** (`RealtimeScheduler` in `instant` mode)

## Run

```bash
node examples/multi-protocol-and-realtime/run-example.mjs
```
