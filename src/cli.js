#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { VALID_MODES } from "./core/config.js";
import { createSeedFixture, generateFixturesFromOpenApi } from "./core/seeder.js";
import { FixtureStore } from "./core/store.js";

const DEFAULT_FIXTURE_FILE = "fixtures/mock-replay-session.json";
const PACKAGE_JSON_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../package.json"
);
const VERSION = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf-8")).version;

const VITE_CONFIG_CANDIDATES = [
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.cjs"
];

function printHelp() {
  console.log(`
Mock & Replay Harness v${VERSION}

Usage:
  mock-replay-harness <command> [options]

Commands:
  init [options]                  Interactive setup for Vite / frontend projects
  inspect [file]                  List all recorded HTTP fixtures and real-time sessions
  stats [file]                    Show summary statistics (REST, JSON-RPC, GraphQL, WS, SSE)
  validate [file]                 Validate a fixture file's JSON structure and sessions
  clear [file]                    Remove all recorded fixtures and sessions from a fixture file
  seed <METHOD> <URL> [options]   Seed a fixture from a sample JSON file or inline JSON
  import-openapi <spec> [options] Generate seeded fixtures from an OpenAPI/Swagger JSON file
  --version, -v                   Show version information
  --help, -h                      Show this help message

Init options:
  --mode <mode>                   Initial mode: auto | record | replay | passthrough (default: auto)
  --fixtures-dir <dir>            Fixtures directory (default: ./fixtures)
  --dir <project-dir>             Target project directory (default: current directory)
  --yes, -y                       Skip interactive prompts and use defaults/flags
  --force                         Allow overwriting existing generated files

Seed options:
  --file, -f <fixture-file>       Target fixture file (default: ${DEFAULT_FIXTURE_FILE})
  --body, -b <json-or-file>       Sample response JSON string or path to a JSON file
  --req-body <json-or-file>       Optional request body JSON string or path to a JSON file
  --status, -s <code>             HTTP status code (default: 200)
  --scenario <name>               Named scenario (e.g. success, empty, error)
  --append                        Append to existing sequence instead of replacing index 0

OpenAPI import options:
  --file, -f <fixture-file>       Target fixture file (default: ${DEFAULT_FIXTURE_FILE})
  --scenario <name>               Override scenario name for all imported fixtures
  --no-errors                     Skip 4xx/5xx error responses

Default fixture file: ${DEFAULT_FIXTURE_FILE}
`.trim());
}

function parseJsonOrFile(value) {
  if (value === undefined) return null;
  const resolved = path.resolve(process.cwd(), value);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    const raw = fs.readFileSync(resolved, "utf-8");
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  const booleanFlags = new Set(["append", "no-errors", "yes", "force"]);

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      if (booleanFlags.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    if (token.startsWith("-") && token.length === 2) {
      const shortMap = { f: "file", b: "body", s: "status", y: "yes" };
      const key = shortMap[token[1]] || token[1];
      if (booleanFlags.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    positional.push(token);
  }

  return { positional, flags };
}

function detectViteProject(projectDir) {
  let viteConfigFile = null;
  for (const candidate of VITE_CONFIG_CANDIDATES) {
    const fullPath = path.join(projectDir, candidate);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      viteConfigFile = candidate;
      break;
    }
  }

  let hasViteDependency = false;
  let packageName = null;
  const pkgPath = path.join(projectDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
      packageName = pkg.name || null;
      hasViteDependency = Boolean(
        pkg.dependencies?.vite || pkg.devDependencies?.vite || pkg.peerDependencies?.vite
      );
    } catch {
      // Ignore invalid package.json
    }
  }

  return {
    isViteProject: Boolean(viteConfigFile || hasViteDependency),
    viteConfigFile,
    hasViteDependency,
    packageName
  };
}

