import { MockReplayEngine } from "../core/engine.js";
import type {
  FixtureEntry,
  FixtureFileSchema,
  HarnessMode,
  HarnessOptions,
  HarnessStats
} from "../core/types.js";
import { installFetchHarness } from "./fetch.js";
import { installXHRHarness } from "./xhr.js";

export interface HarnessController {
  readonly engine: MockReplayEngine;
  uninstall(): void;
  getMode(): HarnessMode;
  setMode(mode: HarnessMode): void;
  getFixtures(): FixtureEntry[];
  loadFixtures(fixtures: FixtureEntry[] | FixtureFileSchema): void;
  clearFixtures(): void;
  getStats(): HarnessStats;
  resetStats(): void;
}

/**
 * Installs Mock & Replay Harness interceptors for both Fetch and XMLHttpRequest.
 */
export function installHarness(options: HarnessOptions = {}): HarnessController {
  const engine = new MockReplayEngine(options);
  const cleanups: Array<() => void> = [];

  const shouldInstallFetch = options.interceptFetch ?? true;
  const shouldInstallXHR = options.interceptXHR ?? true;

  const target = typeof window !== "undefined" ? window : globalThis;

  if (shouldInstallFetch && typeof target.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (
    shouldInstallXHR &&
    typeof (target as { XMLHttpRequest?: unknown }).XMLHttpRequest === "function"
  ) {
    cleanups.push(installXHRHarness(engine));
  }

  let uninstalled = false;

  return {
    engine,
    uninstall(): void {
      if (uninstalled) return;
      uninstalled = true;
      for (const fn of cleanups) {
        fn();
      }
    },
    getMode: () => engine.getMode(),
    setMode: (mode: HarnessMode) => engine.setMode(mode),
    getFixtures: () => engine.getFixtures(),
    loadFixtures: (fixtures) => engine.loadFixtures(fixtures),
    clearFixtures: () => engine.clearFixtures(),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats()
  };
}

export { installFetchHarness } from "./fetch.js";
export { installXHRHarness } from "./xhr.js";

// Re-export browser-safe core utilities
export { MockReplayEngine } from "../core/engine.js";
export { buildRequestSignature, normalizeUrl, shouldInterceptUrl } from "../core/matcher.js";
export {
  DEFAULT_REDACT_KEYS,
  REDACTED_PLACEHOLDER,
  normalizeHeaders,
  scrubObject
} from "../core/scrubber.js";
export { MockReplayMissError } from "../core/types.js";
export type {
  CustomMatchFn,
  FixtureEntry,
  FixtureFileSchema,
  HarnessMode,
  HarnessOptions,
  HarnessStats,
  MatchOptions,
  MatchRequestInput,
  RecordedRequest,
  RecordedResponse,
  UrlPattern
} from "../core/types.js";
