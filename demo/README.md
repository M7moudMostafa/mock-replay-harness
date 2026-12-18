# Mock & Replay Harness v2.0.0 — Interactive Vite Demo

This interactive demo lets you test **every v1.x and v2.0.0 capability** in a real Vite browser app — both in **Record Mode** (with the live local backend) and in **Replay Mode** (completely offline with the backend stopped).

Pre-recorded v2.0.0 fixtures are already included in `fixtures/demo-session.json`, so you can jump straight into **Replay Mode** or re-record fresh fixtures from scratch.

---

## 1. Install Dependencies

```bash
cd demo
npm install
```

## 2. Quick Test in Replay Mode (Zero Backend Needed)

Start Vite in offline `replay` mode right away:

```bash
npm run dev:replay
```

Open `http://localhost:5173` and test all five sections:

1. **Core Fetch & XHR (v1.x)** — Click `GET /api/users (Fetch)`, `GET /api/projects (XHR)`, and `POST /api/projects (Fetch)` to verify offline Fetch and XHR replay (`"replayed": true`).
2. **Smart Request Matching (v2.0.0)** — Click `POST /api/analytics/events/<UUID>` multiple times. Every click generates a brand-new UUID, nonce, timestamp, `X-Request-Id`, `metadata.generatedAt`, and flipped JSON key order, yet matches the recorded fixture deterministically.
3. **Request Sequencing & Polling (v2.0.0)** — Click `Poll GET /api/jobs/123/status` repeatedly to watch the job progress through `pending` → `processing` → `completed` → `completed` (`repeat-last`). Click `Reset Sequences` to restart from `pending`, or click `Compare Isolated Sessions (A vs B)` to see two concurrent sessions poll without state leakage.
4. **Secret Sanitization (v2.0.0)** — Click `POST /api/auth/login (Inspect Redaction)` or `Inspect Persisted Fixtures` to confirm `Authorization`, `X-API-Key`, `password`, `api_key` query param, `accessToken`, `refreshToken`, `Set-Cookie`, and custom `ssn` are all `[REDACTED]` on disk.
5. **Stateful Replay & CRUD Workflow (v2.0.0)** — Click `Run Full Auth + CRUD Workflow` to execute `Login` → `Me` → `Create` → `Read (draft)` → `Update` → `Read (published)` → `Delete (204)` → `Read (404)` deterministically offline. Click `Show Session History` or switch between `default`, `session-a`, and `session-b`.

---

## 3. Record Fresh Fixtures Against the Live Backend

1. Start the demo backend in Terminal 1:
   ```bash
   npm run backend
   ```
2. Clear existing fixtures (optional) and start Vite in `record` mode in Terminal 2:
   ```bash
   npx mock-replay-harness clear fixtures/demo-session.json
   npm run dev:record
   ```
3. Open `http://localhost:5173` and click:
   - The three **Core Fetch & XHR** buttons
   - **Smart Request Matching** button (once)
   - **Poll GET /api/jobs/123/status** (3 times to record `pending` → `processing` → `completed`)
   - **Run Full Auth + CRUD Workflow** (records the complete 8-step lifecycle + redacted login secrets)
4. Stop the backend (`Ctrl+C` in Terminal 1), switch to `npm run dev:replay`, reload `http://localhost:5173`, and replay everything offline!