function generateSampleConfigContent(mode, fixturesDir) {
  return `// Mock & Replay Harness configuration
// Import and pass this into mockReplay() inside vite.config.js or installHarness().
export default {
  mode: process.env.MOCK_REPLAY_MODE || ${JSON.stringify(mode)},
  fixturesDir: ${JSON.stringify(fixturesDir)},
  include: ["/api", "/graphql", "/rpc", "/ws", "/events"],
  protocols: {
    rest: true,
    jsonRpc: true,
    graphql: true
  },
  realtime: {
    enabled: true,
    timing: "realtime",
    websocket: true,
    sse: true
  }
};
`;
}

function generateViteConfigContent(mode, fixturesDir) {
  return `import { defineConfig } from "vite";
import { mockReplay } from "mock-replay-harness";

export default defineConfig({
  plugins: [
    mockReplay({
      mode: process.env.MOCK_REPLAY_MODE || ${JSON.stringify(mode)},
      fixturesDir: ${JSON.stringify(fixturesDir)}
    })
  ]
});
`;
}

async function askConfirm(rl, question, defaultNo = true) {
  if (!rl) return false;
  const hint = defaultNo ? "[y/N]" : "[Y/n]";
  const answer = (await rl.question(`${question} ${hint} `)).trim().toLowerCase();
  if (!answer) return !defaultNo;
  return answer === "y" || answer === "yes";
}

async function runInit(args) {
  const { flags } = parseFlags(args);
  const projectDir = path.resolve(process.cwd(), flags.dir || ".");
  const nonInteractive = Boolean(flags.yes || !process.stdin.isTTY);
  const force = Boolean(flags.force);

  const rl = !nonInteractive
    ? readline.createInterface({ input: process.stdin, output: process.stdout })
    : null;

  try {
    console.log(`\nMock & Replay Harness v${VERSION} — Project Setup\n`);

    const detected = detectViteProject(projectDir);
    if (detected.isViteProject) {
      const configInfo = detected.viteConfigFile
        ? ` (found ${detected.viteConfigFile})`
        : " (detected vite in package.json)";
      console.log(`  Detected Vite project${configInfo}`);
    } else {
      console.log("  No Vite config detected (generating standalone sample configuration).");
    }

    let mode = typeof flags.mode === "string" ? flags.mode : "auto";
    let fixturesDir = typeof flags["fixtures-dir"] === "string" ? flags["fixtures-dir"] : "./fixtures";

    if (rl) {
      const modeAnswer = (
        await rl.question(`  Default mode (auto / record / replay / passthrough) [${mode}]: `)
      ).trim();
      if (modeAnswer) mode = modeAnswer;

      const dirAnswer = (await rl.question(`  Fixtures directory [${fixturesDir}]: `)).trim();
      if (dirAnswer) fixturesDir = dirAnswer;
    }

    if (!VALID_MODES.includes(mode)) {
      console.error(
        `[Mock & Replay Harness] Invalid mode "${mode}". Valid modes: ${VALID_MODES.join(", ")}.`
      );
      process.exitCode = 1;
      return;
    }

    // 1. Ensure fixtures directory exists
    const resolvedFixturesDir = path.resolve(projectDir, fixturesDir);
    if (!fs.existsSync(resolvedFixturesDir)) {
      fs.mkdirSync(resolvedFixturesDir, { recursive: true });
      console.log(`  Created fixtures directory: ${fixturesDir}`);
    } else {
      console.log(`  Using existing fixtures directory: ${fixturesDir}`);
    }

    // 2. Create starter fixture file only if absent (or permitted)
    const starterFixturePath = path.join(resolvedFixturesDir, "mock-replay-session.json");
    let writeStarter = !fs.existsSync(starterFixturePath);
    if (!writeStarter) {
      if (force) {
        writeStarter = true;
      } else if (rl) {
        writeStarter = await askConfirm(
          rl,
          `  Fixture file ${path.relative(projectDir, starterFixturePath)} already exists. Overwrite?`
        );
      } else {
        console.log(
          `  Skipped existing fixture file (use --force to overwrite): ${path.relative(projectDir, starterFixturePath)}`
        );
      }
    }

    if (writeStarter) {
      const sampleFixture = createSeedFixture(
        { method: "GET", url: "/api/health" },
        { status: 200, responseBody: { status: "ok", harness: "mock-replay-harness" } }
      );
      const store = new FixtureStore(starterFixturePath);
      store.clear();
      store.save(sampleFixture);
      console.log(`  Created starter fixture: ${path.relative(projectDir, starterFixturePath)}`);
    }

    // 3. Create sample config file (`mock-replay.config.js`) without overwriting unless permitted
    const sampleConfigPath = path.join(projectDir, "mock-replay.config.js");
    let writeSampleConfig = !fs.existsSync(sampleConfigPath);
    if (!writeSampleConfig) {
      if (force) {
        writeSampleConfig = true;
      } else if (rl) {
        writeSampleConfig = await askConfirm(
          rl,
          "  mock-replay.config.js already exists. Overwrite?"
        );
      } else {
        console.log("  Skipped existing mock-replay.config.js (use --force to overwrite).");
      }
    }

    if (writeSampleConfig) {
      fs.writeFileSync(sampleConfigPath, generateSampleConfigContent(mode, fixturesDir), "utf-8");
      console.log("  Created sample config: mock-replay.config.js");
    }

    // 4. If Vite project has NO vite.config.*, create one cleanly; never overwrite an existing one silently!
    if (detected.isViteProject && !detected.viteConfigFile) {
      const vitePath = path.join(projectDir, "vite.config.js");
      fs.writeFileSync(vitePath, generateViteConfigContent(mode, fixturesDir), "utf-8");
      console.log("  Created Vite config: vite.config.js");
    }

    // 5. Print clear next steps
    console.log("\nNext steps:\n");
    if (detected.viteConfigFile) {
      console.log(`  1. Add mockReplay() to your existing ${detected.viteConfigFile}:`);
      console.log("");
      console.log(`     import { mockReplay } from 'mock-replay-harness';`);
      console.log("");
      console.log(`     export default defineConfig({`);
      console.log(`       plugins: [`);
      console.log(`         mockReplay({`);
      console.log(`           mode: '${mode}',`);
      console.log(`           fixturesDir: '${fixturesDir}',`);
      console.log(`         }),`);
      console.log(`       ],`);
      console.log(`     });`);
      console.log("");
    } else {
      console.log("  1. Review the generated configuration in vite.config.js / mock-replay.config.js.");
    }
    console.log("  2. Start your dev server:");
    console.log("     npm run dev");
    console.log("  3. Switch modes anytime via environment variable:");
    console.log("     MOCK_REPLAY_MODE=record npm run dev");
    console.log("     MOCK_REPLAY_MODE=replay npm run dev");
    console.log("     MOCK_REPLAY_MODE=passthrough npm run dev");
    console.log("  4. Inspect or validate recorded fixtures:");
    console.log(`     npx mock-replay-harness inspect ${path.join(fixturesDir, "mock-replay-session.json")}`);
    console.log("");
  } finally {
    if (rl) {
      rl.close();
    }
  }
}

