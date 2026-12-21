import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectViteProject,
  isCliEntryPoint,
  parseFlags,
  parseJsonOrFile,
  readPackageVersion,
  runCli
} from "../src/cli.js";
import { FixtureStore } from "../src/core/store.js";
import { installServerHarness } from "../src/server/index.js";
import { mockReplay, mockReplayVitePlugin } from "../src/vite/index.js";

const origFetch = globalThis.fetch;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;
const tempDirs: string[] = [];

function makeTempDir(prefix = "mrh-svc-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  globalThis.fetch = origFetch;
  globalThis.WebSocket = origWS;
  globalThis.EventSource = origES;
  delete process.env.MOCK_REPLAY_SCENARIO;
  delete process.env.VITE_MOCK_REPLAY_SCENARIO;
  delete process.env.MOCK_REPLAY_FIXTURES_DIR;
  delete process.env.MOCK_REPLAY_SPEED;
  delete process.env.VITE_MOCK_REPLAY_SPEED;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Server Harness Complete Coverage (server/index.ts)", () => {
  it("exercises in-memory mode, disk reload, env scenario, realtime hooks, WS/SSE interception, and every controller method", async () => {
    const dir = makeTempDir();
    const fixtureFile = path.join(dir, "srv.json");
    process.env.MOCK_REPLAY_SCENARIO = "env-scen";

    const userOnRecord = vi.fn();
    const userRtOnRecord = vi.fn();

    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    );
    globalThis.WebSocket = class FakeWS {} as unknown as typeof WebSocket;
    globalThis.EventSource = class FakeES {} as unknown as typeof EventSource;

    const h = installServerHarness({
      mode: "record",
      fixtureFile,
      interceptWebSocket: true,
      interceptSSE: true,
      onRecord: userOnRecord,
      realtime: {
        onRecord: userRtOnRecord
      }
    });

    try {
      expect(h.getMode()).toBe("record");
      expect(h.getScenario()).toBe("env-scen");
      await fetch("http://localhost/api/srv");
      expect(userOnRecord).toHaveBeenCalledTimes(1);

      await h.engine.realtime.recordSession({
        id: "rt-s1",
        kind: "websocket",
        url: "ws://localhost/live",
        events: []
      });
      expect(userRtOnRecord).toHaveBeenCalledTimes(1);

      expect(h.reloadFixtures()).toHaveLength(1);
      expect(h.getFixtures()).toHaveLength(1);
      expect(h.hasFixture({ method: "GET", url: "http://localhost/api/srv" })).toBe(true);
      expect(h.exportFixtures().fixtures).toHaveLength(1);
      expect(h.listScenarios()).toContain("env-scen");
      expect(h.getStats().recorded).toBe(1);
      h.resetStats();

      const sess = h.createSession("s1");
      expect(h.getSession("s1")).toBe(sess);
      expect(h.getActiveSession().id).toBe("default");
      expect(h.getActiveSessionId()).toBe("default");
      h.setActiveSession("s1");
      expect(h.resetSession("s1")).toBe(true);
      expect(h.resetSequence()).toBe(true);
      expect(h.getSessionHistory("s1")).toEqual([]);

      h.registerProtocol({ name: "srv-proto", detect: () => false, buildSignature: () => "X" });
      expect(h.listProtocols()).toContain("srv-proto");
      expect(h.detectProtocol({ method: "GET", url: "/x" }).protocol).toBe("rest");
      expect(h.explainMiss({ method: "GET", url: "/x" }).protocol).toBe("rest");

      h.loadRealtimeSessions([
        { id: "rt-2", kind: "sse", signature: "SSE::/e", url: "/e", events: [] }
      ]);
      expect(h.getRealtimeSessions().length).toBeGreaterThanOrEqual(1);
      expect(h.getActiveConnections()).toEqual([]);
      h.setReplaySpeed(2);
      expect(h.getRealtimeStats().activeConnections).toBe(0);
      h.resetRealtime();
      h.stopAllRealtime();
      h.clearRealtimeSessions();
    } finally {
      h.uninstall();
      h.uninstall(); // idempotent
    }

    // In-memory harness (no fixtureFile/fixturesDir, realtime: false, explicit fixtures & realtimeSessions)
    const mem = installServerHarness({
      fixtures: [],
      realtimeSessions: [],
      realtime: false
    });
    expect(mem.store).toBeNull();
    expect(mem.reloadFixtures()).toEqual([]);
    mem.setMode("record");
    await fetch("http://localhost/api/mem");
    mem.uninstall();

    // Default empty call & MOCK_REPLAY_SCENARIO env var precedence
    const bare = installServerHarness();
    bare.uninstall();

    process.env.MOCK_REPLAY_SCENARIO = "env-server-scen";
    const envScen = installServerHarness();
    expect(envScen.getScenario()).toBe("env-server-scen");
    envScen.uninstall();
    const explicitScen = installServerHarness({ scenario: "explicit-scen" });
    expect(explicitScen.getScenario()).toBe("explicit-scen");
    explicitScen.uninstall();
    const statefulScen = installServerHarness({ stateful: { scenario: "stateful-scen" } });
    expect(statefulScen.getScenario()).toBe("stateful-scen");
    statefulScen.uninstall();
    delete process.env.MOCK_REPLAY_SCENARIO;
  });
});

