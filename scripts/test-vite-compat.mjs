#!/usr/bin/env node
/**
 * Standalone Vite 4 / 5 / 6 compatibility smoke test (zero Vitest dependency).
 * Verifies mockReplay() plugin lifecycle, middleware endpoints, HTML injection,
 * and virtual client loading against whichever Vite major is installed.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, version as viteVersion } from "vite";
import { mockReplay } from "../src/index.js";

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-vite-compat-"));
  let server;

  try {
    fs.writeFileSync(
      path.join(tmpRoot, "index.html"),
      "<!doctype html><html><head><title>Vite Compat</title></head><body></body></html>",
      "utf-8"
    );

    server = await createServer({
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
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Status endpoint
    const statusRes = await fetch(`${baseUrl}/__mock_replay/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.mode, "auto");
    assert.equal(status.protocols.jsonRpc, true);
    assert.equal(status.protocols.graphql, true);
    assert.equal(status.realtime.websocket, true);
    assert.equal(status.realtime.sse, true);

    // 2. HTTP record endpoint
    const recRes = await fetch(`${baseUrl}/__mock_replay/record`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        signature: "GET::/api/ping::null",
        recordedAt: new Date().toISOString(),
        request: { method: "GET", url: "/api/ping", headers: {}, body: null },
        response: { status: 200, statusText: "OK", headers: {}, body: { ok: true } }
      })
    });
    assert.equal(recRes.status, 200);
    assert.equal((await recRes.json()).total, 1);

    // 3. Real-time record endpoint
    const rtRes = await fetch(`${baseUrl}/__mock_replay/realtime/record`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "ws-compat-1",
        kind: "websocket",
        signature: "WS::ws://localhost:8080/live",
        url: "ws://localhost:8080/live",
        events: [{ seq: 0, type: "open", offsetMs: 0 }]
      })
    });
    assert.equal(rtRes.status, 200);
    assert.equal((await rtRes.json()).totalRealtime, 1);

    // 4. HTML injection & virtual client module
    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.ok(html.includes("window.__MOCK_REPLAY_CONFIG__"));
    assert.ok(html.includes("window.__MOCK_REPLAY_FIXTURES__"));
    assert.ok(html.includes("window.__MOCK_REPLAY_REALTIME_SESSIONS__"));

    const clientModRes = await fetch(`${baseUrl}/@id/__x00__virtual:mock-replay-harness/client`);
    assert.equal(clientModRes.status, 200);
    const clientModJs = await clientModRes.text();
    assert.ok(clientModJs.includes("installHarness"));

    console.log(`[Mock & Replay Harness] Vite v${viteVersion} compatibility test passed.`);
  } finally {
    if (server) {
      const closePromise = server.close();
      server.httpServer?.closeAllConnections?.();
      await closePromise;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    // Vite caches its esbuild child-process service across server instances; exit explicitly after cleanup
    process.exit(0);
  })
  .catch((err) => {
    console.error("[Mock & Replay Harness] Vite compatibility test failed:", err);
    process.exit(1);
  });
