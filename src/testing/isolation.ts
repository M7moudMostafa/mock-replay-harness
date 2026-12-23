/**
 * Deterministic per-test fixture path resolution and session ID isolation helpers
 * for parallel Vitest and Playwright CI/CD test execution without shared-state conflicts.
 */

import path from "node:path";
import { resolveFixtureFilePath } from "../core/store.js";
import { hashTestIdentifier, slugifyTestSegment } from "./ci.js";

let sessionCounter = 0;

export interface ResolveTestFixturePathOptions {
  fixtureFile?: string;
  fixturesDir?: string;
  testFile?: string;
  testName?: string;
  isolateFixtures?: boolean;
  rootDir?: string;
}

/**
 * Resolves a deterministic, conflict-free fixture file path for a test.
 * When `isolateFixtures` is enabled (or `testName` is provided alongside `fixturesDir`
 * without `isolateFixtures: false`), derives a stable per-test file under `fixturesDir`
 * using slugified names plus a deterministic FNV-1a hash so parallel workers never collide.
 */
export function resolveTestFixturePath(options: ResolveTestFixturePathOptions = {}): string | null {
  const rootDir = options.rootDir ?? process.cwd();

  if (options.fixtureFile) {
    return path.resolve(rootDir, options.fixtureFile);
  }

  if (!options.fixturesDir) {
    return null;
  }

  const baseDir = path.resolve(rootDir, options.fixturesDir);
  const shouldIsolate =
    options.isolateFixtures === true ||
    (options.isolateFixtures !== false && Boolean(options.testName));

  if (!shouldIsolate) {
    return resolveFixtureFilePath({ fixturesDir: options.fixturesDir }, rootDir);
  }

  const rawTestName = options.testName || "default-test";
  const rawFileSegment = options.testFile
    ? path.basename(options.testFile, path.extname(options.testFile))
    : "";

  const hashSeed = `${rawFileSegment}::${rawTestName}`;
  const shortHash = hashTestIdentifier(hashSeed);
  const testSlug = slugifyTestSegment(rawTestName, 48);

  if (rawFileSegment) {
    const fileSlug = slugifyTestSegment(rawFileSegment, 48);
    return path.join(baseDir, fileSlug, `${testSlug}-${shortHash}.json`);
  }

  return path.join(baseDir, `${testSlug}-${shortHash}.json`);
}

/**
 * Generates a unique isolated session ID for a test execution so concurrent tests
 * sharing read-only fixtures never share sequence cursors, history, or state.
 */
export function createIsolatedSessionId(testName?: string, workerId?: string | number): string {
  sessionCounter += 1;
  const slug = testName ? slugifyTestSegment(testName, 32) : "test";
  const workerPart = workerId !== undefined ? `-w${String(workerId)}` : "";
  return `mrh-${slug}${workerPart}-${sessionCounter}`;
}
