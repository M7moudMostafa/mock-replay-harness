# Mock & Replay Harness v2.0.0 Release Notes

**Mock & Replay Harness v2.0.0** (`mock-replay-harness`) evolves the package from a basic HTTP record/replay utility into an intelligent, deterministic, stateful, and security-conscious API simulation engine — while preserving the zero-dependency pure JavaScript (ESM) foundation and compatibility of v1.x.

## What's New in v2.0.0

### 1. Smart Request Matching
- New modular `matching` configuration with `ignoreQueryParams`, `ignoreBodyFields`, `ignoreHeaders`, `matchHeaders` (`string[]` or `"all"`), and nested JSON `ignorePaths` (`$.metadata.generatedAt`, `$.items[*].id`, `$..field`).
- Opt-in dynamic value normalization (`ignoreUuids`, `ignoreTimestamps`, `ignoreNonces`, `ignorePatterns`, `normalizeTrailingSlash`) designed to prevent false-positive matches.
- Strict `matching: { exact: true }` mode when no normalization is desired.
- New `normalizeRequest()` and `createRequestMatcher()` helpers that never mutate original request objects.

### 2. Stateful Replay Engine
- Session-based replay manager (`createSession`, `getSession`, `setActiveSession`, `resetSession`, `resetAllSessions`, `deleteSession`, `getSessionHistory`) with zero global mutable state.
- Full support for multi-step authentication and CRUD workflows (`POST` → `GET` → `PUT`/`PATCH` → `DELETE`) across isolated concurrent sessions.
- Optional HTTP header-based session routing via `stateful.sessionHeader`.

### 3. Request Sequencing & Polling Support
- Preserves recorded response order (`sequenceIndex`, `order`) for repeated calls to the same endpoint (e.g., `GET /api/jobs/123/status` returning `pending` → `processing` → `completed`).
- Configurable sequence exhaustion policies via `sequencing.onExhausted`: `"repeat-last"` (default), `"cycle"`, `"error"` (`MockReplaySequenceExhaustedError`), and `"fallback"` (`fallbackResponse`).
- Granular sequence resets via `resetSequence(signature?, sessionId?)`.

### 4. Automatic Secret & Sensitive Data Sanitization
- Security-first `createSanitizer()` and `sanitizeValue()` redacting Authorization headers, Bearer/Basic tokens, JWTs, access/refresh tokens, API keys, passwords, cookies, session IDs, sensitive query parameters, and JSON string bodies.
- Custom `fields`, `headers`, JSON `paths`, regex `patterns`, and configurable `replacement` string.
- Request signatures and Vite middleware persistence are sanitized so raw secrets are never written to fixture files while original application requests and responses remain untouched.

### 5. Configuration Validation & Tooling
- Eager configuration validation via `normalizeConfig()` and `MockReplayConfigError`.
- Updated Vite plugin (`mockReplayVitePlugin`) supporting all v2 options with RegExp serialization/revival and server-side sanitization.
- Updated `mock-replay-harness` CLI (`inspect`, `stats`, `validate`) with sequence and session visibility.

## Backward Compatibility & Migration

Existing v1.x fixture files, browser interceptors, Vite plugin usage, and top-level options (`ignoreFields`, `ignoreQueryParams`, `matchHeaders`, `redactKeys`) remain supported. See [`MIGRATION.md`](./MIGRATION.md) for upgrade notes and recommended v2 configuration patterns.

## Install

```bash
npm install -D mock-replay-harness@2.0.0
```
