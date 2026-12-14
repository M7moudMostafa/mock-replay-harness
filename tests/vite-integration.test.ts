import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import { installFetchHarness } from "../src/browser/index.js";
import { FixtureStore } from "../src/core/store.js";
import type { FixtureFileSchema } from "../src/core/types.js";
import { mockReplayVitePlugin } from "../src/vite/index.js";

const cleanupTasks: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupTasks.length > 0) {
    const fn = cleanupTasks.pop();
    if (fn) await fn();
  }
});

function startMockBackend(): Promise<{
  url: string;
  requestCount: () => number;
  close: () => Promise<void>;
}> {
  let count = 0;
  const server = http.createServer((req, res) => {
    count += 1;
    if (req.url?.startsWith("/api/tasks") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tasks: [{ id: 1, title: "Ship v1.0.0", done: true }] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requestCount: () => count,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          })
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

    // Start live backend
    const backend = await startMockBackend();
    cleanupTasks.push(() => backend.close());

    // Start Vite dev server in record mode
    const recordServer: ViteDevServer = await createServer({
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
    cleanupTasks.push(() => recordServer.close());

    // Verify status endpoint
    const statusRes = await fetch(`${viteRecordUrl}/__mock_replay/status`);
    const statusJson = (await statusRes.json()) as { name: string; mode: string; total: number };
    expect(statusJson.name).toBe("Mock & Replay Harness");
    expect(statusJson.mode).toBe("record");
    expect(statusJson.total).toBe(0);

    // Record a real request against the live backend and persist via Vite plugin endpoint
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
        tasks: [{ id: 1, title: "Ship v1.0.0", done: true }]
      });
    } finally {
      uninstallRecord();
    }

    expect(backend.requestCount()).toBe(1);
    expect(fs.existsSync(fixtureAbsPath)).toBe(true);

    // Verify fixture file persisted on disk
    const store = new FixtureStore(fixtureAbsPath);
    expect(store.count()).toBe(1);

    // Stop the live backend completely!
    await backend.close();
    await recordServer.close();

    // Start Vite in replay mode and verify transformIndexHtml injects fixtures + client script
    const replayServer: ViteDevServer = await createServer({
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
    cleanupTasks.push(() => replayServer.close());

    const htmlRes = await fetch(`${viteReplayUrl}/`);
    const html = await htmlRes.text();
    expect(html).toContain("window.__MOCK_REPLAY_CONFIG__");
    expect(html).toContain("window.__MOCK_REPLAY_FIXTURES__");
    expect(html).toContain('src="/@id/__x00__virtual:mock-replay-harness/client"');
    expect(html).toContain("Ship v1.0.0");

    // Verify the injected client script and browser bundle are actually served with HTTP 200 by Vite
    const clientModRes = await fetch(`${viteReplayUrl}/@id/__x00__virtual:mock-replay-harness/client`);
    expect(clientModRes.status).toBe(200);
    const clientModJs = await clientModRes.text();
    expect(clientModJs).toContain("installHarness");
    const browserImportMatch = clientModJs.match(/from\s+"([^"]+)"/);
    expect(browserImportMatch).not.toBeNull();
    const browserModRes = await fetch(`${viteReplayUrl}${browserImportMatch![1]}`);
    expect(browserModRes.status).toBe(200);
    expect(await browserModRes.text()).toContain("installFetchHarness");

    // Fetch persisted fixtures from Vite replay endpoint
    const fixturesRes = await fetch(`${viteReplayUrl}/__mock_replay/fixtures`);
    const fixturesPayload = (await fixturesRes.json()) as FixtureFileSchema;
    expect(fixturesPayload.schemaVersion).toBe(1);
    expect(fixturesPayload.fixtures).toHaveLength(1);

    // Now replay against the STOPPED backend URL — succeeds with 0 backend hits!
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
        tasks: [{ id: 1, title: "Ship v1.0.0", done: true }]
      });
      // Backend was stopped and received zero additional requests
      expect(backend.requestCount()).toBe(1);
    } finally {
      uninstallReplay();
    }
  });
});
