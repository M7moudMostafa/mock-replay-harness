import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { installFetchHarness } from "../src/browser/index.js";
import { FixtureStore } from "../src/core/store.js";
import { mockReplay, mockReplayVitePlugin } from "../src/vite/index.js";

const cleanupTasks: Array<() => void | Promise<void>> = [];

async function closeViteServer(server: ViteDevServer | null): Promise<void> {
  if (!server) return;
  const closePromise = server.close();
  (server.httpServer as http.Server | null)?.closeAllConnections?.();
  await closePromise;
}

afterEach(async () => {
  while (cleanupTasks.length > 0) {
    const fn = cleanupTasks.pop();
    if (fn) await fn();
  }
});

function startMockBackend(): Promise<{
  url: string;
  requestCount(): number;
  close(): Promise<void>;
}> {
  let count = 0;
  const sockets = new Set<Socket>();
  const server = http.createServer((req, res) => {
    count += 1;
    if (req.url?.startsWith("/api/tasks") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tasks: [{ id: 1, title: "Ship v1.1.0", done: true }] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  let closed = false;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requestCount: () => count,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          return new Promise<void>((resClose) => {
            server.close(() => resClose());
            server.closeAllConnections?.();
            for (const socket of sockets) socket.destroy();
            sockets.clear();
          });
        }
      });
    });
  });
}

