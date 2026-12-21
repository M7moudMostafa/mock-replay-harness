import { installFetchHarness } from "../browser/fetch.js";
import { installSSEHarness } from "../browser/sse.js";
import { installWebSocketHarness } from "../browser/websocket.js";
import { resolveMode } from "../core/config.js";
import {
  MockReplayEngine,
  type FindMatchOptions,
  type GetFixturesOptions
} from "../core/engine.js";
import type { RealtimeFilterOptions } from "../core/realtime/manager.js";
import type { ReplaySessionOptions } from "../core/session.js";
import { FixtureStore, resolveFixtureFilePath } from "../core/store.js";
import type {
  CustomProtocolMatcher,
  DetectedProtocolMatch,
  EngineStats,
  FixtureEntry,
  FixtureFileSchema,
  MissDiagnostics,
  MockReplayMode,
  ProtocolMatcher,
  ProtocolName,
  RealtimeConnectionHandle,
  RealtimeSessionRecord,
  RealtimeSessionsInput,
  RealtimeStats,
  ReplaySessionHandle,
  RequestInput,
  ServerHarnessOptions,
  SessionHistoryEntry
} from "../core/types.js";

export interface ServerHarnessController {
  readonly engine: MockReplayEngine;
  readonly store: FixtureStore | null;
  uninstall(): void;
  reloadFixtures(): FixtureEntry[];
  getMode(): MockReplayMode;
  setMode(mode: MockReplayMode): void;
  getScenario(): string;
  setScenario(scenario: string): void;
  listScenarios(): string[];
  getFixtures(opts?: GetFixturesOptions): FixtureEntry[];
  hasFixture(input: RequestInput, opts?: FindMatchOptions): boolean;
  exportFixtures(): FixtureFileSchema;
  getStats(): EngineStats;
  resetStats(): void;
  createSession(sessionId?: string, opts?: ReplaySessionOptions): ReplaySessionHandle;
  getSession(sessionId?: string): ReplaySessionHandle | null;
  getActiveSession(): ReplaySessionHandle;
  getActiveSessionId(): string;
  setActiveSession(sessionId: string): ReplaySessionHandle;
  resetSession(sessionId?: string): boolean;
  resetSequence(signature?: string, sessionId?: string): boolean;
  getSessionHistory(sessionId?: string): SessionHistoryEntry[];
  // v3 multi-protocol & diagnostics
  registerProtocol(matcher: CustomProtocolMatcher): ProtocolMatcher;
  listProtocols(): ProtocolName[];
  detectProtocol(input: RequestInput): DetectedProtocolMatch;
  explainMiss(input: RequestInput, opts?: FindMatchOptions): MissDiagnostics;
  // v4 real-time controls
  loadRealtimeSessions(sessions?: RealtimeSessionsInput | null): void;
  getRealtimeSessions(opts?: RealtimeFilterOptions): RealtimeSessionRecord[];
  clearRealtimeSessions(): void;
  getActiveConnections(): RealtimeConnectionHandle[];
  stopAllRealtime(): void;
  resetRealtime(): void;
  setReplaySpeed(speed: number): void;
  getRealtimeStats(): RealtimeStats;
}

/**
 * Installs a Node.js server-side harness backed by FixtureStore.
 * Supports REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE (when globals are present).
 * Ideal for Next.js App Router (`instrumentation.ts`), SSR, and Node integration tests.
 */
