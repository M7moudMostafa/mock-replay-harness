/**
 * CI environment detection, safe test mode resolution, and deterministic
 * test-name hashing/slugification utilities.
 * Browser-safe: uses zero Node.js built-ins.
 */

import { resolveMode } from "../core/config.js";
import { MockReplayConfigError, type MockReplayMode } from "../core/types.js";

const CI_ENV_KEYS: readonly string[] = Object.freeze([
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "JENKINS_URL",
  "BUILDKITE",
  "TF_BUILD",
  "TRAVIS",
  "BITBUCKET_PIPELINE_UUID"
]);

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "false" && normalized !== "0";
}

/**
 * Returns true when running in a recognized CI/CD environment (GitHub Actions,
 * GitLab CI, CircleCI, Jenkins, Buildkite, Azure Pipelines, Travis, Bitbucket, or generic CI=true).
 */
export function isCIEnvironment(env?: Record<string, string | undefined>): boolean {
  const source: Record<string, string | undefined> =
    env !== undefined ? env : typeof process !== "undefined" && process.env ? process.env : {};

  for (const key of CI_ENV_KEYS) {
    if (isTruthyEnvFlag(source[key])) {
      return true;
    }
  }
  return false;
}

export interface ResolveTestModeOptions {
  mode?: MockReplayMode;
  defaultMode?: MockReplayMode;
  strict?: boolean;
  ci?: boolean;
  strictInCI?: boolean;
  disallowRecordInCI?: boolean;
  env?: Record<string, string | undefined>;
}

/**
 * Resolves the effective harness mode for automated test runs across local and CI environments:
 * - Honors explicit `mode` or `MOCK_REPLAY_MODE` / `VITE_MOCK_REPLAY_MODE`.
 * - In CI (when `strictInCI` is true, default), upgrades omitted or `"auto"` mode to `"strict"`.
 * - In CI (when `disallowRecordInCI` is true, default), rejects `"record"` mode with a clear
 *   `MockReplayConfigError` so CI pipelines never accidentally depend on live external APIs.
 */
export function resolveTestMode(options: ResolveTestModeOptions = {}): MockReplayMode {
  const inCI = options.ci !== undefined ? options.ci : isCIEnvironment(options.env);
  const strictInCI = options.strictInCI ?? true;
  const disallowRecordInCI = options.disallowRecordInCI ?? true;
  const fallbackDefault: MockReplayMode =
    options.defaultMode ?? (options.strict || (inCI && strictInCI) ? "strict" : "replay");

  const resolved = resolveMode(options.mode, fallbackDefault, options.env);

  if (inCI && disallowRecordInCI && resolved === "record") {
    throw new MockReplayConfigError(
      `Recording mode ("record") is disallowed in CI environments to guarantee deterministic offline tests. ` +
        `Record fixtures locally and commit them, or pass { disallowRecordInCI: false } to override.`,
      "mode"
    );
  }

  if (inCI && strictInCI && resolved === "auto") {
    return "strict";
  }

  return resolved;
}

/**
 * Computes a deterministic 8-character lowercase hex FNV-1a 32-bit hash for collision-free
 * per-test fixture filenames and session IDs.
 */
export function hashTestIdentifier(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Converts an arbitrary test name or file path segment into a deterministic,
 * cross-platform filesystem-safe slug.
 */
export function slugifyTestSegment(input: string, maxLength = 64): string {
  const normalized = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!normalized) {
    return "test";
  }
  const limit = Math.max(1, maxLength);
  if (normalized.length <= limit) {
    return normalized;
  }
  return normalized.slice(0, limit).replace(/-+$/g, "");
}
