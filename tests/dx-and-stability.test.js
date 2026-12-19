import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FixtureStore,
  MockReplayConfigError,
  MockReplayEngine,
  MockReplayFixtureError,
  createLogger,
  formatStartupBanner,
  installFetchHarness,
  installServerHarness,
  mockReplay,
  resolveMode
} from "../src/index.js";

const cliPath = path.resolve(process.cwd(), "src/cli.js");
const originalGlobalFetch = globalThis.fetch;
const tempDirs = [];

function makeTempDir(prefix = "mrh-dx-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  globalThis.fetch = originalGlobalFetch;
  delete process.env.MOCK_REPLAY_MODE;
  delete process.env.VITE_MOCK_REPLAY_MODE;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Developer Experience, CLI Init & Stability (v3/v4)", () => {
  it("supports minimal mockReplay() configuration and environment-variable mode switching with strict validation", () => {
    // Explicit mode wins over env
    process.env.MOCK_REPLAY_MODE = "record";
    expect(resolveMode("replay", "auto")).toBe("replay");
    expect(resolveMode(undefined, "auto")).toBe("record");

    // VITE_MOCK_REPLAY_MODE fallback
    delete process.env.MOCK_REPLAY_MODE;
    process.env.VITE_MOCK_REPLAY_MODE = "passthrough";
    expect(resolveMode(undefined, "auto")).toBe("passthrough");

    // Invalid env or explicit mode throws MockReplayConfigError clearly
    process.env.MOCK_REPLAY_MODE = "not-a-mode";
    expect(() => resolveMode(undefined, "auto")).toThrow(MockReplayConfigError);
    delete process.env.MOCK_REPLAY_MODE;
    delete process.env.VITE_MOCK_REPLAY_MODE;

    expect(() => mockReplay({ mode: "bogus" })).toThrow(MockReplayConfigError);

    // Minimal valid call works out of the box
    const plugin = mockReplay({ mode: "auto", fixturesDir: "./fixtures" });
    expect(plugin.name).toBe("vite-plugin-mock-replay-harness");
  });

  it("produces crisp, structured developer terminal logs and startup banner", async () => {
    const logs = [];
    const engine = new MockReplayEngine({
      mode: "record",
      logging: {
        enabled: true,
        level: "info",
        writer: (_lvl, msg) => logs.push(msg)
      }
    });

    const banner = formatStartupBanner({
      mode: "auto",
      fixturesLocation: "./fixtures",
      fixtureCount: 4,
      protocols: ["REST", "JSON-RPC 2.0", "GraphQL", "WebSocket", "SSE"]
    });
    expect(banner).toContain("Mock & Replay Harness");
    expect(banner).toContain("Mode: AUTO");
    expect(banner).toContain("Fixtures: ./fixtures");
    expect(banner).toContain("All systems ready.");

    await engine.record(
      { method: "POST", url: "/api/users", body: { name: "Ada" } },
      { status: 201, headers: {}, body: { id: 1 } }
    );
    await engine.record(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 1 } },
      { status: 200, headers: {}, body: { jsonrpc: "2.0", result: { ok: true }, id: 1 } }
    );
    await engine.record(
      { method: "POST", url: "/graphql", body: { query: "query GetMovies { movies { id } }" } },
      { status: 200, headers: {}, body: { data: { movies: [] } } }
    );

    engine.setMode("replay");
    const mRpc = engine.findMatch({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 9 }
    });
    engine.notifyHit(mRpc.entry, { protocol: mRpc.protocol, label: mRpc.label });

    const mGql = engine.findMatch({
      method: "POST",
      url: "/graphql",
      body: { query: "query GetMovies { movies { id } }" }
    });
    engine.notifyHit(mGql.entry, { protocol: mGql.protocol, label: mGql.label });

    expect(logs).toContain("[RECORD] POST /api/users");
    expect(logs).toContain("[RECORD] JSON-RPC: getDeviceInfo");
    expect(logs).toContain("[RECORD] GraphQL: GetMovies");
    expect(logs).toContain("[REPLAY] JSON-RPC: getDeviceInfo");
    expect(logs).toContain("[REPLAY] GraphQL: GetMovies");

    const silentLogs = [];
    const silentLogger = createLogger({ enabled: false, writer: (_l, m) => silentLogs.push(m) });
    silentLogger.replay("GET /api/users");
    expect(silentLogs).toHaveLength(0);
  });

  it("writes fixtures atomically with zero leftover temp files, persists realtime sessions, and handles corrupted files cleanly", () => {
    const dir = makeTempDir("mrh-store-");
    const filePath = path.join(dir, "mock-replay-session.json");
    const store = new FixtureStore(filePath, { fixturesDir: dir });

    // Rapid repeated atomic saves
    for (let i = 0; i < 40; i++) {
      store.save({
        signature: `GET::/api/item/${i}::null`,
        recordedAt: new Date().toISOString(),
        request: { method: "GET", url: `/api/item/${i}`, headers: {}, body: null },
        response: { status: 200, statusText: "OK", headers: {}, body: { id: i } }
      });
    }

    store.saveRealtimeSession({
      id: "ws-1",
      kind: "websocket",
      signature: "WS::ws://localhost:8080/chat",
      url: "ws://localhost:8080/chat",
      durationMs: 120,
      events: [{ seq: 0, type: "open", offsetMs: 0 }]
    });

    // No `.tmp` files left behind
    const filesInDir = fs.readdirSync(dir);
    expect(filesInDir.filter((f) => f.endsWith(".tmp"))).toHaveLength(0);

    // Reload verifies all 40 HTTP fixtures + 1 real-time session survived intact
    const reloaded = new FixtureStore(filePath);
    expect(reloaded.count()).toBe(40);
    expect(reloaded.countRealtime()).toBe(1);
    expect(reloaded.realtimeSessions[0].id).toBe("ws-1");

    // Corrupted sidecar file in fixturesDir warns without crashing primary fixtures
    const corruptedSidecar = path.join(dir, "broken.json");
    fs.writeFileSync(corruptedSidecar, "{ broken json", "utf-8");
    const warnings = [];
    const dirStore = new FixtureStore(filePath, {
      fixturesDir: dir,
      onWarning: (msg) => warnings.push(msg)
    });
    expect(dirStore.count()).toBe(40);
    expect(warnings.some((w) => w.includes("broken.json"))).toBe(true);

    // Corrupted primary file throws descriptive MockReplayFixtureError
    expect(() => new FixtureStore(corruptedSidecar)).toThrow(MockReplayFixtureError);
  });

  it("handles CLI `init` safely without overwriting existing files and validates multi-protocol + realtime fixtures", () => {
    // Case 1: Project WITH existing vite.config.js
    const projWithVite = makeTempDir("mrh-init-existing-");
    const existingViteContent = `export default { plugins: [] }; // user custom\n`;
    fs.writeFileSync(path.join(projWithVite, "vite.config.js"), existingViteContent, "utf-8");

    const initOut1 = execFileSync(
      process.execPath,
      [cliPath, "init", "--yes", "--dir", projWithVite, "--mode", "auto", "--fixtures-dir", "./fixtures"],
      { encoding: "utf-8" }
    );

    expect(initOut1).toContain("Detected Vite project (found vite.config.js)");
    expect(initOut1).toContain("mockReplay({");
    // MUST NOT overwrite existing vite.config.js!
    expect(fs.readFileSync(path.join(projWithVite, "vite.config.js"), "utf-8")).toBe(
      existingViteContent
    );
    expect(fs.existsSync(path.join(projWithVite, "fixtures", "mock-replay-session.json"))).toBe(true);
    expect(fs.existsSync(path.join(projWithVite, "mock-replay.config.js"))).toBe(true);

    // Re-running init without --force skips existing files
    const initOutAgain = execFileSync(
      process.execPath,
      [cliPath, "init", "--yes", "--dir", projWithVite],
      { encoding: "utf-8" }
    );
    expect(initOutAgain).toContain("Skipped existing");

    // Case 2: Vite project (package.json has vite) WITHOUT vite.config.js -> generates vite.config.js
    const projNoViteCfg = makeTempDir("mrh-init-fresh-");
    fs.writeFileSync(
      path.join(projNoViteCfg, "package.json"),
      JSON.stringify({ name: "my-app", devDependencies: { vite: "^6.0.0" } }),
      "utf-8"
    );

    const initOut2 = execFileSync(
      process.execPath,
      [cliPath, "init", "--yes", "--dir", projNoViteCfg],
      { encoding: "utf-8" }
    );
    expect(initOut2).toContain("Created Vite config: vite.config.js");
    const generatedVite = fs.readFileSync(path.join(projNoViteCfg, "vite.config.js"), "utf-8");
    expect(generatedVite).toContain('import { mockReplay } from "mock-replay-harness"');

    // Inspect, stats, and validate a fixture file containing JSON-RPC + GraphQL + WebSocket
    const multiFile = path.join(projWithVite, "fixtures", "multi.json");
    const store = new FixtureStore(multiFile);
    store.save({
      signature: 'JSONRPC::POST::/rpc::getDeviceInfo::null',
      protocol: "json-rpc",
      recordedAt: new Date().toISOString(),
      request: { method: "POST", url: "/rpc", headers: {}, body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 1 } },
      response: { status: 200, statusText: "OK", headers: {}, body: { jsonrpc: "2.0", result: { ok: true }, id: 1 } }
    });
    store.saveRealtimeSession({
      id: "ws-cli-1",
      kind: "websocket",
      signature: "WS::ws://localhost:8080/live",
      url: "ws://localhost:8080/live",
      durationMs: 250,
      events: [{ seq: 0, type: "open", offsetMs: 0 }]
    });

    const inspectOut = execFileSync(process.execPath, [cliPath, "inspect", multiFile], {
      encoding: "utf-8"
    });
    expect(inspectOut).toContain("[JSON-RPC]");
    expect(inspectOut).toContain("Real-Time Sessions:");
    expect(inspectOut).toContain("[WEBSOCKET]");

    const statsOut = execFileSync(process.execPath, [cliPath, "stats", multiFile], {
      encoding: "utf-8"
    });
    expect(statsOut).toContain("Protocols:");
    expect(statsOut).toContain("Real-Time: 1 session(s)");

    const validateOut = execFileSync(process.execPath, [cliPath, "validate", multiFile], {
      encoding: "utf-8"
    });
    expect(validateOut).toContain("Valid fixture file (1 entries, 1 real-time session(s))");
  });

  it("handles high concurrency across REST, JSON-RPC, and GraphQL deterministically with zero interference in passthrough", async () => {
    const dir = makeTempDir("mrh-concurrent-");

    // Live mock server handling REST + JSON-RPC + GraphQL
    globalThis.fetch = vi.fn(async (input, init = {}) => {
      const url = String(input);
      const body = init.body ? JSON.parse(init.body) : null;
      if (url.endsWith("/rpc")) {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", result: { echo: body.method, n: body.params.n }, id: body.id }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/graphql")) {
        return new Response(
          JSON.stringify({ data: { item: { id: body.variables.id } } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ url }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const serverHarness = installServerHarness({
      mode: "auto",
      fixturesDir: dir
    });

    try {
      // Fire 30 concurrent mixed-protocol requests in auto mode (records all 30)
      const tasks = [];
      for (let i = 0; i < 10; i++) {
        tasks.push(fetch(`http://localhost:3000/api/r/${i}`).then((r) => r.json()));
        tasks.push(
          fetch("http://localhost:3000/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", method: "compute", params: { n: i }, id: i })
          }).then((r) => r.json())
        );
        tasks.push(
          fetch("http://localhost:3000/graphql", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              query: "query GetItem($id: Int!) { item(id: $id) { id } }",
              variables: { id: i }
            })
          }).then((r) => r.json())
        );
      }

      const firstResults = await Promise.all(tasks);
      expect(firstResults).toHaveLength(30);
      expect(serverHarness.getFixtures()).toHaveLength(30);

      // Switch to replay and block live fetch — re-run all 30 concurrently with new JSON-RPC IDs
      serverHarness.setMode("replay");
      const offlineSpy = vi.fn(() => {
        throw new Error("Offline!");
      });
      serverHarness.uninstall();

      globalThis.fetch = offlineSpy;
      const replayHarness = installServerHarness({
        mode: "replay",
        fixturesDir: dir
      });

      try {
        const replayTasks = [];
        for (let i = 0; i < 10; i++) {
          replayTasks.push(fetch(`http://localhost:3000/api/r/${i}`).then((r) => r.json()));
          replayTasks.push(
            fetch("http://localhost:3000/rpc", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", method: "compute", params: { n: i }, id: 1000 + i })
            }).then((r) => r.json())
          );
          replayTasks.push(
            fetch("http://localhost:3000/graphql", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                query: "query GetItem($id: Int!) {\n  item(id: $id) { id }\n}",
                variables: { id: i }
              })
            }).then((r) => r.json())
          );
        }

        const replayResults = await Promise.all(replayTasks);
        expect(offlineSpy).toHaveBeenCalledTimes(0);
        for (let i = 0; i < 10; i++) {
          expect(replayResults[i * 3]).toEqual({ url: `http://localhost:3000/api/r/${i}` });
          expect(replayResults[i * 3 + 1]).toEqual({
            jsonrpc: "2.0",
            result: { echo: "compute", n: i },
            id: 1000 + i
          });
          expect(replayResults[i * 3 + 2]).toEqual({ data: { item: { id: i } } });
        }
      } finally {
        replayHarness.uninstall();
      }
    } finally {
      serverHarness.uninstall();
    }

    // Passthrough mode leaves fetch completely untouched
    const rawFetch = vi.fn(async () => new Response("live-passthrough", { status: 200 }));
    globalThis.fetch = rawFetch;
    const uninstallPass = installFetchHarness({ mode: "passthrough" });
    try {
      const res = await fetch("http://localhost:3000/anything");
      expect(await res.text()).toBe("live-passthrough");
      expect(res.headers.get("x-mock-replay-harness")).toBeNull();
      expect(rawFetch).toHaveBeenCalledTimes(1);
    } finally {
      uninstallPass();
    }
  });
});
