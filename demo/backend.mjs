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

const server = http.createServer((req, res) => {
  console.log(`[Demo Backend] ${req.method} ${req.url}`);

  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Demo-Backend", "live");

  if (req.method === "GET" && req.url?.startsWith("/api/users")) {
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", users }));
    return;
  }

  if (req.method === "GET" && req.url?.startsWith("/api/projects")) {
    res.writeHead(200);
    res.end(JSON.stringify({ source: "live-backend", projects }));
    return;
  }

  if (req.method === "POST" && req.url?.startsWith("/api/projects")) {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      const payload = body ? JSON.parse(body) : {};
      const created = {
        id: projects.length + 101,
        name: payload.name || "Untitled Project",
        status: "created"
      };
      projects.push(created);
      res.writeHead(201);
      res.end(JSON.stringify({ source: "live-backend", project: created }));
    });
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Endpoint not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[Mock & Replay Harness Demo Backend] Listening on http://127.0.0.1:${PORT}`);
});
