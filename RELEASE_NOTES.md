# Mock & Replay Harness v1.0.0 Release Notes

We are excited to announce the initial public release of **Mock & Replay Harness v1.0.0** (`mock-replay-harness`)!

## Highlights

Mock & Replay Harness automatically records and replays real HTTP/REST requests and responses so frontend developers can build and test offline without relying on live backends or unstable staging environments.

### What's Included in v1.0.0

- **Core Engine & Deterministic Matching**: Normalizes HTTP methods, sorted query parameters, sorted JSON bodies, ignored dynamic fields (`timestamp`, `_t`), and optional headers into deterministic request signatures.
- **Automatic Fetch & XMLHttpRequest Interception**: Works out of the box with native `fetch` as well as XHR-based clients (such as Axios), with strict offline guarantees in `replay` mode (zero backend requests).
- **Local Filesystem Persistence**: Stores human-readable, diff-friendly JSON fixtures with automatic redaction of sensitive headers and body fields (`Authorization`, `Cookie`, `token`, `password`, `apiKey`, etc.).
- **First-Class Vite Integration**: Drop `mockReplayVitePlugin()` into `vite.config.ts` to automatically record requests to disk and replay them offline when your backend is stopped.
- **CLI & Full TypeScript Declarations**: Includes the `mock-replay-harness` CLI (`inspect`, `stats`, `validate`, `clear`) and complete TypeScript types with zero runtime dependencies.

## Install

```bash
npm install -D mock-replay-harness
```
