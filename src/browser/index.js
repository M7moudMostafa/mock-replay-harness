import { MockReplayEngine } from "../core/engine.js";
import { installFetchHarness } from "./fetch.js";
import { installXHRHarness } from "./xhr.js";

/**
 * Installs Mock & Replay Harness interceptors for both Fetch and XMLHttpRequest.
 */
export function installHarness(options = {}) {
  const engine =
    options instanceof MockReplayEngine ? options : new MockReplayEngine(options);
  const cleanups = [];

  const shouldInstallFetch = options.interceptFetch ?? true;
  const shouldInstallXHR = options.interceptXHR ?? true;

  const target = typeof window !== "undefined" ? window : globalThis;

  if (shouldInstallFetch && typeof target.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (shouldInstallXHR && typeof target.XMLHttpRequest === "function") {
    cleanups.push(installXHRHarness(engine));
  }

  let uninstalled = false;

  return {
    engine,
    uninstall() {
      if (uninstalled) return;
      uninstalled = true;
      for (const fn of cleanups) {
        fn();
      }
    },
    getMode: () => engine.getMode(),
    setMode: (mode) => engine.setMode(mode),
    getFixtures: (opts) => engine.getFixtures(opts),
    getFixtureSequence: (sig, opts) => engine.getFixtureSequence(sig, opts),
    loadFixtures: (fixtures) => engine.loadFixtures(fixtures),
    clearFixtures: () => engine.clearFixtures(),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats(),
    // v2 stateful replay & sequencing controls
    createSession: (sessionId, opts) => engine.createSession(sessionId, opts),
    getSession: (sessionId) => engine.getSession(sessionId),
    getActiveSession: () => engine.getActiveSession(),
    getActiveSessionId: () => engine.getActiveSessionId(),
    setActiveSession: (sessionId) => engine.setActiveSession(sessionId),
    getScenario: () => engine.getScenario(),
    setScenario: (scenario) => engine.setScenario(scenario),
    listScenarios: () => engine.listScenarios(),
    listSessions: () => engine.listSessions(),
    resetSession: (sessionId) => engine.resetSession(sessionId),
    resetSequence: (signature, sessionId) => engine.resetSequence(signature, sessionId),
    resetAllSessions: () => engine.resetAllSessions(),
    deleteSession: (sessionId) => engine.deleteSession(sessionId),
    getSessionHistory: (sessionId) => engine.getSessionHistory(sessionId)
  };
}

export { installFetchHarness } from "./fetch.js";
export { installXHRHarness } from "./xhr.js";

// Re-export browser-safe core utilities
export { MockReplayEngine } from "../core/engine.js";
export {
  buildRequestSignature,
  createRequestMatcher,
  normalizeRequest,
  normalizeUrl,
  shouldInterceptUrl
} from "../core/matcher.js";
export {
  DEFAULT_REDACT_KEYS,
  DEFAULT_SENSITIVE_FIELDS,
  DEFAULT_SENSITIVE_HEADERS,
  REDACTED_PLACEHOLDER,
  createSanitizer,
  normalizeHeaders,
  sanitizeValue
} from "../core/sanitizer.js";
export { scrubObject } from "../core/scrubber.js";
export {
  MockReplayConfigError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError
} from "../core/types.js";
export { normalizeConfig } from "../core/config.js";