export function installServerHarness(
  options: ServerHarnessOptions = {}
): ServerHarnessController {
  const {
    fixtureFile,
    fixturesDir,
    onRecord: userOnRecord,
    interceptWebSocket,
    interceptSSE,
    ...engineOptions
  } = options;

  const hasDiskStore = Boolean(fixtureFile || fixturesDir);
  const resolvedPath = hasDiskStore
    ? resolveFixtureFilePath({ fixtureFile, fixturesDir }, process.cwd())
    : null;
  const store = resolvedPath
    ? new FixtureStore(resolvedPath, {
        fixturesDir: fixturesDir || undefined
      })
    : null;

  const mode = resolveMode(engineOptions.mode, "replay");
  const envScenario = process.env.MOCK_REPLAY_SCENARIO;

  const initialFixtures =
    engineOptions.fixtures !== undefined
      ? engineOptions.fixtures
      : store
        ? store.entries
        : [];

  const initialRealtimeSessions =
    engineOptions.realtimeSessions !== undefined
      ? engineOptions.realtimeSessions
      : store
        ? store.realtimeSessions
        : [];

  const userRealtimeOnRecord =
    engineOptions.realtime && typeof engineOptions.realtime === "object"
      ? engineOptions.realtime.onRecord
      : undefined;

  const realtimeOption =
    typeof engineOptions.realtime === "boolean"
      ? engineOptions.realtime
      : {
          ...(engineOptions.realtime || {}),
          onRecord: async (session: RealtimeSessionRecord) => {
            if (store) {
              store.saveRealtimeSession(session);
            }
            if (userRealtimeOnRecord) {
              await userRealtimeOnRecord(session);
            }
          }
        };

  const engine = new MockReplayEngine({
    ...engineOptions,
    mode,
    ...(envScenario && !engineOptions.scenario && !engineOptions.stateful?.scenario
      ? { scenario: envScenario }
      : {}),
    fixtures: initialFixtures,
    realtimeSessions: initialRealtimeSessions,
    realtime: realtimeOption,
    onRecord: async (entry: FixtureEntry) => {
      if (store) {
        store.save(entry);
      }
      if (userOnRecord) {
        await userOnRecord(entry);
      }
    }
  });

  const cleanups: Array<() => void> = [installFetchHarness(engine)];

  if (
    (interceptWebSocket ?? false) &&
    engine.realtimeConfig.websocket.enabled &&
    typeof globalThis.WebSocket === "function"
  ) {
    cleanups.push(installWebSocketHarness(engine));
  }

  if (
    (interceptSSE ?? false) &&
    engine.realtimeConfig.sse.enabled &&
    typeof globalThis.EventSource === "function"
  ) {
    cleanups.push(installSSEHarness(engine));
  }

  let uninstalled = false;

  return {
    engine,
    store,
    uninstall(): void {
      if (uninstalled) return;
      uninstalled = true;
      engine.stopAllRealtime();
      for (const fn of cleanups) {
        fn();
      }
    },
    reloadFixtures(): FixtureEntry[] {
      if (!store) return [];
      const entries = store.reload();
      engine.clearFixtures();
      engine.loadFixtures(entries);
      engine.clearRealtimeSessions();
      engine.loadRealtimeSessions(store.realtimeSessions);
      return entries;
    },
    getMode: () => engine.getMode(),
    setMode: (m) => engine.setMode(m),
    getScenario: () => engine.getScenario(),
    setScenario: (scenario) => engine.setScenario(scenario),
    listScenarios: () => engine.listScenarios(),
    getFixtures: (opts) => engine.getFixtures(opts),
    hasFixture: (input, opts) => engine.hasFixture(input, opts),
    exportFixtures: () => engine.exportFixtures(),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats(),
    createSession: (sessionId, opts) => engine.createSession(sessionId, opts),
    getSession: (sessionId) => engine.getSession(sessionId),
    getActiveSession: () => engine.getActiveSession(),
    getActiveSessionId: () => engine.getActiveSessionId(),
    setActiveSession: (sessionId) => engine.setActiveSession(sessionId),
    resetSession: (sessionId) => engine.resetSession(sessionId),
    resetSequence: (signature, sessionId) => engine.resetSequence(signature, sessionId),
    getSessionHistory: (sessionId) => engine.getSessionHistory(sessionId),
    // v3 multi-protocol & diagnostics
    registerProtocol: (matcher) => engine.registerProtocol(matcher),
    listProtocols: () => engine.listProtocols(),
    detectProtocol: (input) => engine.detectProtocol(input),
    explainMiss: (input, opts) => engine.explainMiss(input, opts),
    // v4 real-time controls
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
