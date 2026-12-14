# Mock & Replay Harness — Vite Demo

This demo walks through recording real HTTP/REST requests (both `fetch` and `XMLHttpRequest`) and replaying them completely offline after stopping the backend.

## 1. Install Dependencies

```bash
npm install
```

## 2. Record Mode (with Live Backend)

Start the demo REST backend in Terminal 1:

```bash
npm run backend
```

Start Vite in `record` mode in Terminal 2:

```bash
npm run dev:record
```

Open `http://localhost:5173` and click the three buttons (**GET /api/users (Fetch)**, **GET /api/projects (XHR)**, **POST /api/projects (Fetch)**).

Notice:
- Terminal 1 logs each live backend request.
- Responses are automatically persisted to `fixtures/demo-session.json` with sensitive fields (`Authorization`, `token`) redacted.

## 3. Replay Mode (Backend Stopped)

Stop the backend in Terminal 1 (`Ctrl+C`).

Start Vite in `replay` mode in Terminal 2:

```bash
npm run dev:replay
```

Reload `http://localhost:5173` and click the same buttons again. Every request succeeds with `"replayed": true` and **zero** real backend requests.
