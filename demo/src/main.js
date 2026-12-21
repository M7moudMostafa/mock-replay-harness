const modeBadge = document.getElementById("mode-badge");
const sessionBadge = document.getElementById("session-badge");
const statsText = document.getElementById("stats-text");
const output = document.getElementById("output");
const modeSelect = document.getElementById("select-mode");
const sessionSelect = document.getElementById("select-session");

function getHarness() {
  return window.__MOCK_REPLAY_HARNESS__;
}

function randomUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function refreshStatus() {
  const harness = getHarness();
  if (!harness) {
    modeBadge.textContent = "not installed";
    return;
  }
  const stats = harness.getStats();
  const mode = harness.getMode();
  const activeSession = harness.getActiveSessionId();
  const historyLen = harness.getSessionHistory().length;

  modeBadge.textContent = mode;
  sessionBadge.textContent = activeSession;
  modeSelect.value = mode;
  sessionSelect.value = activeSession;
  statsText.textContent = `fixtures: ${harness.getFixtures().length} | hits: ${stats.hits} | recorded: ${stats.recorded} | misses: ${stats.misses} | session steps: ${historyLen}`;
}

function renderOutput(payload) {
  output.textContent = JSON.stringify(payload, null, 2);
  refreshStatus();
}

function renderResult(label, status, replayHeader, data, extra = {}) {
  const harness = getHarness();
  renderOutput({
    request: label,
    sessionId: harness ? harness.getActiveSessionId() : "default",
    status,
    replayed: replayHeader === "hit",
    ...extra,
    data
  });
}

// --- Top Controls ---
modeSelect.addEventListener("change", () => {
  const harness = getHarness();
  if (harness) {
    harness.setMode(modeSelect.value);
    renderOutput({ action: "setMode", mode: harness.getMode() });
  }
});

sessionSelect.addEventListener("change", () => {
  const harness = getHarness();
  if (harness) {
    harness.setActiveSession(sessionSelect.value);
    renderOutput({
      action: "setActiveSession",
      sessionId: harness.getActiveSessionId(),
      sessions: harness.listSessions()
    });
  }
});

document.getElementById("btn-reset-session").addEventListener("click", () => {
  const harness = getHarness();
  if (harness) {
    harness.resetSession();
    renderOutput({
      action: "resetSession",
      sessionId: harness.getActiveSessionId(),
      message: "Session cursors and history reset to initial state."
    });
  }
});

document.getElementById("btn-reset-sequence").addEventListener("click", () => {
  const harness = getHarness();
  if (harness) {
    harness.resetSequence();
    renderOutput({
      action: "resetSequence",
      sessionId: harness.getActiveSessionId(),
      message: "All sequence counters reset to index 0."
    });
  }
});

document.getElementById("btn-show-history").addEventListener("click", () => {
  const harness = getHarness();
  if (harness) {
    renderOutput({
      sessionId: harness.getActiveSessionId(),
      history: harness.getSessionHistory()
    });
  }
});

