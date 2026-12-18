#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  mock-replay-harness <command> [fixture-file]

Commands:
  inspect [file]   List all recorded HTTP fixtures in a fixture file
  stats [file]     Show summary statistics for a fixture file
  validate [file]  Validate a fixture file's JSON structure
  clear [file]     Remove all recorded fixtures from a fixture file
  --version, -v    Show version information
  --help, -h       Show this help message

Default fixture file: ${DEFAULT_FIXTURE_FILE}
`.trim());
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
      console.log(
        `  ${index + 1}. [${entry.response.status}] ${entry.request.method} ${entry.request.url}${seqLabel}${sessionLabel}${duration}`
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

    for (const entry of entries) {
      byMethod[entry.request.method] = (byMethod[entry.request.method] || 0) + 1;
      const statusKey = String(entry.response.status);
      byStatus[statusKey] = (byStatus[statusKey] || 0) + 1;
      uniqueSignatures.add(entry.signature);
      sessions.add(entry.sessionId || "default");
    }

    const sizeBytes = fs.statSync(targetFile).size;
    console.log(`Mock & Replay Harness — Fixture Statistics`);
    console.log(`  File:     ${targetFile}`);
    console.log(`  Size:     ${sizeBytes} bytes`);
    console.log(`  Fixtures: ${entries.length}`);
    console.log(`  Unique:   ${uniqueSignatures.size}`);
    console.log(`  Sessions: ${sessions.size}`);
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