describe("Vite Plugin Complete Coverage (vite/index.ts)", () => {
  function createMockServer() {
    const middlewares = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse, next: () => void) => void
    >();
    const httpServer = new EventEmitter();
    return {
      httpServer,
      middlewares: {
        use(
          route: string,
          fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void
        ) {
          middlewares.set(route, fn);
        }
      },
      async invoke(route: string, method: string, body?: string) {
        const handler = middlewares.get(route)!;
        const req = new EventEmitter() as IncomingMessage;
        req.method = method;
        let statusCode = 200;
        let ended = "";
        let nextCalled = false;
        const res = {
          set statusCode(v: number) {
            statusCode = v;
          },
          get statusCode() {
            return statusCode;
          },
          setHeader() {},
          end(chunk?: string) {
            ended = chunk || "";
          }
        } as unknown as ServerResponse;

        const done = new Promise<void>((resolve) => {
          const origEnd = res.end.bind(res);
          res.end = ((chunk?: string) => {
            origEnd(chunk);
            resolve();
            return res;
          }) as ServerResponse["end"];
          handler(req, res, () => {
            nextCalled = true;
            resolve();
          });
        });

        if (body !== undefined) {
          req.emit("data", Buffer.from(body));
        }
        req.emit("end");
        await done;
        return { statusCode, body: ended, nextCalled };
      }
    };
  }

  it("covers disabled plugin, env vars (SPEED/SCENARIO/FIXTURES_DIR), RegExp serialization, all middleware endpoints & errors", async () => {
    // 1. Disabled plugin returns null/empty cleanly
    const disabled = mockReplay({ enabled: false });
    disabled.configResolved({ root: process.cwd(), server: { fs: { allow: [] } } });
    expect(disabled.resolveId("virtual:mock-replay-harness/client")).toBeNull();
    expect(disabled.load("\0virtual:mock-replay-harness/client")).toBeNull();
    disabled.configureServer(createMockServer());
    expect(disabled.transformIndexHtml()).toEqual([]);

    // 2. Env vars: SPEED=instant, numeric SPEED, invalid SPEED, SCENARIO, FIXTURES_DIR, realtime boolean/websocket boolean, fallbackResponse object
    const dir = makeTempDir();
    process.env.MOCK_REPLAY_SPEED = "instant";
    process.env.MOCK_REPLAY_SCENARIO = "staging";
    process.env.MOCK_REPLAY_FIXTURES_DIR = dir;

    const logs: string[] = [];
    const plugin = mockReplay({
      include: [/^\/api/],
      autoInstall: false,
      realtime: { websocket: false },
      sequencing: {
        onExhausted: "fallback",
        fallbackResponse: { status: 200, body: { ok: true } }
      },
      logging: { enabled: true, level: "debug", writer: (_l, m) => logs.push(m) }
    });

    // transformIndexHtml before configResolved (initializes store lazily) + autoInstall: false
    const tagsBefore = plugin.transformIndexHtml();
    expect(tagsBefore).toHaveLength(1);

    // Corrupted file triggers onWarning logger callback
    fs.writeFileSync(path.join(dir, "mock-replay-session.json"), "{bad", "utf-8");
    const allowList: string[] = [];
    plugin.configResolved({ root: dir, logLevel: "info", server: { fs: { allow: allowList } } });
    expect(allowList).toHaveLength(1);
    expect(logs.some((l) => l.includes("Corrupted JSON"))).toBe(true);

    expect(plugin.resolveId("unknown-id")).toBeNull();
    expect(plugin.resolveId("virtual:mock-replay-harness/client")).toBe(
      "\0virtual:mock-replay-harness/client"
    );
    expect(plugin.load("\0virtual:mock-replay-harness/client")).toContain("installHarness");
    expect(plugin.resolveId("virtual:mock-replay-harness/browser")).toContain("browser");
    expect(plugin.load("other")).toBeNull();

    const mockServer = createMockServer();
    plugin.configureServer(mockServer);
    mockServer.httpServer.emit("listening");
    expect(logs.some((l) => l.includes("All systems ready."))).toBe(true);

    // Exercise every middleware route (valid, invalid, non-matching method -> next)
    expect((await mockServer.invoke("/__mock_replay/record", "GET")).nextCalled).toBe(true);
    expect((await mockServer.invoke("/__mock_replay/record", "POST", "{}")).statusCode).toBe(400);
    expect((await mockServer.invoke("/__mock_replay/record", "POST", "{bad")).statusCode).toBe(400);
    expect((await mockServer.invoke("/__mock_replay/record", "POST", "")).statusCode).toBe(400);

    expect((await mockServer.invoke("/__mock_replay/realtime/record", "GET")).nextCalled).toBe(
      true
    );
    expect(
      (await mockServer.invoke("/__mock_replay/realtime/record", "POST", "{}")).statusCode
    ).toBe(400);
    expect(
      (await mockServer.invoke("/__mock_replay/realtime/record", "POST", "{bad")).statusCode
    ).toBe(400);

    expect((await mockServer.invoke("/__mock_replay/realtime/sessions", "POST")).nextCalled).toBe(
      true
    );
    expect((await mockServer.invoke("/__mock_replay/realtime/sessions", "GET")).statusCode).toBe(
      200
    );

    expect((await mockServer.invoke("/__mock_replay/log", "GET")).nextCalled).toBe(true);
    expect(
      (
        await mockServer.invoke(
          "/__mock_replay/log",
          "POST",
          JSON.stringify({ type: "replay", label: "GET /a" })
        )
      ).statusCode
    ).toBe(204);
    expect(
      (
        await mockServer.invoke(
          "/__mock_replay/log",
          "POST",
          JSON.stringify({ type: "miss", label: "GET /b", hint: "missing" })
        )
      ).statusCode
    ).toBe(204);
    expect((await mockServer.invoke("/__mock_replay/log", "POST", "{bad")).statusCode).toBe(204);

    expect((await mockServer.invoke("/__mock_replay/fixtures", "PUT")).nextCalled).toBe(true);
    expect((await mockServer.invoke("/__mock_replay/fixtures", "DELETE")).statusCode).toBe(200);

    expect((await mockServer.invoke("/__mock_replay/clear", "GET")).nextCalled).toBe(true);
    expect((await mockServer.invoke("/__mock_replay/clear", "POST")).statusCode).toBe(200);

    expect((await mockServer.invoke("/__mock_replay/status", "POST")).nextCalled).toBe(true);
    const statusRes = await mockServer.invoke("/__mock_replay/status", "GET");
    expect(JSON.parse(statusRes.body).realtime.speed).toBe("instant");

    // Test numeric SPEED env, invalid SPEED env, boolean realtime, silent, and boolean logging
    process.env.MOCK_REPLAY_SPEED = "4";
    const pNumeric = mockReplayVitePlugin({ realtime: true, logging: false });
    const ms2 = createMockServer();
    pNumeric.configureServer(ms2);
    expect(JSON.parse((await ms2.invoke("/__mock_replay/status", "GET")).body).realtime.speed).toBe(
      4
    );

    process.env.MOCK_REPLAY_SPEED = "not-a-number";
    const pInvalidSpeed = mockReplay({ silent: true, realtime: false });
    expect(pInvalidSpeed.name).toBe("vite-plugin-mock-replay-harness");

    // Default options call + resolveBrowserEntryPath fallback branches via fs.existsSync spy
    const origExists = fs.existsSync;
    const existsSpy = vi.spyOn(fs, "existsSync");
    existsSpy.mockImplementation((p) => {
      if (String(p).includes("esm/browser/index.js")) return true;
      return origExists(p);
    });
    expect(mockReplay().resolveId("virtual:mock-replay-harness/browser")).toContain(
      "esm/browser/index.js"
    );
    existsSpy.mockImplementation((p) => {
      if (String(p).includes("esm/browser/index.js")) return false;
      if (String(p).endsWith("browser/index.js")) return true;
      return origExists(p);
    });
    expect(mockReplay().resolveId("virtual:mock-replay-harness/browser")).toContain(
      "browser/index.js"
    );
    existsSpy.mockRestore();

    // Extra Vite plugin branches: excludeProtocols merge, function fallbackResponse, silent logLevel,
    // stateful.scenario override of MOCK_REPLAY_SCENARIO, /record with graphql protocolMeta/sequenceIndex,
    // /realtime/record without kind, /log miss without hint & unknown type
    process.env.MOCK_REPLAY_SCENARIO = "env-override-check";
    const pStatefulScen = mockReplay({ stateful: { scenario: "from-stateful" } });
    expect(pStatefulScen.name).toBe("vite-plugin-mock-replay-harness");
    delete process.env.MOCK_REPLAY_SCENARIO;

    const extraDir = makeTempDir();
    const pExtra = mockReplay({
      fixturesDir: extraDir,
      realtime: { websocket: { excludeProtocols: ["custom-proto"] } },
      sequencing: {
        enabled: true,
        onExhausted: "fallback",
        fallbackResponse: () => ({ status: 410, body: { gone: true } })
      }
    });
    pExtra.configResolved({
      root: extraDir,
      logLevel: "silent",
      server: { fs: { allow: [] } }
    });
    const extraServer = createMockServer();
    pExtra.configureServer(extraServer);

    const recGql = await extraServer.invoke(
      "/__mock_replay/record",
      "POST",
      JSON.stringify({
        signature: "GRAPHQL::POST::/graphql::GetUser::{}",
        protocol: "graphql",
        protocolMeta: { operationName: "GetUser" },
        sequenceIndex: 0,
        request: { method: "POST", url: "/graphql", headers: {}, body: {} },
        response: { status: 200, headers: {}, body: { data: {} } }
      })
    );
    expect(recGql.statusCode).toBe(200);
    expect(recGql.body).toContain('"sequenceIndex":0');

    const recPlain = await extraServer.invoke(
      "/__mock_replay/record",
      "POST",
      JSON.stringify({
        signature: "GET::/plain::null",
        request: { method: "GET", url: "/plain", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      })
    );
    expect(recPlain.statusCode).toBe(200);

    const recNoKindRt = await extraServer.invoke(
      "/__mock_replay/realtime/record",
      "POST",
      JSON.stringify({
        signature: "WS::/no-kind",
        url: "/no-kind",
        events: []
      })
    );
    expect(recNoKindRt.statusCode).toBe(200);

    expect(
      (
        await extraServer.invoke(
          "/__mock_replay/log",
          "POST",
          JSON.stringify({ type: "miss", label: "GET /x" })
        )
      ).statusCode
    ).toBe(204);
    expect(
      (await extraServer.invoke("/__mock_replay/log", "POST", JSON.stringify({ type: "noop" })))
        .statusCode
    ).toBe(204);
  });
});