describe("Vite Plugin Integration (Record -> Persist -> Stop Backend -> Replay)", () => {
  it("records against a live backend, persists to disk, and replays after backend stops", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-vite-int-"));
    cleanupTasks.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    fs.writeFileSync(
      path.join(tmpRoot, "index.html"),
      `<!doctype html><html><head><title>Test</title></head><body><div id="app"></div></body></html>`,
      "utf-8"
    );

    const fixtureRelPath = "fixtures/session.json";
    const fixtureAbsPath = path.join(tmpRoot, fixtureRelPath);

    const backend = await startMockBackend();
    cleanupTasks.push(() => backend.close());

    const recordServer = await createServer({
      root: tmpRoot,
      logLevel: "silent",
      server: { port: 0, host: "127.0.0.1" },
      plugins: [
        mockReplayVitePlugin({
          mode: "record",
          fixtureFile: fixtureRelPath,
          include: ["/api"]
        })
      ]
    });
    await recordServer.listen();
    const recordAddr = recordServer.httpServer?.address();
    const recordPort = typeof recordAddr === "object" && recordAddr ? recordAddr.port : 0;
    const viteRecordUrl = `http://127.0.0.1:${recordPort}`;
    let recordClosed = false;
    const closeRecord = async () => {
      if (recordClosed) return;
      recordClosed = true;
      await closeViteServer(recordServer);
    };
    cleanupTasks.push(closeRecord);

    const statusRes = await fetch(`${viteRecordUrl}/__mock_replay/status`);
    const statusJson = await statusRes.json();
    expect(statusJson.name).toBe("Mock & Replay Harness");
    expect(statusJson.mode).toBe("record");
    expect(statusJson.total).toBe(0);

    const nativeFetch = globalThis.fetch;
    const uninstallRecord = installFetchHarness({
      mode: "record",
      include: ["/api"],
      baseUrl: backend.url,
      onRecord: async (entry) => {
        const saveRes = await nativeFetch(`${viteRecordUrl}/__mock_replay/record`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry)
        });
        expect(saveRes.status).toBe(200);
      }
    });

    try {
      const liveRes = await fetch(`${backend.url}/api/tasks`);
      expect(liveRes.status).toBe(200);
      expect(await liveRes.json()).toEqual({
        tasks: [{ id: 1, title: "Ship v1.1.0", done: true }]
      });
    } finally {
      uninstallRecord();
    }

    expect(backend.requestCount()).toBe(1);
    expect(fs.existsSync(fixtureAbsPath)).toBe(true);

    const store = new FixtureStore(fixtureAbsPath);
    expect(store.count()).toBe(1);

    await backend.close();
    await closeRecord();

    const replayServer = await createServer({
      root: tmpRoot,
      logLevel: "silent",
      server: { port: 0, host: "127.0.0.1" },
      plugins: [
        mockReplayVitePlugin({
          mode: "replay",
          fixtureFile: fixtureRelPath,
          include: ["/api"]
        })
      ]
    });
    await replayServer.listen();
    const replayAddr = replayServer.httpServer?.address();
    const replayPort = typeof replayAddr === "object" && replayAddr ? replayAddr.port : 0;
    const viteReplayUrl = `http://127.0.0.1:${replayPort}`;
    cleanupTasks.push(() => closeViteServer(replayServer));

    const htmlRes = await fetch(`${viteReplayUrl}/`);
    const html = await htmlRes.text();
    expect(html).toContain("window.__MOCK_REPLAY_CONFIG__");
    expect(html).toContain("window.__MOCK_REPLAY_FIXTURES__");
    expect(html).toContain('src="/@id/__x00__virtual:mock-replay-harness/client"');
    expect(html).toContain("Ship v1.1.0");

    const clientModRes = await fetch(
      `${viteReplayUrl}/@id/__x00__virtual:mock-replay-harness/client`
    );
    expect(clientModRes.status).toBe(200);
    const clientModJs = await clientModRes.text();
    expect(clientModJs).toContain("installHarness");
    const browserImportMatch = clientModJs.match(/from\s+"([^"]+)"/);
    expect(browserImportMatch).not.toBeNull();
    const browserModRes = await fetch(`${viteReplayUrl}${browserImportMatch![1]}`);
    expect(browserModRes.status).toBe(200);
    expect(await browserModRes.text()).toContain("installFetchHarness");

    const fixturesRes = await fetch(`${viteReplayUrl}/__mock_replay/fixtures`);
    const fixturesPayload = await fixturesRes.json();
    expect(fixturesPayload.schemaVersion).toBe(1);
    expect(fixturesPayload.fixtures).toHaveLength(1);

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      include: ["/api"],
      baseUrl: backend.url,
      fixtures: fixturesPayload
    });

    try {
      const replayedRes = await fetch(`${backend.url}/api/tasks`);
      expect(replayedRes.status).toBe(200);
      expect(replayedRes.headers.get("x-mock-replay-harness")).toBe("hit");
      expect(await replayedRes.json()).toEqual({
        tasks: [{ id: 1, title: "Ship v1.1.0", done: true }]
      });
      expect(backend.requestCount()).toBe(1);
    } finally {
      uninstallReplay();
    }
  });

  it("persists sequenced polling fixtures and enforces server-side sanitization in Vite middleware (v2.0.0)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-vite-v2-"));
    cleanupTasks.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    fs.writeFileSync(
      path.join(tmpRoot, "index.html"),
      `<!doctype html><html><head><title>v2 Test</title></head><body></body></html>`,
      "utf-8"
    );

    const fixtureRelPath = "fixtures/v2-polling.json";
    const fixtureAbsPath = path.join(tmpRoot, fixtureRelPath);

    const server = await createServer({
      root: tmpRoot,
      logLevel: "silent",
      server: { port: 0, host: "127.0.0.1" },
      plugins: [
        mockReplayVitePlugin({
          mode: "record",
          fixtureFile: fixtureRelPath,
          include: ["/api"],
          matching: {
            ignoreQueryParams: ["_t", "nonce"],
            ignoreUuids: true
          },
          sequencing: {
            enabled: true,
            onExhausted: "repeat-last"
          },
          sanitization: {
            fields: ["internalSecret"]
          }
        })
      ]
    });
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const viteUrl = `http://127.0.0.1:${port}`;
    cleanupTasks.push(() => closeViteServer(server));

    const statusRes = await fetch(`${viteUrl}/__mock_replay/status`);
    const statusJson = await statusRes.json();
    expect(statusJson.sequencing).toBe(true);
    expect(statusJson.stateful).toBe(true);
    expect(statusJson.sanitization).toBe(true);

    const statuses = ["pending", "processing", "completed"];
    for (let i = 0; i < statuses.length; i++) {
      const saveRes = await fetch(`${viteUrl}/__mock_replay/record`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signature: "GET::/api/jobs/123/status::null",
          sequenceIndex: i,
          order: i,
          recordedAt: new Date().toISOString(),
          request: {
            method: "GET",
            url: "/api/jobs/123/status?api_key=raw-disk-secret",
            headers: { Authorization: "Bearer raw-bearer-disk-secret" },
            body: null
          },
          response: {
            status: 200,
            statusText: "OK",
            headers: { "Set-Cookie": "sid=raw-cookie-disk-secret" },
            body: { status: statuses[i], internalSecret: "raw-custom-secret" }
          }
        })
      });
      expect(saveRes.status).toBe(200);
      const saveJson = await saveRes.json();
      expect(saveJson.total).toBe(i + 1);
      expect(saveJson.sequenceIndex).toBe(i);
    }

    const diskContent = fs.readFileSync(fixtureAbsPath, "utf-8");
    expect(diskContent).not.toContain("raw-disk-secret");
    expect(diskContent).not.toContain("raw-bearer-disk-secret");
    expect(diskContent).not.toContain("raw-cookie-disk-secret");
    expect(diskContent).not.toContain("raw-custom-secret");

    const fixturesRes = await fetch(`${viteUrl}/__mock_replay/fixtures`);
    const payload = await fixturesRes.json();
    expect(payload.fixtures).toHaveLength(3);
    expect(
      payload.fixtures.map(
        (f: { response: { body: { status: string } } }) => f.response.body.status
      )
    ).toEqual(["pending", "processing", "completed"]);
  });

  it("supports minimal mockReplay({ mode: 'auto', fixturesDir }) with multi-protocol & real-time endpoints (v3/v4)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-vite-v4-"));
    cleanupTasks.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    fs.writeFileSync(
      path.join(tmpRoot, "index.html"),
      `<!doctype html><html><head><title>v4 Test</title></head><body></body></html>`,
      "utf-8"
    );

    const server = await createServer({
      root: tmpRoot,
      logLevel: "silent",
      server: { port: 0, host: "127.0.0.1" },
      plugins: [
        mockReplay({
          mode: "auto",
          fixturesDir: "./fixtures"
        })
      ]
    });
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const viteUrl = `http://127.0.0.1:${port}`;
    cleanupTasks.push(() => closeViteServer(server));

    const statusRes = await fetch(`${viteUrl}/__mock_replay/status`);
    const statusJson = await statusRes.json();
    expect(statusJson.mode).toBe("auto");
    expect(statusJson.protocols).toEqual({ rest: true, jsonRpc: true, graphql: true });
    expect(statusJson.realtime.enabled).toBe(true);
    expect(statusJson.realtime.websocket).toBe(true);
    expect(statusJson.realtime.sse).toBe(true);

    const rtSaveRes = await fetch(`${viteUrl}/__mock_replay/realtime/record`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "ws-vite-1",
        kind: "websocket",
        signature: "WS::ws://localhost:8080/chat",
        url: "ws://localhost:8080/chat?token=vite-ws-secret",
        durationMs: 100,
        events: [
          { seq: 0, type: "open", offsetMs: 0 },
          {
            seq: 1,
            type: "message",
            direction: "incoming",
            offsetMs: 25,
            dataType: "text",
            data: JSON.stringify({ msg: "hi", accessToken: "vite-msg-secret" })
          }
        ]
      })
    });
    expect(rtSaveRes.status).toBe(200);
    const rtSaveJson = await rtSaveRes.json();
    expect(rtSaveJson.ok).toBe(true);
    expect(rtSaveJson.totalRealtime).toBe(1);

    const diskPath = path.join(tmpRoot, "fixtures", "mock-replay-session.json");
    expect(fs.existsSync(diskPath)).toBe(true);
    const rawDisk = fs.readFileSync(diskPath, "utf-8");
    expect(rawDisk).not.toContain("vite-ws-secret");
    expect(rawDisk).not.toContain("vite-msg-secret");

    const htmlRes = await fetch(`${viteUrl}/`);
    const html = await htmlRes.text();
    expect(html).toContain("window.__MOCK_REPLAY_REALTIME_SESSIONS__");
    expect(html).toContain("ws-vite-1");
  });
});
