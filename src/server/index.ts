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
  AssertStrictOptions,
  ChaosScenario,
  ChaosScenarioInput,
  ChaosStats,
  CustomProtocolMatcher,
  DetectedProtocolMatch,
  EngineStats,
  FixtureEntry,
  FixtureFileSchema,
  MissDiagnostics,
  MockReplayMode,
  NetworkProfileConfig,
  NetworkProfileName,
  NormalizedNetworkProfile,
  ProtocolMatcher,
  ProtocolName,
  RealtimeConnectionHandle,
  RealtimeSessionRecord,
  RealtimeSessionsInput,
  RealtimeStats,
  ReplaySessionHandle,
  RequestInput,
  ServerHarnessOptions,
  SessionHistoryEntry,
  StrictViolation,
  UnusedFixturesOptions
} from "../core/types.js";
import { installNodeHttpHarness } from "./node-http.js";
import {
  createNodeFetchEventSourceClass,
  createNodeReplayWebSocketClass
} from "./node-realtime.js";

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
  // v4.1.2 strict mode & persistence controls
  isStrictMode(): boolean;
  getStrictViolations(): StrictViolation[];
  clearStrictViolations(): void;
  getUnusedFixtures(opts?: UnusedFixturesOptions): FixtureEntry[];
  assertStrict(opts?: AssertStrictOptions): void;
  saveFixtures(): void;
  // v4.2.0 Chaos Engineering controls
  enableChaos(): void;
  disableChaos(): void;
  isChaosEnabled(): boolean;
  setNetworkProfile(profile: NetworkProfileName | NetworkProfileConfig): NormalizedNetworkProfile;
  getNetworkProfile(): NormalizedNetworkProfile;
  addChaosScenario(input: ChaosScenarioInput): ChaosScenario;
  removeChaosScenario(idOrName: string): boolean;
  listChaosScenarios(): ChaosScenario[];
  activateChaosScenario(idOrName: string): boolean;
  deactivateChaosScenario(idOrName: string): boolean;
  setChaosSeed(seed: number | string | null): void;
  resetChaos(): void;
  getChaosStats(): ChaosStats;
}

/**
 * Installs a Node.js server-side harness backed by FixtureStore.
 * Supports REST (`fetch` and `node:http`/`node:https`), JSON-RPC 2.0, GraphQL,
 * WebSocket, and SSE directly in Node.js without requiring a browser environment.
 * Ideal for Next.js App Router (`instrumentation.ts`), SSR, and Node/CI test suites.
 */
export function installServerHarness(options: ServerHarnessOptions = {}): ServerHarnessController {
  const {
    fixtureFile,
    fixturesDir,
    onRecord: userOnRecord,
    interceptFetch = true,
    interceptNodeHttp = false,
    interceptWebSocket,
    interceptSSE,
    readOnly = false,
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
    engineOptions.fixtures !== undefined ? engineOptions.fixtures : store ? store.entries : [];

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
            if (store && !readOnly) {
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
      if (store && !readOnly) {
        store.save(entry);
      }
      if (userOnRecord) {
        await userOnRecord(entry);
      }
    }
  });

  const cleanups: Array<() => void> = [];
  const rawGlobalFetch = globalThis.fetch;

  if (interceptFetch && typeof globalThis.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (interceptNodeHttp) {
    cleanups.push(installNodeHttpHarness(engine));
  }

  if ((interceptWebSocket ?? false) && engine.realtimeConfig.websocket.enabled) {
    const hadGlobalWS = typeof globalThis.WebSocket === "function";
    if (!hadGlobalWS) {
      globalThis.WebSocket = createNodeReplayWebSocketClass();
    }
    const uninstallWs = installWebSocketHarness(engine);
    cleanups.push(() => {
      uninstallWs();
      if (!hadGlobalWS) {
        Reflect.deleteProperty(globalThis, "WebSocket");
      }
    });
  }

  if ((interceptSSE ?? false) && engine.realtimeConfig.sse.enabled) {
    const hadGlobalES = typeof globalThis.EventSource === "function";
    if (!hadGlobalES) {
      globalThis.EventSource = createNodeFetchEventSourceClass(rawGlobalFetch);
    }
    const uninstallSse = installSSEHarness(engine);
    cleanups.push(() => {
      uninstallSse();
      if (!hadGlobalES) {
        Reflect.deleteProperty(globalThis, "EventSource");
      }
    });
  }

  let uninstalled = false;

  return {
    engine,
    store,
    uninstall(): void {
      if (uninstalled) return;
      uninstalled = true;
      engine.stopAllRealtime();
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]();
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
    saveFixtures(): void {
      if (!store || readOnly) return;
      for (const entry of engine.getFixtures()) {
        store.save(entry);
      }
      for (const session of engine.getRealtimeSessions()) {
        store.saveRealtimeSession(session);
      }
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
    getRealtimeStats: () => engine.getRealtimeStats(),
    // v4.1.2 strict mode controls
    isStrictMode: () => engine.isStrictMode(),
    getStrictViolations: () => engine.getStrictViolations(),
    clearStrictViolations: () => engine.clearStrictViolations(),
    getUnusedFixtures: (opts) => engine.getUnusedFixtures(opts),
    assertStrict: (opts) => engine.assertStrict(opts),
    // v4.2.0 Chaos Engineering controls
    enableChaos: () => engine.enableChaos(),
    disableChaos: () => engine.disableChaos(),
    isChaosEnabled: () => engine.isChaosEnabled(),
    setNetworkProfile: (profile) => engine.setNetworkProfile(profile),
    getNetworkProfile: () => engine.getNetworkProfile(),
    addChaosScenario: (input) => engine.addChaosScenario(input),
    removeChaosScenario: (idOrName) => engine.removeChaosScenario(idOrName),
    listChaosScenarios: () => engine.listChaosScenarios(),
    activateChaosScenario: (idOrName) => engine.activateChaosScenario(idOrName),
    deactivateChaosScenario: (idOrName) => engine.deactivateChaosScenario(idOrName),
    setChaosSeed: (seed) => engine.setChaosSeed(seed),
    resetChaos: () => engine.resetChaos(),
    getChaosStats: () => engine.getChaosStats()
  };
}

export { installNodeHttpHarness, parseNodeHttpArgs } from "./node-http.js";
export {
  createNodeFetchEventSourceClass,
  createNodeReplayWebSocketClass,
  replayRealtimeInNode,
  type NodeRealtimeReplayOptions,
  type NodeRealtimeReplayResult
} from "./node-realtime.js";
