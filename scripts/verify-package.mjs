#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
const requireCjs = createRequire(import.meta.url);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function parseNpmPackJson(rawOutput) {
  const trimmed = rawOutput.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // npm 10 can still run `prepare` during `npm pack --dry-run --json` and prepend
    // lifecycle stdout (such as Husky's "HUSKY=0 skip install") ahead of the JSON output.
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch !== "[" && ch !== "{") continue;
      try {
        return JSON.parse(trimmed.slice(i));
      } catch {
        // Keep scanning for the JSON payload boundary
      }
    }
    throw new Error(`Could not parse JSON from npm pack output:\n${trimmed}`);
  }
}

async function main() {
  console.log(`[Mock & Replay Harness] Verifying package v${pkg.version}...`);

  // 1. Verify zero runtime dependencies
  const runtimeDeps = Object.keys(pkg.dependencies || {});
  assert(
    runtimeDeps.length === 0,
    `Expected zero runtime dependencies, found: ${runtimeDeps.join(", ")}`
  );
  console.log("  ✓ Zero runtime dependencies");

  // 2. Verify declaration files and source maps exist for all entry points
  const entrySubpaths = [
    "index",
    "core/index",
    "browser/index",
    "server/index",
    "vite/index",
    "vitest/index",
    "playwright/index",
    "devtools/index",
    "cli"
  ];
  for (const formatDir of ["esm", "cjs"]) {
    assert(
      fs.existsSync(path.join(ROOT, "dist", formatDir, "package.json")),
      `Missing dist/${formatDir}/package.json`
    );
    for (const entry of entrySubpaths) {
      for (const ext of [".js", ".js.map", ".d.ts", ".d.ts.map"]) {
        const target = path.join(ROOT, "dist", formatDir, `${entry}${ext}`);
        assert(fs.existsSync(target), `Missing build artifact: dist/${formatDir}/${entry}${ext}`);
      }
    }
  }
  console.log("  ✓ ESM, CommonJS, declaration (.d.ts), and source map artifacts verified");

  // 3. Verify all ESM and CommonJS entry points load cleanly with expected public APIs
  const mainExports = [
    "MockReplayEngine",
    "MockReplayChaosError",
    "MockReplayStrictError",
    "MockReplayAssertionError",
    "ChaosEngine",
    "SeededRandom",
    "LiveOverrideStore",
    "ActivityMonitor",
    "compareJsonValues",
    "compareRequests",
    "compareResponses",
    "createDevToolsController",
    "startDevToolsStudio",
    "renderDevToolsStudioHtml",
    "installDevToolsBridge",
    "FixtureStore",
    "installHarness",
    "installFetchHarness",
    "installXHRHarness",
    "installWebSocketHarness",
    "installSSEHarness",
    "installServerHarness",
    "installNodeHttpHarness",
    "replayRealtimeInNode",
    "mockReplay",
    "mockReplayVitePlugin",
    "mockReplayHarness",
    "createVitestHarness",
    "setupMockReplay",
    "withMockReplay",
    "createVitestFixture",
    "registerMockReplayMatchers",
    "attachPlaywrightHarness",
    "createPlaywrightFixture",
    "createPlaywrightInitScript",
    "createRequestMatcher",
    "createProtocolRegistry",
    "RealtimeScheduler",
    "RealtimeSessionManager",
    "createSSEParser",
    "createLogger",
    "resolveMode",
    "resolveTestMode",
    "isCIEnvironment",
    "isFixtureEntry",
    "isFixtureFileSchema",
    "isRealtimeSessionRecord"
  ];

  const mainEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/index.js")).href);
  const coreEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/core/index.js")).href);
  const browserEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/browser/index.js")).href);
  const serverEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/server/index.js")).href);
  const viteEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/vite/index.js")).href);
  const vitestEsm = await import(pathToFileURL(path.join(ROOT, "dist/esm/vitest/index.js")).href);
  const playwrightEsm = await import(
    pathToFileURL(path.join(ROOT, "dist/esm/playwright/index.js")).href
  );
  const devtoolsEsm = await import(
    pathToFileURL(path.join(ROOT, "dist/esm/devtools/index.js")).href
  );

  const mainCjs = requireCjs(path.join(ROOT, "dist/cjs/index.js"));
  const coreCjs = requireCjs(path.join(ROOT, "dist/cjs/core/index.js"));
  const browserCjs = requireCjs(path.join(ROOT, "dist/cjs/browser/index.js"));
  const serverCjs = requireCjs(path.join(ROOT, "dist/cjs/server/index.js"));
  const viteCjs = requireCjs(path.join(ROOT, "dist/cjs/vite/index.js"));
  const vitestCjs = requireCjs(path.join(ROOT, "dist/cjs/vitest/index.js"));
  const playwrightCjs = requireCjs(path.join(ROOT, "dist/cjs/playwright/index.js"));
  const devtoolsCjs = requireCjs(path.join(ROOT, "dist/cjs/devtools/index.js"));

  for (const name of mainExports) {
    assert(typeof mainEsm[name] === "function", `Main ESM export missing "${name}"`);
    assert(typeof mainCjs[name] === "function", `Main CJS export missing "${name}"`);
  }

  for (const name of [
    "MockReplayEngine",
    "FixtureStore",
    "createRequestMatcher",
    "RealtimeScheduler"
  ]) {
    assert(typeof coreEsm[name] === "function", `Core ESM export missing "${name}"`);
    assert(typeof coreCjs[name] === "function", `Core CJS export missing "${name}"`);
  }
  for (const name of [
    "installHarness",
    "installFetchHarness",
    "installXHRHarness",
    "installWebSocketHarness",
    "installSSEHarness",
    "RealtimeScheduler"
  ]) {
    assert(typeof browserEsm[name] === "function", `Browser ESM export missing "${name}"`);
    assert(typeof browserCjs[name] === "function", `Browser CJS export missing "${name}"`);
  }
  assert(
    typeof serverEsm.installServerHarness === "function",
    "Server ESM export missing installServerHarness"
  );
  assert(
    typeof serverCjs.installServerHarness === "function",
    "Server CJS export missing installServerHarness"
  );
  assert(
    typeof serverEsm.installNodeHttpHarness === "function",
    "Server ESM export missing installNodeHttpHarness"
  );
  assert(
    typeof serverCjs.installNodeHttpHarness === "function",
    "Server CJS export missing installNodeHttpHarness"
  );
  assert(typeof viteEsm.mockReplay === "function", "Vite ESM export missing mockReplay");
  assert(typeof viteCjs.mockReplay === "function", "Vite CJS export missing mockReplay");
  assert(
    typeof viteEsm.mockReplayVitePlugin === "function",
    "Vite ESM export missing mockReplayVitePlugin"
  );
  assert(
    typeof viteCjs.mockReplayVitePlugin === "function",
    "Vite CJS export missing mockReplayVitePlugin"
  );
  for (const name of [
    "createVitestHarness",
    "setupMockReplay",
    "withMockReplay",
    "createVitestFixture",
    "registerMockReplayMatchers"
  ]) {
    assert(typeof vitestEsm[name] === "function", `Vitest ESM export missing "${name}"`);
    assert(typeof vitestCjs[name] === "function", `Vitest CJS export missing "${name}"`);
  }
  for (const name of [
    "attachPlaywrightHarness",
    "createPlaywrightFixture",
    "createPlaywrightInitScript"
  ]) {
    assert(typeof playwrightEsm[name] === "function", `Playwright ESM export missing "${name}"`);
    assert(typeof playwrightCjs[name] === "function", `Playwright CJS export missing "${name}"`);
  }
  for (const name of [
    "startDevToolsStudio",
    "renderDevToolsStudioHtml",
    "renderDevToolsStudioCss",
    "renderDevToolsStudioScript",
    "createDevToolsController",
    "compareJsonValues",
    "compareRequests",
    "compareResponses",
    "LiveOverrideStore",
    "ActivityMonitor"
  ]) {
    assert(typeof devtoolsEsm[name] === "function", `DevTools ESM export missing "${name}"`);
    assert(typeof devtoolsCjs[name] === "function", `DevTools CJS export missing "${name}"`);
  }
  console.log("  ✓ All ESM and CommonJS package exports resolved and verified");

  // 3b. Verify Chrome Extension MV3 bundle and least-privilege manifest
  const extDir = path.join(ROOT, "dist", "chrome-extension");
  const manifestPath = path.join(extDir, "manifest.json");
  assert(fs.existsSync(manifestPath), "Missing dist/chrome-extension/manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  assert(manifest.manifest_version === 3, "Chrome Extension must use Manifest V3");
  assert(
    manifest.version === pkg.version,
    `Chrome Extension version (${manifest.version}) must match package.json (${pkg.version})`
  );
  assert(
    !manifest.host_permissions || manifest.host_permissions.length === 0,
    "Chrome Extension must not request unrestricted host_permissions"
  );
  for (const perm of manifest.permissions || []) {
    assert(
      perm === "activeTab" || perm === "storage",
      `Unexpected Chrome Extension permission "${perm}"`
    );
  }
  for (const extFile of [
    "background.js",
    "content.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "devtools.html",
    "devtools.js",
    "panel.html",
    "panel.css",
    "panel.js",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png"
  ]) {
    assert(
      fs.existsSync(path.join(extDir, extFile)),
      `Missing Chrome Extension asset: dist/chrome-extension/${extFile}`
    );
  }
  console.log("  ✓ Manifest V3 Chrome Extension validated (least-privilege permissions & assets)");

  // 4. Verify browser entry bundles cleanly for `--platform=browser` with zero Node built-ins
  const esbuildBin = path.join(ROOT, "node_modules", ".bin", "esbuild");
  if (fs.existsSync(esbuildBin)) {
    const tmpOut = path.join(os.tmpdir(), `mrh-browser-check-${process.pid}.mjs`);
    try {
      execFileSync(
        esbuildBin,
        [
          path.join(ROOT, "dist/esm/browser/index.js"),
          "--bundle",
          "--platform=browser",
          "--format=esm",
          `--outfile=${tmpOut}`
        ],
        { stdio: "pipe" }
      );
      const bundleSize = fs.statSync(tmpOut).size;
      assert(bundleSize > 0, "Browser bundle output was empty");
      console.log(
        `  ✓ Browser bundle build succeeded (${(bundleSize / 1024).toFixed(1)} kB unminified, 0 Node built-ins)`
      );
    } finally {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  }

  // 5. Verify CLI binary executes cleanly (both ESM and CJS builds)
  for (const cliRel of ["dist/esm/cli.js", "dist/cjs/cli.js"]) {
    const cliOut = execFileSync(process.execPath, [path.join(ROOT, cliRel), "--version"], {
      encoding: "utf-8"
    }).trim();
    assert(
      cliOut === `Mock & Replay Harness v${pkg.version}`,
      `Unexpected CLI version output from ${cliRel}: "${cliOut}"`
    );
  }
  console.log(`  ✓ CLI binaries verified (Mock & Replay Harness v${pkg.version})`);

  // 6. Verify npm pack contents
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-npm-cache-"));
  let packOut;
  try {
    packOut = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--cache", tmpCache],
      {
        encoding: "utf-8",
        env: { ...process.env, HUSKY: "0" }
      }
    );
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
  const packInfo = parseNpmPackJson(packOut);
  const packRecord = Array.isArray(packInfo)
    ? packInfo[0]
    : packInfo[pkg.name] || Object.values(packInfo)[0];
  const packedFiles = (packRecord?.files || []).map((f) => f.path);
  for (const required of [
    "package.json",
    "README.md",
    "MIGRATION.md",
    "CHANGELOG.md",
    "LICENSE",
    "dist/esm/package.json",
    "dist/esm/index.js",
    "dist/esm/index.d.ts",
    "dist/esm/cli.js",
    "dist/esm/browser/websocket.js",
    "dist/esm/browser/sse.js",
    "dist/esm/core/protocols/jsonrpc.js",
    "dist/esm/core/protocols/graphql.js",
    "dist/esm/core/realtime/scheduler.js",
    "dist/esm/core/strict.js",
    "dist/esm/server/node-http.js",
    "dist/esm/server/node-realtime.js",
    "dist/esm/vitest/index.js",
    "dist/esm/vitest/index.d.ts",
    "dist/esm/playwright/index.js",
    "dist/esm/playwright/index.d.ts",
    "dist/esm/devtools/index.js",
    "dist/esm/devtools/index.d.ts",
    "dist/esm/core/chaos/engine.js",
    "dist/esm/core/devtools/protocol.js",
    "dist/chrome-extension/manifest.json",
    "dist/cjs/package.json",
    "dist/cjs/index.js",
    "dist/cjs/index.d.ts",
    "dist/cjs/vitest/index.js",
    "dist/cjs/playwright/index.js",
    "dist/cjs/devtools/index.js"
  ]) {
    assert(packedFiles.includes(required), `npm pack missing required file: ${required}`);
  }
  const forbidden = packedFiles.filter(
    (p) =>
      p.startsWith("src/") ||
      p.startsWith("tests/") ||
      p.startsWith("scripts/") ||
      p.startsWith("coverage/") ||
      p.endsWith(".tmp") ||
      p.startsWith(".github/")
  );
  assert(forbidden.length === 0, `npm pack unexpectedly included: ${forbidden.join(", ")}`);
  console.log(`  ✓ Package tarball validated (${packedFiles.length} files, clean contents)`);

  console.log("[Mock & Replay Harness] Package verification complete.");
}

main().catch((err) => {
  console.error(`[Mock & Replay Harness] Package verification failed: ${err.message}`);
  process.exit(1);
});
