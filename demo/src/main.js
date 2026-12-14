const modeBadge = document.getElementById("mode-badge");
const statsText = document.getElementById("stats-text");
const output = document.getElementById("output");

function refreshStatus() {
  const harness = window.__MOCK_REPLAY_HARNESS__;
  if (!harness) {
    modeBadge.textContent = "not installed";
    return;
  }
  const stats = harness.getStats();
  modeBadge.textContent = harness.getMode();
  statsText.textContent = `fixtures: ${harness.getFixtures().length} | hits: ${stats.hits} | recorded: ${stats.recorded} | misses: ${stats.misses}`;
}

function renderResult(label, status, replayHeader, data) {
  output.textContent = JSON.stringify(
    {
      request: label,
      status,
      replayed: replayHeader === "hit",
      data
    },
    null,
    2
  );
  refreshStatus();
}

document.getElementById("btn-fetch-users").addEventListener("click", async () => {
  try {
    const res = await fetch(`/api/users?role=all&_t=${Date.now()}`);
    const data = await res.json();
    renderResult("GET /api/users (fetch)", res.status, res.headers.get("x-mock-replay-harness"), data);
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
    refreshStatus();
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
    output.textContent = "XHR request failed (no recorded fixture or backend offline).";
    refreshStatus();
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
    output.textContent = `Error: ${err.message}`;
    refreshStatus();
  }
});

refreshStatus();
