#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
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

  // 2. Verify all package exports load cleanly and contain expected public APIs
  const mainMod = await import(pathToFileURL(path.join(ROOT, "src/index.js")).href);
  const coreMod = await import(pathToFileURL(path.join(ROOT, "src/core/index.js")).href);
  const browserMod = await import(pathToFileURL(path.join(ROOT, "src/browser/index.js")).href);
  const serverMod = await import(pathToFileURL(path.join(ROOT, "src/server/index.js")).href);
  const viteMod = await import(pathToFileURL(path.join(ROOT, "src/vite/index.js")).href);

  for (const name of [
    "MockReplayEngine",
    "FixtureStore",
    "installHarness",
    "installFetchHarness",
    "installXHRHarness",
    "installWebSocketHarness",
    "installSSEHarness",
    "installServerHarness",
    "mockReplay",
    "mockReplayVitePlugin",
    "mockReplayHarness",
    "createRequestMatcher",
    "createProtocolRegistry",
    "RealtimeScheduler",
    "RealtimeSessionManager",
    "createSSEParser",
    "createLogger",
    "resolveMode"
  ]) {
    assert(typeof mainMod[name] === "function", `Main export missing "${name}"`);
  }

  for (const name of ["MockReplayEngine", "FixtureStore", "createRequestMatcher", "RealtimeScheduler"]) {
    assert(typeof coreMod[name] === "function", `Core export missing "${name}"`);
  }
  for (const name of [
    "installHarness",
    "installFetchHarness",
    "installXHRHarness",
    "installWebSocketHarness",
    "installSSEHarness",
    "RealtimeScheduler"
  ]) {
    assert(typeof browserMod[name] === "function", `Browser export missing "${name}"`);
  }
  assert(typeof serverMod.installServerHarness === "function", "Server export missing installServerHarness");
  assert(typeof viteMod.mockReplay === "function", "Vite export missing mockReplay");
  assert(typeof viteMod.mockReplayVitePlugin === "function", "Vite export missing mockReplayVitePlugin");
  console.log("  ✓ All package exports resolved and verified");

  // 3. Verify browser entry bundles cleanly for `--platform=browser` with zero Node built-ins
  const esbuildBin = path.join(ROOT, "node_modules", ".bin", "esbuild");
  if (fs.existsSync(esbuildBin)) {
    const tmpOut = path.join(os.tmpdir(), `mrh-browser-check-${process.pid}.mjs`);
    try {
      execFileSync(
        esbuildBin,
        [
          path.join(ROOT, "src/browser/index.js"),
          "--bundle",
          "--platform=browser",
          "--format=esm",
          `--outfile=${tmpOut}`
        ],
        { stdio: "pipe" }
      );
      const bundleSize = fs.statSync(tmpOut).size;
      assert(bundleSize > 0, "Browser bundle output was empty");
      console.log(`  ✓ Browser bundle build succeeded (${(bundleSize / 1024).toFixed(1)} kB unminified, 0 Node built-ins)`);
    } finally {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  }

  // 4. Verify CLI binary executes cleanly
  const cliOut = execFileSync(process.execPath, [path.join(ROOT, "src/cli.js"), "--version"], {
    encoding: "utf-8"
  }).trim();
  assert(
    cliOut === `Mock & Replay Harness v${pkg.version}`,
    `Unexpected CLI version output: "${cliOut}"`
  );
  console.log(`  ✓ CLI binary verified (${cliOut})`);

  // 5. Verify npm pack contents
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-npm-cache-"));
  let packOut;
  try {
    packOut = execFileSync("npm", ["pack", "--dry-run", "--json", "--cache", tmpCache], {
      encoding: "utf-8"
    });
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
  const packInfo = JSON.parse(packOut);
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
    "src/index.js",
    "src/cli.js",
    "src/browser/websocket.js",
    "src/browser/sse.js",
    "src/core/protocols/jsonrpc.js",
    "src/core/protocols/graphql.js",
    "src/core/realtime/scheduler.js"
  ]) {
    assert(packedFiles.includes(required), `npm pack missing required file: ${required}`);
  }
  const forbidden = packedFiles.filter(
    (p) => p.startsWith("tests/") || p.endsWith(".tmp") || p.startsWith(".github/")
  );
  assert(forbidden.length === 0, `npm pack unexpectedly included: ${forbidden.join(", ")}`);
  console.log(`  ✓ Package tarball validated (${packedFiles.length} files, clean contents)`);

  console.log("[Mock & Replay Harness] Package verification complete.");
}

main().catch((err) => {
  console.error(`[Mock & Replay Harness] Package verification failed: ${err.message}`);
  process.exit(1);
});
