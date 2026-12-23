# Security & Architecture Guide

`mock-replay-harness` v4.2.0 enforces defense-in-depth across the core engine, Standalone DevTools Studio, browser bridge, and Manifest V3 Chrome Extension.

---

## 1. Chrome Extension Least-Privilege Security

- **Minimal Permissions**: `extensions/chrome/manifest.json` requests **only** `["activeTab", "storage"]`. It requests zero `host_permissions`, zero `<all_urls>`, zero `cookies`, zero `webRequest`, and zero `debugger` permissions.
- **Scoped Content Scripts**: `content.js` injects only into local development origins (`http://localhost/*`, `http://127.0.0.1/*`, `https://localhost/*`, `https://127.0.0.1/*`).
- **Strict MV3 CSP**: `"extension_pages": "script-src 'self'; object-src 'none';"` — zero `'unsafe-inline'`, zero `'unsafe-eval'`, zero `eval()` or `new Function()`.
- **Localhost-Only Studio Launch**: The extension popup validates that any DevTools Studio URL targets `localhost`, `127.0.0.1`, or `[::1]` before opening a tab.

---

## 2. Boundary Validation & No Unrestricted Command Execution

- **Versioned Strict Protocol (`v1`)**: Every message crossing `window.postMessage`, Chrome runtime ports, or `POST /api/rpc` is validated by `validateDevToolsRequest()` against:
  - Channel identifier (`"mock-replay-harness:devtools"`)
  - Exact protocol version (`1`)
  - Non-empty correlation ID (`id`)
  - Strict allowlist of 26 safe DevTools actions (`DEVTOOLS_ACTIONS`)
- Unknown actions, shell execution attempts, or malformed envelopes are rejected immediately with structured error responses.
- **Origin Verification**:
  - `installDevToolsBridge()` verifies `event.source === window` and exact `event.origin === window.location.origin` (unless explicit `allowedOrigins` are configured).
  - `startDevToolsStudio()` binds to `127.0.0.1` by default, rejects cross-origin `Origin` headers with `403 Forbidden`, enforces timing-safe (`crypto.timingSafeEqual`) authorization token checks on `POST /api/rpc` and `GET /api/events`, and caps request bodies at 5 MB.

---

## 3. Secret Redaction & XSS Prevention

- **Automatic Redaction Everywhere**: Recordings, live response overrides, exported snapshots, and `ActivityMonitor` events pass through `engine.sanitizer` before reaching DevTools Studio or Chrome Extension — redacting `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, JWT/Bearer/Basic tokens, sensitive query parameters, and sensitive JSON fields (`[REDACTED]`).
- **Strict CSP & XSS-Safe DOM Rendering**:
  - Standalone DevTools Studio sets `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`.
  - Both Studio UI (`src/devtools/ui.ts`) and Chrome Extension UI (`popup.js`, `panel.js`) render all untrusted URLs, headers, bodies, and error strings exclusively via `document.createElement()` and `textContent` — never `innerHTML`, `outerHTML`, or `document.write()`.

---

## 4. Safe Recording Modification

- **Non-Destructive by Default**: Editing a response in the Live Response Editor stores an in-memory overlay (`LiveOverrideStore`) and never mutates the original recording on disk.
- **Explicit Opt-In & Confirmation**: Deleting recordings requires `{ confirm: true }`, and permanently saving an override back to disk requires **both** server-side opt-in (`allowPersistentSaves: true` / CLI `--allow-save`) **and** explicit `{ confirm: true }`.
- **Atomic Persistence**: Disk saves in `FixtureStore` continue to use unique temporary-file writes + atomic rename.