document.getElementById("btn-inspect-fixtures").addEventListener("click", async () => {
  try {
    const res = await fetch("/__mock_replay/fixtures");
    const data = await res.json();
    renderOutput({
      endpoint: "GET /__mock_replay/fixtures",
      total: data.fixtures?.length ?? 0,
      fixtures: data.fixtures
    });
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

// --- 1. Core Fetch & XHR ---
document.getElementById("btn-fetch-users").addEventListener("click", async () => {
  try {
    const res = await fetch(`/api/users?role=all&_t=${Date.now()}`);
    const data = await res.json();
    renderResult(
      "GET /api/users (fetch)",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      data
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-xhr-projects").addEventListener("click", () => {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", `/api/projects?_t=${Date.now()}`);
  xhr.onload = () => {
    const data = JSON.parse(xhr.responseText);
    renderResult(
      "GET /api/projects (XHR)",
      xhr.status,
      xhr.getResponseHeader("x-mock-replay-harness"),
      data
    );
  };
  xhr.onerror = () => {
    renderOutput({ error: "XHR request failed (no recorded fixture or backend offline)." });
  };
  xhr.send();
});

document.getElementById("btn-post-project").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer demo-secret-token"
      },
      body: JSON.stringify({
        name: "Offline Analytics Dashboard",
        timestamp: Date.now()
      })
    });
    const data = await res.json();
    renderResult(
      "POST /api/projects (fetch)",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      data
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

// --- 2. Smart Request Matching ---
let flipKeys = false;
document.getElementById("btn-smart-match").addEventListener("click", async () => {
  try {
    const uuid = randomUuid();
    const nonce = Math.random().toString(36).slice(2, 10);
    const requestId = `req-${Date.now()}`;
    const generatedAt = new Date().toISOString();
    flipKeys = !flipKeys;

    const payload = flipKeys
      ? {
          event: "checkout_started",
          category: "commerce",
          requestId,
          timestamp: Date.now(),
          metadata: { source: "web", generatedAt }
        }
      : {
          metadata: { generatedAt, source: "web" },
          timestamp: Date.now(),
          requestId,
          category: "commerce",
          event: "checkout_started"
        };

    const url = `/api/analytics/events/${uuid}?nonce=${nonce}&_t=${Date.now()}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": requestId
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    renderResult(
      "POST /api/analytics/events/<UUID> (Smart Matching)",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      data,
      {
        sentDynamicValues: {
          url,
          xRequestId: requestId,
          generatedAt,
          keyOrderFlipped: flipKeys
        }
      }
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

// --- 3. Request Sequencing & Polling ---
document.getElementById("btn-poll-job").addEventListener("click", async () => {
  try {
    const res = await fetch(`/api/jobs/123/status?_t=${Date.now()}`);
    const data = await res.json();
    renderResult(
      "GET /api/jobs/123/status (Polling Sequence)",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      data
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-compare-sessions").addEventListener("click", async () => {
  const harness = getHarness();
  if (!harness) return;
  const previousSession = harness.getActiveSessionId();

  try {
    harness.createSession("session-a");
    harness.createSession("session-b");
    harness.resetSession("session-a");
    harness.resetSession("session-b");

    // Advance session-a twice
    harness.setActiveSession("session-a");
    const a1 = await (await fetch("/api/jobs/123/status")).json();
    const a2 = await (await fetch("/api/jobs/123/status")).json();

    // session-b still starts independently at step 1 ("pending")
    harness.setActiveSession("session-b");
    const b1 = await (await fetch("/api/jobs/123/status")).json();

    // session-a continues at step 3 ("completed")
    harness.setActiveSession("session-a");
    const a3 = await (await fetch("/api/jobs/123/status")).json();

    harness.setActiveSession(previousSession);

    renderOutput({
      demo: "Isolated Concurrent Sessions (Zero State Leakage)",
      sessionA: [a1.status, a2.status, a3.status],
      sessionB: [b1.status],
      note: "Session A reached 'completed' while Session B started fresh at 'pending'."
    });
  } catch (err) {
    harness.setActiveSession(previousSession);
    renderOutput({ error: err.message });
  }
});

// --- 4. Secret Sanitization ---
document.getElementById("btn-sanitization").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/auth/login?api_key=super-secret-query-key", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer super-secret-bearer-token",
        "X-API-Key": "sk-live-secret-header-key"
      },
      body: JSON.stringify({
        username: "ada",
        password: "ultra-secret-password"
      })
    });
    const data = await res.json();
    const harness = getHarness();
    const storedFixture = harness
      ?.getFixtures()
      .find((f) => f.request?.url?.includes("/api/auth/login"));

    renderResult(
      "POST /api/auth/login (Secret Sanitization)",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      data,
      {
        sanitizedFixtureOnDisk: storedFixture || null
      }
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

// --- 5. Stateful CRUD Workflow ---
document.getElementById("btn-crud-me").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/users/me");
    renderResult(
      "GET /api/users/me",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      await res.json()
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-crud-create").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Stateful Demo Item" })
    });
    renderResult(
      "POST /api/items",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      await res.json()
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-crud-read").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/items/123");
    renderResult(
      "GET /api/items/123",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      await res.json()
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-crud-update").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/items/123", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Stateful Demo Item (Updated)", status: "published" })
    });
    renderResult(
      "PUT /api/items/123",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      await res.json()
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-crud-delete").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/items/123", { method: "DELETE" });
    renderResult(
      "DELETE /api/items/123",
      res.status,
      res.headers.get("x-mock-replay-harness"),
      null
    );
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

document.getElementById("btn-crud-all").addEventListener("click", async () => {
  const harness = getHarness();
  if (harness && harness.getMode() === "replay") {
    harness.resetSession();
  }

  try {
    const steps = [];

    const loginRes = await fetch("/api/auth/login?api_key=super-secret-query-key", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer super-secret-bearer-token",
        "X-API-Key": "sk-live-secret-header-key"
      },
      body: JSON.stringify({ username: "ada", password: "ultra-secret-password" })
    });
    steps.push({
      step: "1. POST /api/auth/login",
      status: loginRes.status,
      replayed: loginRes.headers.get("x-mock-replay-harness") === "hit",
      body: await loginRes.json()
    });

    const meRes = await fetch("/api/users/me");
    steps.push({
      step: "2. GET /api/users/me",
      status: meRes.status,
      replayed: meRes.headers.get("x-mock-replay-harness") === "hit",
      body: await meRes.json()
    });

    const createRes = await fetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Stateful Demo Item" })
    });
    steps.push({
      step: "3. POST /api/items",
      status: createRes.status,
      replayed: createRes.headers.get("x-mock-replay-harness") === "hit",
      body: await createRes.json()
    });

    const read1Res = await fetch("/api/items/123");
    steps.push({
      step: "4. GET /api/items/123 (after create)",
      status: read1Res.status,
      replayed: read1Res.headers.get("x-mock-replay-harness") === "hit",
      body: await read1Res.json()
    });

    const updateRes = await fetch("/api/items/123", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Stateful Demo Item (Updated)", status: "published" })
    });
    steps.push({
      step: "5. PUT /api/items/123",
      status: updateRes.status,
      replayed: updateRes.headers.get("x-mock-replay-harness") === "hit",
      body: await updateRes.json()
    });

    const read2Res = await fetch("/api/items/123");
    steps.push({
      step: "6. GET /api/items/123 (after update)",
      status: read2Res.status,
      replayed: read2Res.headers.get("x-mock-replay-harness") === "hit",
      body: await read2Res.json()
    });

    const delRes = await fetch("/api/items/123", { method: "DELETE" });
    steps.push({
      step: "7. DELETE /api/items/123",
      status: delRes.status,
      replayed: delRes.headers.get("x-mock-replay-harness") === "hit",
      body: null
    });

    const read3Res = await fetch("/api/items/123");
    steps.push({
      step: "8. GET /api/items/123 (after delete)",
      status: read3Res.status,
      replayed: read3Res.headers.get("x-mock-replay-harness") === "hit",
      body: await read3Res.json()
    });

    renderOutput({
      workflow: "Full Stateful Auth + CRUD Lifecycle",
      sessionId: harness ? harness.getActiveSessionId() : "default",
      steps
    });
  } catch (err) {
    renderOutput({ error: err.message });
  }
});

refreshStatus();
