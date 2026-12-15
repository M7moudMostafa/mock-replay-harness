# Mock & Replay Harness v1.1.1 Release Notes

**Mock & Replay Harness v1.1.1** (`mock-replay-harness`) updates all package documentation and examples to pure JavaScript (ESM).

## Highlights

Mock & Replay Harness automatically records and replays real HTTP/REST requests and responses so frontend developers can build and test offline without relying on live backends or unstable staging environments.

### What's Included

- **Pure JavaScript (ESM) & Zero Runtime Dependencies**: Native ES modules shipped directly with no compilation step and zero external runtime dependencies.
- **Core Engine & Deterministic Matching**: Normalizes HTTP methods, sorted query parameters, sorted JSON bodies, ignored dynamic fields (`timestamp`, `_t`), and optional headers into deterministic request signatures.
- **Automatic Fetch & XMLHttpRequest Interception**: Works out of the box with native `fetch` as well as XHR-based clients (such as Axios), with strict offline guarantees in `replay` mode (zero backend requests).
- **Local Filesystem Persistence**: Stores human-readable, diff-friendly JSON fixtures with automatic redaction of sensitive headers and body fields (`Authorization`, `Cookie`, `token`, `password`, `apiKey`, etc.).
- **First-Class Vite Integration**: Drop `mockReplayVitePlugin()` into `vite.config.js` to automatically record requests to disk and replay them offline when your backend is stopped.
- **CLI**: Includes the `mock-replay-harness` CLI (`inspect`, `stats`, `validate`, `clear`).

## Install

```bash
npm install -D mock-replay-harness
```
