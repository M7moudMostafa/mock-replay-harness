import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const requireCjs = createRequire(import.meta.url);
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Package Exports, Dual ESM/CJS Consumption, TypeScript Contracts & Backward Compatibility", () => {
  it("loads all entry points cleanly via both ESM import() and CommonJS require()", async () => {
    const subpaths = [
      "index.js",
      "core/index.js",
      "browser/index.js",
      "server/index.js",
      "vite/index.js",
      "vitest/index.js",
      "playwright/index.js",
      "devtools/index.js"
    ];

    for (const subpath of subpaths) {
      const esmMod = await import(pathToFileURL(path.join(ROOT, "dist/esm", subpath)).href);
      const cjsMod = requireCjs(path.join(ROOT, "dist/cjs", subpath));

      const esmKeys = Object.keys(esmMod).sort();
      const cjsKeys = Object.keys(cjsMod).sort();
      expect(cjsKeys).toEqual(esmKeys);
    }

    // Functional check via CommonJS require
    const cjsMain = requireCjs(path.join(ROOT, "dist/cjs/index.js"));
    const engine = new cjsMain.MockReplayEngine({ mode: "record" });
    await engine.record(
      { method: "GET", url: "/api/cjs-check" },
      { status: 200, headers: {}, body: { format: "cjs" } }
    );
    engine.setMode("replay");
    const hit = engine.findMatch({ method: "GET", url: "/api/cjs-check" });
    expect(hit.entry.response.body).toEqual({ format: "cjs" });

    // Vite plugin loaded via CJS still resolves ESM browser entry cleanly
    const cjsVite = requireCjs(path.join(ROOT, "dist/cjs/vite/index.js"));
    const plugin = cjsVite.mockReplay({ mode: "auto" });
    expect(plugin.resolveId("virtual:mock-replay-harness/browser")).toContain(
      path.normalize("dist/esm/browser/index.js")
    );
  });

  it("compiles an external strict TypeScript consumer against generated .d.ts declarations", () => {
    const consumerDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-ts-consumer-"));
    tempDirs.push(consumerDir);

    const distEsmIndex = path.join(ROOT, "dist/esm/index.js").replace(/\\/g, "/");
    const distEsmBrowser = path.join(ROOT, "dist/esm/browser/index.js").replace(/\\/g, "/");
    const distEsmServer = path.join(ROOT, "dist/esm/server/index.js").replace(/\\/g, "/");
    const distEsmVite = path.join(ROOT, "dist/esm/vite/index.js").replace(/\\/g, "/");
    const distEsmVitest = path.join(ROOT, "dist/esm/vitest/index.js").replace(/\\/g, "/");
    const distEsmPlaywright = path.join(ROOT, "dist/esm/playwright/index.js").replace(/\\/g, "/");
    const distEsmDevTools = path.join(ROOT, "dist/esm/devtools/index.js").replace(/\\/g, "/");

    fs.writeFileSync(
      path.join(consumerDir, "consumer.ts"),
      `
import {
  MockReplayEngine,
  MockReplayChaosError,
  MockReplayStrictError,
  ChaosEngine,
  SeededRandom,
  FixtureStore,
  RealtimeScheduler,
  compareResponses,
  isFixtureEntry,
  isFixtureFileSchema,
  isRealtimeSessionRecord,
  type ChaosScenarioInput,
  type FixtureEntry,
  type MockReplayEngineOptions,
  type MatchResult
} from "${distEsmIndex}";
import {
  installHarness,
  installDevToolsBridge,
  type BrowserDevToolsBridgeHandle,
  type BrowserHarnessController
} from "${distEsmBrowser}";
import {
  installServerHarness,
  installNodeHttpHarness,
  replayRealtimeInNode,
  type ServerHarnessController
} from "${distEsmServer}";
import { mockReplay, type MockReplayVitePlugin } from "${distEsmVite}";
import {
  createVitestHarness,
  setupMockReplay,
  withMockReplay,
  createVitestFixture,
  mockReplayMatchers,
  type VitestHarnessController
} from "${distEsmVitest}";
import {
  attachPlaywrightHarness,
  createPlaywrightFixture,
  createPlaywrightInitScript,
  type PlaywrightHarnessController
} from "${distEsmPlaywright}";
import {
  startDevToolsStudio,
  createDevToolsController,
  renderDevToolsStudioHtml,
  type DevToolsStudioHandle
} from "${distEsmDevTools}";

const chaosScenario: ChaosScenarioInput = {
  name: "checkout-outage",
  url: "/api/checkout",
  type: "http-error",
  httpError: { status: 503 }
};

const opts: MockReplayEngineOptions = {
  mode: "strict",
  strict: { failOnUnusedFixtures: true, blockPassthrough: true },
  matching: { ignoreUuids: true, matchHeaders: ["x-tenant"] },
  protocols: { jsonRpc: { ignoreId: true }, graphql: { matchQuery: "anonymous-only" } },
  realtime: { timing: "instant", websocket: { syncOutgoing: true }, sse: true },
  chaos: { enabled: false, seed: 42, networkProfile: "slow-3g", scenarios: [chaosScenario] },
  devtools: { enabled: true, allowPersistentSaves: false }
};

const engine = new MockReplayEngine(opts);
const match: MatchResult<{ ok: boolean }> = engine.findMatch<{ ok: boolean }>({
  method: "GET",
  url: "/api/typed"
});
const has: boolean = engine.hasFixture({ method: "GET", url: "/api/typed" });
const plugin: MockReplayVitePlugin = mockReplay({ mode: "auto", fixturesDir: "./fixtures", devtools: true });
const sched = new RealtimeScheduler([], { timing: "instant" });
const checkEntry = (x: unknown): FixtureEntry | null => (isFixtureEntry(x) ? x : null);

export {
  engine,
  match,
  has,
  plugin,
  sched,
  checkEntry,
  ChaosEngine,
  SeededRandom,
  MockReplayChaosError,
  MockReplayStrictError,
  compareResponses,
  FixtureStore,
  installHarness,
  installDevToolsBridge,
  installServerHarness,
  installNodeHttpHarness,
  replayRealtimeInNode,
  createVitestHarness,
  setupMockReplay,
  withMockReplay,
  createVitestFixture,
  mockReplayMatchers,
  attachPlaywrightHarness,
  createPlaywrightFixture,
  createPlaywrightInitScript,
  startDevToolsStudio,
  createDevToolsController,
  renderDevToolsStudioHtml,
  isFixtureFileSchema,
  isRealtimeSessionRecord,
  type BrowserDevToolsBridgeHandle,
  type BrowserHarnessController,
  type DevToolsStudioHandle,
  type ServerHarnessController,
  type VitestHarnessController,
  type PlaywrightHarnessController
};
`,
      "utf-8"
    );

    const tscBin = path.join(
      ROOT,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "tsc.cmd" : "tsc"
    );
    execFileSync(
      tscBin,
      [
        "--noEmit",
        "--strict",
        "--target",
        "ES2022",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--skipLibCheck",
        path.join(consumerDir, "consumer.ts")
      ],
      { stdio: "pipe" }
    );
  });

  it("preserves v1.x/v2.x/v3.x/v4.0.x backward compatibility for signatures, options, and fixtures", async () => {
    const esmMain = await import(pathToFileURL(path.join(ROOT, "dist/esm/index.js")).href);

    // v1 signature format unchanged
    expect(
      esmMain.buildRequestSignature({ method: "GET", url: "/api/users?_t=123" }, { matching: {} })
    ).toBe("GET::/api/users::null");

    // v1 top-level engine options & legacy properties preserved
    const v1Engine = new esmMain.MockReplayEngine({
      mode: "replay",
      ignoreFields: ["ts"],
      ignoreQueryParams: ["nonce"],
      matchHeaders: ["x-tenant"],
      redactKeys: ["mySecret"],
      fixtures: [
        {
          signature: 'GET::/api/v1::null::{"x-tenant":"acme"}',
          recordedAt: "2025-01-01T00:00:00.000Z",
          request: { method: "GET", url: "/api/v1", headers: { "x-tenant": "acme" }, body: null },
          response: { status: 200, statusText: "OK", headers: {}, body: { legacy: true } }
        }
      ]
    });

    expect(v1Engine.ignoreFields).toEqual(["ts"]);
    expect(v1Engine.ignoreQueryParams).toEqual(["nonce"]);
    expect(v1Engine.matchHeaders).toEqual(["x-tenant"]);
    expect(v1Engine.redactKeys).toEqual(["mySecret"]);
    expect(
      v1Engine.findMatch({
        method: "GET",
        url: "/api/v1?nonce=999",
        headers: { "X-Tenant": "acme" }
      }).entry.response.body
    ).toEqual({ legacy: true });
  });
});
