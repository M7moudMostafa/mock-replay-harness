# Mock & Replay Harness v2.0.1 Release Notes

**Mock & Replay Harness v2.0.1** (`mock-replay-harness`) updates the interactive Vite + Node demo application and documentation to cover all v2.0.0 capabilities out of the box.

## What's Changed in v2.0.1

- **Expanded Interactive Demo (`demo/`)**: Added interactive UI controls, live backend endpoints, and pre-recorded sanitized fixtures to test every v1.x and v2.0.0 capability:
  - Core `fetch` & `XMLHttpRequest` recording and offline replay.
  - Smart Request Matching with dynamic UUIDs, nonces, timestamps, `X-Request-Id`, nested JSON `$.metadata.generatedAt`, and flipped JSON key ordering.
  - Request Sequencing & Polling (`GET /api/jobs/123/status`: `pending` → `processing` → `completed`) with sequence reset and isolated concurrent session comparison (`session-a` vs `session-b`).
  - Automatic Secret Sanitization side-by-side fixture inspection (`Authorization`, `X-API-Key`, `password`, `api_key`, `accessToken`, `refreshToken`, `Set-Cookie`, custom `ssn`).
  - Full Stateful Auth + CRUD lifecycle (`Login` → `Me` → `Create` → `Read` → `Update` → `Read` → `Delete` → `Read`) with runtime mode/session switching and session history inspection.
- **Updated Documentation**: Updated `README.md` and `demo/README.md` with quick-start instructions for testing all v2.0.0 features in Replay and Record modes.

## Install

```bash
npm install -D mock-replay-harness@2.0.1
```
