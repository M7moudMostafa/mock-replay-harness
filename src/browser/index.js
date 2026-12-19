import { MockReplayEngine } from "../core/engine.js";
import { installFetchHarness } from "./fetch.js";
import { installSSEHarness } from "./sse.js";
import { installWebSocketHarness } from "./websocket.js";
import { installXHRHarness } from "./xhr.js";

/**
 * Installs Mock & Replay Harness interceptors for Fetch, XMLHttpRequest,
 * WebSocket, and EventSource (SSE).
 */
export function installHarness(options = {}) {
  const engine =
    options instanceof MockReplayEngine ? options : new MockReplayEngine(options);
  const cleanups = [];

  const shouldInstallFetch = options.interceptFetch ?? true;
  const shouldInstallXHR = options.interceptXHR ?? true;
  const shouldInstallWebSocket =
    options.interceptWebSocket ?? engine.realtimeConfig.websocket.enabled;
  const shouldInstallSSE =
    options.interceptSSE ?? engine.realtimeConfig.sse.enabled;

  const target = typeof window !== "undefined" ? window : globalThis;

  if (shouldInstallFetch && typeof target.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (shouldInstallXHR && typeof target.XMLHttpRequest === "function") {
    cleanups.push(installXHRHarness(engine));
  }

  if (shouldInstallWebSocket && typeof target.WebSocket === "function") {
    cleanups.push(installWebSocketHarness(engine));
  }

  if (shouldInstallSSE && typeof target.EventSource === "function") {
    cleanups.push(installSSEHarness(engine));
  }

  let uninstalled = false;

  return {
    engine,
    uninstall() {
      if (uninstalled) return;
      uninstalled = true;
      engine.stopAllRealtime();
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
    getSessionHistory: (sessionId) => engine.getSessionHistory(sessionId),
    // v3 multi-protocol & diagnostics controls
    registerProtocol: (matcher) => engine.registerProtocol(matcher),
    listProtocols: () => engine.listProtocols(),
    detectProtocol: (input) => engine.detectProtocol(input),
    explainMiss: (input, opts) => engine.explainMiss(input, opts),
    // v4 real-time (WebSocket & SSE) controls
    loadRealtimeSessions: (sessions) => engine.loadRealtimeSessions(sessions),
    getRealtimeSessions: (opts) => engine.getRealtimeSessions(opts),
    clearRealtimeSessions: () => engine.clearRealtimeSessions(),
    getActiveConnections: () => engine.getActiveConnections(),
    stopAllRealtime: () => engine.stopAllRealtime(),
    resetRealtime: () => engine.resetRealtime(),
    setReplaySpeed: (speed) => engine.setReplaySpeed(speed),
    getRealtimeStats: () => engine.getRealtimeStats()
  };
}

export { installFetchHarness } from "./fetch.js";
export { installSSEHarness } from "./sse.js";
export { installWebSocketHarness } from "./websocket.js";
export { installXHRHarness } from "./xhr.js";

// Re-export browser-safe core utilities
export { MockReplayEngine } from "../core/engine.js";
export { createLogger, formatRequestLabel, formatStartupBanner } from "../core/logger.js";
export {
  buildRequestSignature,
  createRequestMatcher,
  normalizeRequest,
  normalizeUrl,
  shouldInterceptUrl
} from "../core/matcher.js";
export {
  adaptJsonRpcResponse,
  canonicalizeGraphQLQuery,
  createGraphQLProtocolMatcher,
  createJsonRpcProtocolMatcher,
  createProtocolRegistry,
  createRestProtocolMatcher,
  detectGraphQLRequest,
  detectJsonRpcRequest,
  isJsonRpcRequestObject,
  parseGraphQLDocument
} from "../core/protocols/index.js";
export {
  RealtimeScheduler,
  RealtimeSessionManager,
  buildRealtimeSignature,
  createSSEParser,
  decodeBase64ToBytes,
  deserializeWebSocketPayload,
  encodeBytesToBase64,
  formatSSEEvent,
  isBinaryPayload,
  serializeWebSocketPayload
} from "../core/realtime/index.js";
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
  MockReplayFixtureError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError
} from "../core/types.js";
export { normalizeConfig, resolveMode } from "../core/config.js";
