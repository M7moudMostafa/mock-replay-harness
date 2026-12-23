#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { VALID_MODES } from "./core/config.js";
import { MockReplayEngine } from "./core/engine.js";
import { createSeedFixture, generateFixturesFromOpenApi } from "./core/seeder.js";
import { FixtureStore, resolveFixtureFilePath } from "./core/store.js";
import type { MockReplayMode, OpenApiSpec } from "./core/types.js";
import { startDevToolsStudio, type DevToolsStudioHandle } from "./devtools/server.js";

const DEFAULT_FIXTURE_FILE = "fixtures/mock-replay-session.json";

const VITE_CONFIG_CANDIDATES = [
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.cjs"
];

export interface ParsedCliFlags {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export interface DetectedViteProject {
  isViteProject: boolean;
  viteConfigFile: string | null;
  hasViteDependency: boolean;
  packageName: string | null;
}

export interface CliPromptAdapter {
  question(prompt: string): Promise<string>;
  close(): void;
}

export interface CliRuntimeIO {
  cwd?: string;
  isTTY?: boolean;
  log?: (message: string) => void;
  error?: (message: string) => void;
  createPrompt?: () => CliPromptAdapter;
  onStudioReady?: (handle: DevToolsStudioHandle) => void | Promise<void>;
}

export function readPackageVersion(baseDir = path.dirname(fileURLToPath(import.meta.url))): string {
  const candidates = [
    path.resolve(baseDir, "../package.json"),
    path.resolve(baseDir, "../../package.json")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf-8")) as { version?: string };
      if (typeof parsed.version === "string") {
        return parsed.version;
      }
    }
  }
  return "0.0.0";
}

export const VERSION = readPackageVersion();

function formatHelp(): string {
  return `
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
  studio [options]                Launch standalone DevTools Studio server (HTTP + SSE)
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

Studio options:
  --file, -f <fixture-file>       Fixture file to load (default: ${DEFAULT_FIXTURE_FILE})
  --fixtures-dir <dir>            Optional fixtures directory
  --port <port>                   Local port to listen on (default: 4310)
  --host <host>                   Bind host (default: 127.0.0.1)
  --mode <mode>                   Engine mode (default: replay)
  --token <token>                 Explicit DevTools auth token (default: auto-generated)
  --allow-save                    Allow Studio to permanently save overrides to recordings

Default fixture file: ${DEFAULT_FIXTURE_FILE}
`.trim();
}