describe("CLI In-Process Comprehensive Coverage (cli.ts)", () => {
  it("covers readPackageVersion, parseFlags, parseJsonOrFile, detectViteProject, and isCliEntryPoint", () => {
    expect(readPackageVersion("/nonexistent/dir/sub")).toBe("0.0.0");
    expect(readPackageVersion()).toMatch(/^\d+\.\d+\.\d+$/);

    // parseFlags: long flags with/without value, short flags (mapped & unmapped, boolean & value & standalone)
    expect(
      parseFlags([
        "pos1",
        "--yes",
        "--mode",
        "auto",
        "--bare",
        "-y",
        "-f",
        "out.json",
        "-x",
        "val",
        "-z"
      ])
    ).toEqual({
      positional: ["pos1"],
      flags: { yes: true, mode: "auto", bare: true, file: "out.json", x: "val", z: true }
    });

    const dir = makeTempDir();
    const plainFile = path.join(dir, "plain.txt");
    fs.writeFileSync(plainFile, "not-json-content", "utf-8");
    expect(parseJsonOrFile(undefined, dir)).toBeNull();
    expect(parseJsonOrFile(plainFile, dir)).toBe("not-json-content");
    expect(parseJsonOrFile("raw-string", dir)).toBe("raw-string");

    // Invalid package.json in detectViteProject
    fs.writeFileSync(path.join(dir, "package.json"), "{broken", "utf-8");
    expect(detectViteProject(dir).isViteProject).toBe(false);

    expect(isCliEntryPoint(undefined, import.meta.url)).toBe(false);
    expect(isCliEntryPoint("/does/not/exist/cli.ts", import.meta.url)).toBe(false);
    const cliFile = path.resolve(process.cwd(), "src/cli.ts");
    expect(isCliEntryPoint(cliFile, pathToFileURL(cliFile).href)).toBe(true);
  });

  it("exercises every CLI command, interactive init prompts, error paths, and edge cases in-process", async () => {
    const dir = makeTempDir();
    const runCaptured = async (
      argv: string[],
      extra: { isTTY?: boolean; answers?: string[] } = {}
    ) => {
      const out: string[] = [];
      const err: string[] = [];
      let idx = 0;
      const code = await runCli(argv, {
        cwd: dir,
        isTTY: extra.isTTY ?? false,
        log: (m) => out.push(m),
        error: (m) => err.push(m),
        createPrompt: () => ({
          question: async () => extra.answers?.[idx++] ?? "",
          close: () => {}
        })
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    // Help & Version & Unknown command
    expect((await runCaptured([])).code).toBe(0);
    expect((await runCaptured(["-h"])).code).toBe(0);
    expect((await runCaptured(["-v"])).out).toContain("Mock & Replay Harness v");
    expect((await runCaptured(["bogus-cmd"])).code).toBe(1);

    // Init: invalid mode, standalone (no vite), interactive mode with answers & overwrite confirmations, --force
    expect((await runCaptured(["init", "--yes", "--mode", "nope"])).code).toBe(1);

    const standaloneDir = makeTempDir();
    const init1 = await runCaptured(["init", "--yes", "--dir", standaloneDir]);
    expect(init1.code).toBe(0);
    expect(init1.out).toContain("No Vite config detected");

    // Re-run init without --force on existing files (skips starter fixture & sample config)
    const initSkip = await runCaptured(["init", "--yes", "--dir", standaloneDir]);
    expect(initSkip.code).toBe(0);
    expect(initSkip.out).toContain("Skipped existing fixture file");
    expect(initSkip.out).toContain("Skipped existing mock-replay.config.js");

    // Re-run init with --force (overwrites existing fixture & sample config)
    const initForce = await runCaptured(["init", "--yes", "--force", "--dir", standaloneDir]);
    expect(initForce.code).toBe(0);
    expect(initForce.out).toContain("Using existing fixtures directory");

    // detectViteProject variants: dependencies.vite without name, peerDependencies.vite
    const depViteDir = makeTempDir();
    fs.writeFileSync(
      path.join(depViteDir, "package.json"),
      JSON.stringify({ dependencies: { vite: "^5.0.0" } }),
      "utf-8"
    );
    expect(detectViteProject(depViteDir)).toMatchObject({
      isViteProject: true,
      hasViteDependency: true,
      packageName: null
    });
    const peerViteDir = makeTempDir();
    fs.writeFileSync(
      path.join(peerViteDir, "package.json"),
      JSON.stringify({ name: "p", peerDependencies: { vite: ">=4.0.0" } }),
      "utf-8"
    );
    expect(detectViteProject(peerViteDir).hasViteDependency).toBe(true);

    // Interactive init with TTY prompts (custom mode, custom dir, decline then accept overwrites)
    const interactiveDir = makeTempDir();
    fs.writeFileSync(
      path.join(interactiveDir, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^6.0.0" } }),
      "utf-8"
    );
    const inter1 = await runCaptured(["init", "--dir", interactiveDir], {
      isTTY: true,
      answers: ["record", "./my-fixtures"]
    });
    expect(inter1.code).toBe(0);
    expect(inter1.out).toContain("Created Vite config: vite.config.js");

    // Re-run interactive init on existing files answering "y" and "" (defaultNo)
    const inter2 = await runCaptured(
      ["init", "--dir", interactiveDir, "--fixtures-dir", "./my-fixtures"],
      {
        isTTY: true,
        answers: ["", "", "yes", ""]
      }
    );
    expect(inter2.code).toBe(0);

    // Seed: missing args, default fixture file, with --req-body, --append, --scenario
    expect((await runCaptured(["seed"])).code).toBe(1);
    const seedFile = path.join(dir, "seeded.json");
    const seedOk = await runCaptured([
      "seed",
      "POST",
      "/api/items",
      "-f",
      seedFile,
      "-b",
      '{"id":1}',
      "--req-body",
      '{"name":"book"}',
      "--scenario",
      "custom",
      "--append"
    ]);
    expect(seedOk.code).toBe(0);
    expect(seedOk.out).toContain("[scenario: custom]");

    // import-openapi: missing arg, file not found, invalid spec JSON, valid spec with --no-errors & --scenario
    expect((await runCaptured(["import-openapi"])).code).toBe(1);
    expect((await runCaptured(["import-openapi", "missing.json"])).code).toBe(1);
    const badSpec = path.join(dir, "bad-spec.json");
    fs.writeFileSync(badSpec, "{bad", "utf-8");
    expect((await runCaptured(["import-openapi", badSpec])).code).toBe(1);

    const goodSpec = path.join(dir, "good-spec.json");
    fs.writeFileSync(
      goodSpec,
      JSON.stringify({
        openapi: "3.0.0",
        paths: {
          "/api/ping": {
            get: {
              responses: {
                "200": {
                  description: "OK",
                  content: { "application/json": { example: { ok: true } } }
                },
                "500": {
                  description: "Err",
                  content: { "application/json": { example: { err: true } } }
                }
              }
            }
          }
        }
      }),
      "utf-8"
    );
    const imp = await runCaptured([
      "import-openapi",
      goodSpec,
      "--scenario",
      "smoke",
      "--no-errors"
    ]);
    expect(imp.code).toBe(0);
    expect(imp.out).toContain("Imported 1 fixture(s)");

    // inspect / stats / validate on missing file, empty file, populated file (with session/seq/duration/protocol/realtime)
    const missingFile = path.join(dir, "nope.json");
    expect((await runCaptured(["inspect", missingFile])).out).toContain("No fixture file found");
    expect((await runCaptured(["stats", missingFile])).out).toContain("No fixture file found");
    expect((await runCaptured(["validate", missingFile])).code).toBe(1);

    const emptyFile = path.join(dir, "empty.json");
    new FixtureStore(emptyFile).clear();
    expect((await runCaptured(["inspect", emptyFile])).out).toContain("(empty)");
    expect((await runCaptured(["stats", emptyFile])).out).toContain("Fixtures: 0");

    const richFile = path.join(dir, "rich.json");
    const richStore = new FixtureStore(richFile);
    richStore.save({
      signature: "JSONRPC::POST::/rpc::ping::null",
      protocol: "json-rpc",
      recordedAt: "2026-01-01T00:00:00Z",
      durationMs: 10,
      sequenceIndex: 0,
      sessionId: "s1",
      scenario: "sc1",
      seeded: true,
      request: { method: "POST", url: "/rpc", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { ok: 1 } }
    });
    richStore.saveRealtimeSession({
      id: "rt-1",
      kind: "sse",
      signature: "SSE::/ev",
      url: "/ev",
      durationMs: 50,
      events: [{ seq: 0, type: "open", offsetMs: 0 }]
    });
    const inspRich = await runCaptured(["inspect", richFile]);
    expect(inspRich.out).toContain("[session: s1]");
    expect(inspRich.out).toContain("[SSE]");
    const statsRich = await runCaptured(["stats", richFile]);
    expect(statsRich.out).toContain("Real-Time: 1 session(s), 1 event(s)");
    expect((await runCaptured(["validate", richFile])).code).toBe(0);

    // Validation failures: missing required fields, bad sequenceIndex, invalid realtime session
    const badFix1 = path.join(dir, "bad-fix-1.json");
    fs.writeFileSync(badFix1, JSON.stringify([{ signature: "a" }]), "utf-8");
    expect((await runCaptured(["validate", badFix1])).code).toBe(1);

    const badFix2 = path.join(dir, "bad-fix-2.json");
    fs.writeFileSync(
      badFix2,
      JSON.stringify([{ signature: "a", sequenceIndex: "bad", request: {}, response: {} }]),
      "utf-8"
    );
    expect((await runCaptured(["validate", badFix2])).code).toBe(1);

    const badRt = path.join(dir, "bad-rt.json");
    fs.writeFileSync(
      badRt,
      JSON.stringify({ schemaVersion: 1, fixtures: [], realtimeSessions: [{ signature: "x" }] }),
      "utf-8"
    );
    expect((await runCaptured(["validate", badRt])).code).toBe(1);

    // Default seed (default --file, default --status, no --req-body, no --scenario) + explicit --status
    expect((await runCaptured(["seed", "GET", "/api/default-seed"])).code).toBe(0);
    expect(
      (await runCaptured(["seed", "POST", "/api/created", "-f", seedFile, "--status", "201"])).code
    ).toBe(0);

    // Plain REST fixtures + duplicate method/status/protocol + minimal realtime session (no kind/events/durationMs)
    const minimalFile = path.join(dir, "minimal-and-multi.json");
    fs.writeFileSync(
      minimalFile,
      JSON.stringify({
        schemaVersion: 1,
        fixtures: [
          {
            signature: "GET::/a::null",
            recordedAt: "2026-01-01T00:00:00Z",
            request: { method: "GET", url: "/a", headers: {}, body: null },
            response: { status: 200, headers: {}, body: null }
          },
          {
            signature: "GET::/b::null",
            recordedAt: "2026-01-01T00:00:01Z",
            request: { method: "GET", url: "/b", headers: {}, body: null },
            response: { status: 200, headers: {}, body: null }
          }
        ],
        realtimeSessions: [{ signature: "WS::/min", url: "/min" }]
      }),
      "utf-8"
    );
    expect((await runCaptured(["inspect", minimalFile])).out).toContain(
      "[WEBSOCKET] /min — 0 event(s)"
    );
    expect((await runCaptured(["stats", minimalFile])).out).toContain('"GET":2');
    expect((await runCaptured(["inspect"])).code).toBe(0);
    expect((await runCaptured(["stats"])).code).toBe(0);
    expect((await runCaptured(["validate", seedFile])).code).toBe(0);
    expect(
      (await runCaptured(["import-openapi", goodSpec, "-f", path.join(dir, "imp-out.json")])).code
    ).toBe(0);

    // Clear command + unexpected top-level error catch (both Error and non-Error)
    expect((await runCaptured(["clear", richFile])).code).toBe(0);
    vi.spyOn(fs, "existsSync").mockImplementationOnce(() => {
      throw new Error("fs crash");
    });
    expect((await runCaptured(["inspect", richFile])).code).toBe(1);
    vi.spyOn(fs, "existsSync").mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentionally tests non-Error throw handling
      throw "non-error-crash";
    });
    expect((await runCaptured(["inspect", richFile])).code).toBe(1);

    // Default IO invocation (default argv/console.log/console.error/createPrompt) & entrypoint auto-run bootstrap test
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const origArgv = process.argv;
    try {
      const cliAbs = path.resolve(process.cwd(), "src/cli.ts");
      process.argv = [process.execPath, cliAbs, "--version"];
      expect(await runCli()).toBe(0);
      expect(await runCli(["bogus-default-io"])).toBe(1);
      expect(errSpy).toHaveBeenCalled();

      const rlInitDir = makeTempDir();
      vi.spyOn(readline, "createInterface").mockReturnValueOnce({
        question: async () => "",
        close: () => {}
      } as unknown as readline.Interface);
      expect(
        await runCli(["init", "--dir", rlInitDir], { isTTY: true, log: () => {}, error: () => {} })
      ).toBe(0);

      vi.resetModules();
      await import("../src/cli.js");
      await new Promise((r) => setTimeout(r, 10));
      expect(logSpy).toHaveBeenCalled();
    } finally {
      process.argv = origArgv;
      process.exitCode = undefined;
    }
  });
});