async function run() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "--version" || command === "-v") {
    console.log(`Mock & Replay Harness v${VERSION}`);
    return;
  }

  if (command === "init") {
    await runInit(args.slice(1));
    return;
  }

  if (command === "seed") {
    const { positional, flags } = parseFlags(args.slice(1));
    const method = positional[0];
    const url = positional[1];

    if (!method || !url) {
      console.error("[Mock & Replay Harness] Usage: mock-replay-harness seed <METHOD> <URL> [options]");
      process.exitCode = 1;
      return;
    }

    const targetFile = path.resolve(process.cwd(), flags.file || DEFAULT_FIXTURE_FILE);
    const status = flags.status !== undefined ? Number(flags.status) : 200;
    const responseBody = parseJsonOrFile(flags.body);
    const requestBody = parseJsonOrFile(flags["req-body"]);
    const scenario = typeof flags.scenario === "string" ? flags.scenario : undefined;

    const entry = createSeedFixture(
      {
        method,
        url,
        headers: requestBody !== null ? { "content-type": "application/json" } : {},
        body: requestBody
      },
      {
        status,
        responseBody,
        scenario
      }
    );

    const store = new FixtureStore(targetFile);
    store.save(entry, { append: Boolean(flags.append) });

    const scenarioLabel = entry.scenario ? ` [scenario: ${entry.scenario}]` : "";
    console.log(
      `[Mock & Replay Harness] Seeded [${entry.response.status}] ${entry.request.method} ${entry.request.url}${scenarioLabel} -> ${targetFile}`
    );
    return;
  }

  if (command === "import-openapi") {
    const { positional, flags } = parseFlags(args.slice(1));
    const specInput = positional[0];

    if (!specInput) {
      console.error(
        "[Mock & Replay Harness] Usage: mock-replay-harness import-openapi <spec.json> [options]"
      );
      process.exitCode = 1;
      return;
    }

    const specPath = path.resolve(process.cwd(), specInput);
    if (!fs.existsSync(specPath)) {
      console.error(`[Mock & Replay Harness] OpenAPI file not found: ${specPath}`);
      process.exitCode = 1;
      return;
    }

    try {
      const spec = JSON.parse(fs.readFileSync(specPath, "utf-8"));
      const generated = generateFixturesFromOpenApi(spec, {
        scenario: typeof flags.scenario === "string" ? flags.scenario : undefined,
        includeErrors: !flags["no-errors"]
      });

      const targetFile = path.resolve(process.cwd(), flags.file || DEFAULT_FIXTURE_FILE);
      const store = new FixtureStore(targetFile);
      for (const entry of generated) {
        store.save(entry);
      }

      console.log(
        `[Mock & Replay Harness] Imported ${generated.length} fixture(s) from ${specPath} -> ${targetFile} (total: ${store.count()})`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Mock & Replay Harness] OpenAPI import failed: ${message}`);
      process.exitCode = 1;
    }
    return;
  }

  const targetFile = path.resolve(process.cwd(), args[1] || DEFAULT_FIXTURE_FILE);

  if (command === "inspect") {
    if (!fs.existsSync(targetFile)) {
      console.log(`[Mock & Replay Harness] No fixture file found at ${targetFile}`);
      return;
    }
    const store = new FixtureStore(targetFile);
    const entries = store.entries;
    const realtimeSessions = store.realtimeSessions;
    console.log(
      `Mock & Replay Harness — ${entries.length} HTTP fixture(s), ${realtimeSessions.length} real-time session(s) in ${targetFile}\n`
    );
    if (entries.length === 0 && realtimeSessions.length === 0) {
      console.log("  (empty)");
      return;
    }
    for (const [index, entry] of entries.entries()) {
      const protoLabel = entry.protocol && entry.protocol !== "rest" ? ` [${entry.protocol.toUpperCase()}]` : "";
      const duration = typeof entry.durationMs === "number" ? ` (${entry.durationMs}ms)` : "";
      const seqLabel = typeof entry.sequenceIndex === "number" ? ` [seq #${entry.sequenceIndex}]` : "";
      const sessionLabel = entry.sessionId ? ` [session: ${entry.sessionId}]` : "";
      const scenarioLabel = entry.scenario ? ` [scenario: ${entry.scenario}]` : "";
      const seededLabel = entry.seeded ? " [seeded]" : "";
      console.log(
        `  ${index + 1}. [${entry.response.status}]${protoLabel} ${entry.request.method} ${entry.request.url}${seqLabel}${sessionLabel}${scenarioLabel}${seededLabel}${duration}`
      );
      console.log(`     Signature: ${entry.signature}`);
    }
    if (realtimeSessions.length > 0) {
      console.log("\nReal-Time Sessions:\n");
      for (const [index, session] of realtimeSessions.entries()) {
        const kindTag = (session.kind || "websocket").toUpperCase();
        const evCount = Array.isArray(session.events) ? session.events.length : 0;
        const duration = typeof session.durationMs === "number" ? ` (${session.durationMs}ms)` : "";
        console.log(
          `  ${index + 1}. [${kindTag}] ${session.url} — ${evCount} event(s)${duration}`
        );
        console.log(`     Signature: ${session.signature}`);
      }
    }
    return;
  }

  if (command === "stats") {
    if (!fs.existsSync(targetFile)) {
      console.log(`[Mock & Replay Harness] No fixture file found at ${targetFile}`);
      return;
    }
    const store = new FixtureStore(targetFile);
    const entries = store.entries;
    const realtimeSessions = store.realtimeSessions;
    const byMethod = {};
    const byStatus = {};
    const byProtocol = {};
    const uniqueSignatures = new Set();
    const sessions = new Set();
    const scenarios = new Set();
    let seededCount = 0;

    for (const entry of entries) {
      byMethod[entry.request.method] = (byMethod[entry.request.method] || 0) + 1;
      const statusKey = String(entry.response.status);
      byStatus[statusKey] = (byStatus[statusKey] || 0) + 1;
      const proto = entry.protocol || "rest";
      byProtocol[proto] = (byProtocol[proto] || 0) + 1;
      uniqueSignatures.add(entry.signature);
      sessions.add(entry.sessionId || "default");
      scenarios.add(entry.scenario || "default");
      if (entry.seeded) seededCount += 1;
    }

    const byRealtimeKind = {};
    let realtimeEvents = 0;
    for (const rt of realtimeSessions) {
      const k = rt.kind || "websocket";
      byRealtimeKind[k] = (byRealtimeKind[k] || 0) + 1;
      realtimeEvents += Array.isArray(rt.events) ? rt.events.length : 0;
    }

    const sizeBytes = fs.statSync(targetFile).size;
    console.log(`Mock & Replay Harness — Fixture Statistics`);
    console.log(`  File:     ${targetFile}`);
    console.log(`  Size:     ${sizeBytes} bytes`);
    console.log(`  Fixtures: ${entries.length}`);
    console.log(`  Unique:   ${uniqueSignatures.size}`);
    console.log(`  Sessions: ${sessions.size}`);
    console.log(`  Scenarios: ${scenarios.size}`);
    console.log(`  Seeded:   ${seededCount}`);
    console.log(`  Protocols: ${JSON.stringify(byProtocol)}`);
    console.log(`  Methods:  ${JSON.stringify(byMethod)}`);
    console.log(`  Statuses: ${JSON.stringify(byStatus)}`);
    if (realtimeSessions.length > 0) {
      console.log(`  Real-Time: ${realtimeSessions.length} session(s), ${realtimeEvents} event(s) ${JSON.stringify(byRealtimeKind)}`);
    }
    return;
  }

  if (command === "validate") {
    if (!fs.existsSync(targetFile)) {
      console.error(`[Mock & Replay Harness] File not found: ${targetFile}`);
      process.exitCode = 1;
      return;
    }
    try {
      const store = new FixtureStore(targetFile);
      for (const [index, entry] of store.entries.entries()) {
        if (!entry.signature || !entry.request || !entry.response) {
          throw new Error(`Invalid fixture at index ${index}: missing required fields.`);
        }
        if (entry.sequenceIndex !== undefined && typeof entry.sequenceIndex !== "number") {
          throw new Error(`Invalid fixture at index ${index}: sequenceIndex must be a number.`);
        }
      }
      for (const [index, rt] of store.realtimeSessions.entries()) {
        if (!rt.signature || !rt.kind || !rt.url || !Array.isArray(rt.events)) {
          throw new Error(`Invalid real-time session at index ${index}: missing required fields.`);
        }
      }
      const rtSuffix =
        store.countRealtime() > 0 ? `, ${store.countRealtime()} real-time session(s)` : "";
      console.log(
        `[Mock & Replay Harness] Valid fixture file (${store.count()} entries${rtSuffix}): ${targetFile}`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Mock & Replay Harness] Validation failed: ${message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === "clear") {
    const store = new FixtureStore(targetFile);
    store.clear();
    console.log(`[Mock & Replay Harness] Cleared all fixtures in ${targetFile}`);
    return;
  }

  console.error(`[Mock & Replay Harness] Unknown command: "${command}"`);
  printHelp();
  process.exitCode = 1;
}

run().catch((err) => {
  console.error(`[Mock & Replay Harness] Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