export function parseJsonOrFile(value: string | boolean | undefined, cwd = process.cwd()): unknown {
  if (typeof value !== "string") return null;
  const resolved = path.resolve(cwd, value);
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

export function parseFlags(args: readonly string[]): ParsedCliFlags {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const booleanFlags = new Set(["append", "no-errors", "yes", "force", "allow-save"]);
  const shortMap: Record<string, string> = { f: "file", b: "body", s: "status", y: "yes" };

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

export function detectViteProject(projectDir: string): DetectedViteProject {
  let viteConfigFile: string | null = null;
  for (const candidate of VITE_CONFIG_CANDIDATES) {
    const fullPath = path.join(projectDir, candidate);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      viteConfigFile = candidate;
      break;
    }
  }

  let hasViteDependency = false;
  let packageName: string | null = null;
  const pkgPath = path.join(projectDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
        name?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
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

function generateSampleConfigContent(mode: string, fixturesDir: string): string {
  return `// Mock & Replay Harness configuration
// Import and pass this into mockReplay() inside vite.config.ts or installHarness().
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

function generateViteConfigContent(mode: string, fixturesDir: string): string {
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

async function askConfirm(rl: CliPromptAdapter, question: string): Promise<boolean> {
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

async function runInit(
  args: readonly string[],
  io: Required<Omit<CliRuntimeIO, "onStudioReady">>
): Promise<number> {
  const { flags } = parseFlags(args);
  const projectDir = path.resolve(io.cwd, typeof flags.dir === "string" ? flags.dir : ".");
  const nonInteractive = Boolean(flags.yes || !io.isTTY);
  const force = Boolean(flags.force);

  const rl = !nonInteractive ? io.createPrompt() : null;

  try {
    io.log(`\nMock & Replay Harness v${VERSION} — Project Setup\n`);

    const detected = detectViteProject(projectDir);
    if (detected.isViteProject) {
      const configInfo = detected.viteConfigFile
        ? ` (found ${detected.viteConfigFile})`
        : " (detected vite in package.json)";
      io.log(`  Detected Vite project${configInfo}`);
    } else {
      io.log("  No Vite config detected (generating standalone sample configuration).");
    }

    let mode = typeof flags.mode === "string" ? flags.mode : "auto";
    let fixturesDir =
      typeof flags["fixtures-dir"] === "string" ? flags["fixtures-dir"] : "./fixtures";

    if (rl) {
      const modeAnswer = (
        await rl.question(`  Default mode (auto / record / replay / passthrough) [${mode}]: `)
      ).trim();
      if (modeAnswer) mode = modeAnswer;

      const dirAnswer = (await rl.question(`  Fixtures directory [${fixturesDir}]: `)).trim();
      if (dirAnswer) fixturesDir = dirAnswer;
    }

    if (!VALID_MODES.includes(mode as MockReplayMode)) {
      io.error(
        `[Mock & Replay Harness] Invalid mode "${mode}". Valid modes: ${VALID_MODES.join(", ")}.`
      );
      return 1;
    }

    // 1. Ensure fixtures directory exists
    const resolvedFixturesDir = path.resolve(projectDir, fixturesDir);
    if (!fs.existsSync(resolvedFixturesDir)) {
      fs.mkdirSync(resolvedFixturesDir, { recursive: true });
      io.log(`  Created fixtures directory: ${fixturesDir}`);
    } else {
      io.log(`  Using existing fixtures directory: ${fixturesDir}`);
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
        io.log(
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
      io.log(`  Created starter fixture: ${path.relative(projectDir, starterFixturePath)}`);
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
        io.log("  Skipped existing mock-replay.config.js (use --force to overwrite).");
      }
    }

    if (writeSampleConfig) {
      fs.writeFileSync(sampleConfigPath, generateSampleConfigContent(mode, fixturesDir), "utf-8");
      io.log("  Created sample config: mock-replay.config.js");
    }

    // 4. If Vite project has NO vite.config.*, create one cleanly; never overwrite an existing one silently
    if (detected.isViteProject && !detected.viteConfigFile) {
      const vitePath = path.join(projectDir, "vite.config.js");
      fs.writeFileSync(vitePath, generateViteConfigContent(mode, fixturesDir), "utf-8");
      io.log("  Created Vite config: vite.config.js");
    }

    // 5. Print clear next steps
    io.log("\nNext steps:\n");
    if (detected.viteConfigFile) {
      io.log(`  1. Add mockReplay() to your existing ${detected.viteConfigFile}:`);
      io.log("");
      io.log(`     import { mockReplay } from 'mock-replay-harness';`);
      io.log("");
      io.log(`     export default defineConfig({`);
      io.log(`       plugins: [`);
      io.log(`         mockReplay({`);
      io.log(`           mode: '${mode}',`);
      io.log(`           fixturesDir: '${fixturesDir}',`);
      io.log(`         }),`);
      io.log(`       ],`);
      io.log(`     });`);
      io.log("");
    } else {
      io.log("  1. Review the generated configuration in vite.config.js / mock-replay.config.js.");
    }
    io.log("  2. Start your dev server:");
    io.log("     npm run dev");
    io.log("  3. Switch modes anytime via environment variable:");
    io.log("     MOCK_REPLAY_MODE=record npm run dev");
    io.log("     MOCK_REPLAY_MODE=replay npm run dev");
    io.log("     MOCK_REPLAY_MODE=passthrough npm run dev");
    io.log("  4. Inspect or validate recorded fixtures:");
    io.log(
      `     npx mock-replay-harness inspect ${path.join(fixturesDir, "mock-replay-session.json")}`
    );
    io.log("");
    return 0;
  } finally {
    if (rl) {
      rl.close();
    }
  }
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  runtimeIO: CliRuntimeIO = {}
): Promise<number> {
  const io: Required<Omit<CliRuntimeIO, "onStudioReady">> & Pick<CliRuntimeIO, "onStudioReady"> = {
    cwd: runtimeIO.cwd ?? process.cwd(),
    isTTY: runtimeIO.isTTY ?? Boolean(process.stdin.isTTY),
    log: runtimeIO.log ?? ((msg: string) => console.log(msg)),
    error: runtimeIO.error ?? ((msg: string) => console.error(msg)),
    createPrompt:
      runtimeIO.createPrompt ??
      (() => readline.createInterface({ input: process.stdin, output: process.stdout })),
    onStudioReady: runtimeIO.onStudioReady
  };

  try {
    const command = argv[0];

    if (!command || command === "--help" || command === "-h") {
      io.log(formatHelp());
      return 0;
    }

    if (command === "--version" || command === "-v") {
      io.log(`Mock & Replay Harness v${VERSION}`);
      return 0;
    }

    if (command === "init") {
      return await runInit(argv.slice(1), io);
    }

    if (command === "studio") {
      const { flags } = parseFlags(argv.slice(1));
      const host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
      const port = typeof flags.port === "string" ? Number(flags.port) : 4310;
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        io.error(`[Mock & Replay Harness] Invalid port "${String(flags.port)}".`);
        return 1;
      }

      const mode = (typeof flags.mode === "string" ? flags.mode : "replay") as MockReplayMode;
      if (!VALID_MODES.includes(mode)) {
        io.error(
          `[Mock & Replay Harness] Invalid mode "${mode}". Valid modes: ${VALID_MODES.join(", ")}.`
        );
        return 1;
      }

      const fixturesDir =
        typeof flags["fixtures-dir"] === "string" ? flags["fixtures-dir"] : undefined;
      const fixtureFile = typeof flags.file === "string" ? flags.file : undefined;
      const resolvedFile = resolveFixtureFilePath({ fixtureFile, fixturesDir }, io.cwd);
      const store = new FixtureStore(resolvedFile, {
        fixturesDir: fixturesDir ? path.resolve(io.cwd, fixturesDir) : undefined
      });

      const engine = new MockReplayEngine({
        mode,
        fixtures: store.entries,
        realtimeSessions: store.realtimeSessions
      });

      const handle = await startDevToolsStudio({
        engine,
        store,
        host,
        port,
        authToken: typeof flags.token === "string" ? flags.token : undefined,
        allowPersistentSaves: Boolean(flags["allow-save"]),
        appInfo: {
          name: `CLI Studio (${path.basename(resolvedFile)})`,
          url: resolvedFile,
          runtime: "node"
        }
      });

      io.log(`\nMock & Replay Harness v${VERSION} — DevTools Studio`);
      io.log(`  Studio URL:   ${handle.authorizedUrl}`);
      io.log(
        `  Fixtures:     ${resolvedFile} (${store.count()} HTTP, ${store.countRealtime()} real-time)`
      );
      io.log(`  Mode:         ${mode}`);
      io.log(
        `  Save to disk: ${flags["allow-save"] ? "enabled" : "disabled (live overrides only)"}`
      );
      io.log("  Press Ctrl+C to stop.\n");

      if (io.onStudioReady) {
        await io.onStudioReady(handle);
        await handle.close();
        return 0;
      }

      await new Promise<void>((resolve) => {
        const shutdown = () => {
          process.off("SIGINT", shutdown);
          process.off("SIGTERM", shutdown);
          void handle.close().finally(resolve);
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
      return 0;
    }

    if (command === "seed") {
      const { positional, flags } = parseFlags(argv.slice(1));
      const method = positional[0];
      const url = positional[1];

      if (!method || !url) {
        io.error(
          "[Mock & Replay Harness] Usage: mock-replay-harness seed <METHOD> <URL> [options]"
        );
        return 1;
      }

      const targetFile = path.resolve(
        io.cwd,
        typeof flags.file === "string" ? flags.file : DEFAULT_FIXTURE_FILE
      );
      const status = typeof flags.status === "string" ? Number(flags.status) : 200;
      const responseBody = parseJsonOrFile(flags.body, io.cwd);
      const requestBody = parseJsonOrFile(flags["req-body"], io.cwd);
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
      io.log(
        `[Mock & Replay Harness] Seeded [${entry.response.status}] ${entry.request.method} ${entry.request.url}${scenarioLabel} -> ${targetFile}`
      );
      return 0;
    }

    if (command === "import-openapi") {
      const { positional, flags } = parseFlags(argv.slice(1));
      const specInput = positional[0];

      if (!specInput) {
        io.error(
          "[Mock & Replay Harness] Usage: mock-replay-harness import-openapi <spec.json> [options]"
        );
        return 1;
      }

      const specPath = path.resolve(io.cwd, specInput);
      if (!fs.existsSync(specPath)) {
        io.error(`[Mock & Replay Harness] OpenAPI file not found: ${specPath}`);
        return 1;
      }

      try {
        const spec = JSON.parse(fs.readFileSync(specPath, "utf-8")) as OpenApiSpec;
        const generated = generateFixturesFromOpenApi(spec, {
          scenario: typeof flags.scenario === "string" ? flags.scenario : undefined,
          includeErrors: !flags["no-errors"]
        });

        const targetFile = path.resolve(
          io.cwd,
          typeof flags.file === "string" ? flags.file : DEFAULT_FIXTURE_FILE
        );
        const store = new FixtureStore(targetFile);
        for (const entry of generated) {
          store.save(entry);
        }

        io.log(
          `[Mock & Replay Harness] Imported ${generated.length} fixture(s) from ${specPath} -> ${targetFile} (total: ${store.count()})`
        );
        return 0;
      } catch (err) {
        io.error(`[Mock & Replay Harness] OpenAPI import failed: ${(err as Error).message}`);
        return 1;
      }
    }

    const targetFile = path.resolve(io.cwd, argv[1] || DEFAULT_FIXTURE_FILE);

    if (command === "inspect") {
      if (!fs.existsSync(targetFile)) {
        io.log(`[Mock & Replay Harness] No fixture file found at ${targetFile}`);
        return 0;
      }
      const store = new FixtureStore(targetFile);
      const entries = store.entries;
      const realtimeSessions = store.realtimeSessions;
      io.log(
        `Mock & Replay Harness — ${entries.length} HTTP fixture(s), ${realtimeSessions.length} real-time session(s) in ${targetFile}\n`
      );
      if (entries.length === 0 && realtimeSessions.length === 0) {
        io.log("  (empty)");
        return 0;
      }
      for (const [index, entry] of entries.entries()) {
        const protoLabel =
          entry.protocol && entry.protocol !== "rest" ? ` [${entry.protocol.toUpperCase()}]` : "";
        const duration = typeof entry.durationMs === "number" ? ` (${entry.durationMs}ms)` : "";
        const seqLabel =
          typeof entry.sequenceIndex === "number" ? ` [seq #${entry.sequenceIndex}]` : "";
        const sessionLabel = entry.sessionId ? ` [session: ${entry.sessionId}]` : "";
        const scenarioLabel = entry.scenario ? ` [scenario: ${entry.scenario}]` : "";
        const seededLabel = entry.seeded ? " [seeded]" : "";
        io.log(
          `  ${index + 1}. [${entry.response.status}]${protoLabel} ${entry.request.method} ${entry.request.url}${seqLabel}${sessionLabel}${scenarioLabel}${seededLabel}${duration}`
        );
        io.log(`     Signature: ${entry.signature}`);
      }
      if (realtimeSessions.length > 0) {
        io.log("\nReal-Time Sessions:\n");
        for (const [index, session] of realtimeSessions.entries()) {
          const kindTag = (session.kind || "websocket").toUpperCase();
          const evCount = Array.isArray(session.events) ? session.events.length : 0;
          const duration =
            typeof session.durationMs === "number" ? ` (${session.durationMs}ms)` : "";
          io.log(`  ${index + 1}. [${kindTag}] ${session.url} — ${evCount} event(s)${duration}`);
          io.log(`     Signature: ${session.signature}`);
        }
      }
      return 0;
    }

    if (command === "stats") {
      if (!fs.existsSync(targetFile)) {
        io.log(`[Mock & Replay Harness] No fixture file found at ${targetFile}`);
        return 0;
      }
      const store = new FixtureStore(targetFile);
      const entries = store.entries;
      const realtimeSessions = store.realtimeSessions;
      const byMethod: Record<string, number> = {};
      const byStatus: Record<string, number> = {};
      const byProtocol: Record<string, number> = {};
      const uniqueSignatures = new Set<string>();
      const sessions = new Set<string>();
      const scenarios = new Set<string>();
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

      const byRealtimeKind: Record<string, number> = {};
      let realtimeEvents = 0;
      for (const rt of realtimeSessions) {
        const k = rt.kind || "websocket";
        byRealtimeKind[k] = (byRealtimeKind[k] || 0) + 1;
        realtimeEvents += Array.isArray(rt.events) ? rt.events.length : 0;
      }

      const sizeBytes = fs.statSync(targetFile).size;
      io.log(`Mock & Replay Harness — Fixture Statistics`);
      io.log(`  File:     ${targetFile}`);
      io.log(`  Size:     ${sizeBytes} bytes`);
      io.log(`  Fixtures: ${entries.length}`);
      io.log(`  Unique:   ${uniqueSignatures.size}`);
      io.log(`  Sessions: ${sessions.size}`);
      io.log(`  Scenarios: ${scenarios.size}`);
      io.log(`  Seeded:   ${seededCount}`);
      io.log(`  Protocols: ${JSON.stringify(byProtocol)}`);
      io.log(`  Methods:  ${JSON.stringify(byMethod)}`);
      io.log(`  Statuses: ${JSON.stringify(byStatus)}`);
      if (realtimeSessions.length > 0) {
        io.log(
          `  Real-Time: ${realtimeSessions.length} session(s), ${realtimeEvents} event(s) ${JSON.stringify(byRealtimeKind)}`
        );
      }
      return 0;
    }

    if (command === "validate") {
      if (!fs.existsSync(targetFile)) {
        io.error(`[Mock & Replay Harness] File not found: ${targetFile}`);
        return 1;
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
            throw new Error(
              `Invalid real-time session at index ${index}: missing required fields.`
            );
          }
        }
        const rtSuffix =
          store.countRealtime() > 0 ? `, ${store.countRealtime()} real-time session(s)` : "";
        io.log(
          `[Mock & Replay Harness] Valid fixture file (${store.count()} entries${rtSuffix}): ${targetFile}`
        );
        return 0;
      } catch (err) {
        io.error(`[Mock & Replay Harness] Validation failed: ${(err as Error).message}`);
        return 1;
      }
    }

    if (command === "clear") {
      const store = new FixtureStore(targetFile);
      store.clear();
      io.log(`[Mock & Replay Harness] Cleared all fixtures in ${targetFile}`);
      return 0;
    }

    io.error(`[Mock & Replay Harness] Unknown command: "${command}"`);
    io.log(formatHelp());
    return 1;
  } catch (err) {
    io.error(
      `[Mock & Replay Harness] Unexpected error: ${err instanceof Error ? err.message : String(err)}`
    );
    return 1;
  }
}

export function isCliEntryPoint(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  try {
    const entryPath = fs.realpathSync(path.resolve(argv1));
    const currentPath = fs.realpathSync(fileURLToPath(moduleUrl));
    return entryPath === currentPath;
  } catch {
    return false;
  }
}

if (isCliEntryPoint(process.argv[1], import.meta.url)) {
  void runCli().then((code) => {
    process.exitCode = code;
  });
}
