import http from "node:http";

const PORT = Number(process.env.PORT || 4100);

const users = [
  { id: 1, name: "Ada Lovelace", role: "Lead Architect", token: "live-secret-token-1" },
  { id: 2, name: "Grace Hopper", role: "Systems Engineer", token: "live-secret-token-2" }
];

const projects = [
  { id: 101, name: "Offline Checkout Flow", status: "active" },
  { id: 102, name: "REST Fixture Pipeline", status: "shipped" }
];

const items = new Map();
const jobStates = [
  { jobId: 123, status: "pending", progress: 10, message: "Queued for processing" },
  { jobId: 123, status: "processing", progress: 65, message: "Generating export report" },
  {
    jobId: 123,
    status: "completed",
    progress: 100,
    message: "Export ready",
    downloadUrl: "/downloads/report-123.csv"
  }
];
let jobPollCount = 0;

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const pathname = parsedUrl.pathname;

  console.log(`[Demo Backend] ${req.method} ${req.url}`);

  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Demo-Backend", "live");

  // --- v1 Core Fetch & XHR Endpoints ---
  if (req.method === "GET" && pathname === "/api/users") {
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", users }));
    return;
  }

  if (req.method === "GET" && pathname === "/api/projects") {
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", projects }));
    return;
  }

  if (req.method === "POST" && pathname === "/api/projects") {
    const payload = await readJsonBody(req);
    const created = {
      id: projects.length + 101,
      name: payload.name || "Untitled Project",
      status: "created"
    };
    projects.push(created);
    res.writeHead(201);
    res.end(JSON.stringify({ source: "live-backend", project: created }));
    return;
  }

  // --- v2 Smart Request Matching Endpoint ---
  if (req.method === "POST" && pathname.startsWith("/api/analytics/events/")) {
    const payload = await readJsonBody(req);
    res.writeHead(202);
    res.end(
      JSON.stringify({
        source: "live-backend",
        accepted: true,
        event: payload.event || "unknown",
        category: payload.category || "general"
      })
    );
    return;
  }

  // --- v2 Request Sequencing & Polling Endpoint ---
  if (req.method === "GET" && pathname === "/api/jobs/123/status") {
    const state = jobStates[Math.min(jobPollCount, jobStates.length - 1)];
    jobPollCount += 1;
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", ...state }));
    return;
  }

  if (req.method === "POST" && pathname === "/api/jobs/123/reset") {
    jobPollCount = 0;
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", ok: true, message: "Polling counter reset" }));
    return;
  }

  // --- v2 Stateful Auth + Secret Sanitization Endpoint ---
  if (req.method === "POST" && pathname === "/api/auth/login") {
    const payload = await readJsonBody(req);
    res.setHeader("Set-Cookie", "session_id=live-cookie-secret-999; HttpOnly; Path=/");
    res.writeHead(200);
    res.end(
      JSON.stringify({
        source: "live-backend",
        authenticated: true,
        username: payload.username || "ada",
        user: { id: 1, name: "Ada Lovelace", role: "Lead Architect" },
        accessToken: "live-access-token-abc123",
        refreshToken: "live-refresh-token-xyz789",
        ssn: "123-45-6789"
      })
    );
    return;
  }

  if (req.method === "GET" && pathname === "/api/users/me") {
    res.writeHead(200);
    res.end(
      JSON.stringify({
        source: "live-backend",
        id: 1,
        name: "Ada Lovelace",
        role: "Lead Architect"
      })
    );
    return;
  }

  // --- v2 Stateful CRUD Workflow Endpoints ---
  if (req.method === "POST" && pathname === "/api/items") {
    const payload = await readJsonBody(req);
    const item = {
      id: 123,
      title: payload.title || "Stateful Demo Item",
      status: "draft"
    };
    items.set(123, item);
    res.writeHead(201);
    res.end(JSON.stringify({ source: "live-backend", item }));
    return;
  }

  if (req.method === "GET" && pathname === "/api/items/123") {
    const item = items.get(123);
    if (!item) {
      res.writeHead(404);
      res.end(JSON.stringify({ source: "live-backend", error: "Item 123 not found" }));
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", item }));
    return;
  }

  if (req.method === "PUT" && pathname === "/api/items/123") {
    const payload = await readJsonBody(req);
    const updated = {
      id: 123,
      title: payload.title || "Stateful Demo Item (Updated)",
      status: payload.status || "published"
    };
    items.set(123, updated);
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", item: updated }));
    return;
  }

  if (req.method === "DELETE" && pathname === "/api/items/123") {
    items.delete(123);
    res.writeHead(204, "No Content");
    res.end();
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Endpoint not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[Mock & Replay Harness Demo Backend] Listening on http://127.0.0.1:${PORT}`);
});
