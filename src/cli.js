#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSeedFixture, generateFixturesFromOpenApi } from "./core/seeder.js";
import { FixtureStore } from "./core/store.js";

const DEFAULT_FIXTURE_FILE = "fixtures/mock-replay-session.json";
const PACKAGE_JSON_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../package.json"
);
const VERSION = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf-8")).version;

function printHelp() {
  console.log(`
Mock & Replay Harness v${VERSION}

Usage:
  mock-replay-harness <command> [options]

Commands:
  inspect [file]                  List all recorded/seeded HTTP fixtures in a fixture file
  stats [file]                    Show summary statistics for a fixture file
  validate [file]                 Validate a fixture file's JSON structure
  clear [file]                    Remove all recorded fixtures from a fixture file
  seed <METHOD> <URL> [options]   Seed a fixture from a sample JSON file or inline JSON
  import-openapi <spec> [options] Generate seeded fixtures from an OpenAPI/Swagger JSON file
  --version, -v                   Show version information
  --help, -h                      Show this help message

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

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "--append" || token === "--no-errors") {
      flags[token.slice(2)] = true;
      continue;
    }
    if (token.startsWith("--")) {
      const key = token.slice(2);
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
      const shortMap = { f: "file", b: "body", s: "status" };
      const key = shortMap[token[1]] || token[1];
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

function run() {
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
    console.log(`Mock & Replay Harness — ${entries.length} fixture(s) in ${targetFile}\n`);
    if (entries.length === 0) {
      console.log("  (empty)");
      return;
    }
    for (const [index, entry] of entries.entries()) {
      const duration = typeof entry.durationMs === "number" ? ` (${entry.durationMs}ms)` : "";
      const seqLabel = typeof entry.sequenceIndex === "number" ? ` [seq #${entry.sequenceIndex}]` : "";
      const sessionLabel = entry.sessionId ? ` [session: ${entry.sessionId}]` : "";
      const scenarioLabel = entry.scenario ? ` [scenario: ${entry.scenario}]` : "";
      const seededLabel = entry.seeded ? " [seeded]" : "";
      console.log(
        `  ${index + 1}. [${entry.response.status}] ${entry.request.method} ${entry.request.url}${seqLabel}${sessionLabel}${scenarioLabel}${seededLabel}${duration}`
      );
      console.log(`     Signature: ${entry.signature}`);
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
    const byMethod = {};
    const byStatus = {};
    const uniqueSignatures = new Set();
    const sessions = new Set();
    const scenarios = new Set();
    let seededCount = 0;

    for (const entry of entries) {
      byMethod[entry.request.method] = (byMethod[entry.request.method] || 0) + 1;
      const statusKey = String(entry.response.status);
      byStatus[statusKey] = (byStatus[statusKey] || 0) + 1;
      uniqueSignatures.add(entry.signature);
      sessions.add(entry.sessionId || "default");
      scenarios.add(entry.scenario || "default");
      if (entry.seeded) seededCount += 1;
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
    console.log(`  Methods:  ${JSON.stringify(byMethod)}`);
    console.log(`  Statuses: ${JSON.stringify(byStatus)}`);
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
      console.log(
        `[Mock & Replay Harness] Valid fixture file (${store.count()} entries): ${targetFile}`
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

run();
