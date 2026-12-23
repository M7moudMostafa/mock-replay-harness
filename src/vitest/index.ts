/**
 * First-class Vitest integration for Mock & Replay Harness (`mock-replay-harness/vitest`).
 * Supports isolated unit and integration testing across HTTP, REST, JSON-RPC 2.0,
 * GraphQL, WebSocket, and SSE in both Node.js and DOM (`happy-dom`/`jsdom`) environments,
 * with zero runtime dependencies.
 */

import { getGlobalTarget } from "../browser/events.js";
import { installFetchHarness } from "../browser/fetch.js";
import { installSSEHarness } from "../browser/sse.js";
import { installWebSocketHarness } from "../browser/websocket.js";
import { installXHRHarness } from "../browser/xhr.js";
import {
  MockReplayEngine,
  type FindMatchOptions,
  type GetFixturesOptions
} from "../core/engine.js";
import type { RealtimeFilterOptions } from "../core/realtime/manager.js";
import type { ReplaySessionOptions } from "../core/session.js";
import { isPlainObject } from "../core/shared.js";
import { FixtureStore } from "../core/store.js";
import {
  MockReplayConfigError,
  type AssertStrictOptions,
  type ChaosScenario,
  type ChaosScenarioInput,
  type ChaosStats,
  type CustomProtocolMatcher,
  type DetectedProtocolMatch,
  type EngineStats,
  type FixtureEntry,
  type FixtureFileSchema,
  type FixturesInput,
  type MissDiagnostics,
  type MockReplayEngineOptions,
  type MockReplayMode,
  type NetworkProfileConfig,
  type NetworkProfileName,
  type NormalizedNetworkProfile,
  type ProtocolMatcher,
  type ProtocolName,
  type RealtimeConnectionHandle,
  type RealtimeOptions,
  type RealtimeKind,
  type RealtimeSessionRecord,
  type RealtimeSessionsInput,
  type RealtimeStats,
  type ReplaySessionHandle,
  type RequestInput,
  type SessionHistoryEntry,
  type StrictViolation,
  type UnusedFixturesOptions
} from "../core/types.js";
import { installNodeHttpHarness } from "../server/node-http.js";
import {
  createNodeFetchEventSourceClass,
  createNodeReplayWebSocketClass
} from "../server/node-realtime.js";
import {
  MockReplayAssertionError,
  assertAllFixturesUsed,
  assertNoMisses,
  assertNoStrictViolations,
  assertRealtimeReplayed,
  assertRequestCount,
  assertRequested,
  assertNotRequested,
  assertStrict,
  formatTestSummary,
  getInteractions,
  getTestSummary,
  type RequestAssertionMatcher,
  type RequestCountAssertionOptions,
  type TestHarnessSummary
} from "../testing/assertions.js";
import { isCIEnvironment, resolveTestMode } from "../testing/ci.js";
import { createIsolatedSessionId, resolveTestFixturePath } from "../testing/isolation.js";

export interface VitestTaskLike {
  name?: string;
  file?: {
    name?: string;
    filepath?: string;
  };
  result?: {
    state?: string;
  };
}

export interface VitestTestContextLike {
  task?: VitestTaskLike;
}

export interface VitestHooksLike {
  beforeEach(fn: (context?: VitestTestContextLike) => void | Promise<void>): void;
  afterEach(fn: (context?: VitestTestContextLike) => void | Promise<void>): void;
}

export interface VitestHarnessOptions extends MockReplayEngineOptions {
  testName?: string;
  testFile?: string;
  workerId?: string | number;
  isolateFixtures?: boolean;
  isolateSession?: boolean;
  interceptFetch?: boolean;
  interceptXHR?: boolean;
  interceptWebSocket?: boolean;
  interceptSSE?: boolean;
  interceptNodeHttp?: boolean;
  strictInCI?: boolean;
  disallowRecordInCI?: boolean;
  readOnly?: boolean;
  verifyOnTeardown?: boolean;
  ci?: boolean;
  env?: Record<string, string | undefined>;
  rootDir?: string;
}

export interface SetupMockReplayOptions extends VitestHarnessOptions {
  hooks?: VitestHooksLike;
}

export interface VitestTeardownOptions {
  skipVerify?: boolean;
  failOnUnusedFixtures?: boolean;
}

export interface VitestHarnessController {
  readonly engine: MockReplayEngine;
  readonly store: FixtureStore | null;
  readonly fixturePath: string | null;
  readonly sessionId: string;
  readonly isCI: boolean;
  readonly verifyOnTeardown: boolean;

  uninstall(): void;
  teardown(options?: VitestTeardownOptions): void;
  reset(): void;
  reloadFixtures(): FixtureEntry[];
  saveFixtures(): void;

  getMode(): MockReplayMode;
  setMode(mode: MockReplayMode): void;
  getScenario(): string;
  setScenario(scenario: string): void;
  listScenarios(): string[];

  getFixtures(opts?: GetFixturesOptions): FixtureEntry[];
  getFixtureSequence(sig: string, opts?: FindMatchOptions): FixtureEntry[];
  hasFixture(input: RequestInput, opts?: FindMatchOptions): boolean;
  loadFixtures(fixtures?: FixturesInput | null): void;
  exportFixtures(): FixtureFileSchema;
  clearFixtures(): void;
  getStats(): EngineStats;
  resetStats(): void;

  createSession(sessionId?: string, opts?: ReplaySessionOptions): ReplaySessionHandle;
  getSession(sessionId?: string): ReplaySessionHandle | null;
  getActiveSession(): ReplaySessionHandle;
  getActiveSessionId(): string;
  setActiveSession(sessionId: string): ReplaySessionHandle;
  listSessions(): string[];
  resetSession(sessionId?: string): boolean;
  resetSequence(signature?: string, sessionId?: string): boolean;
  resetAllSessions(): void;
  deleteSession(sessionId: string): boolean;
  getSessionHistory(sessionId?: string): SessionHistoryEntry[];

  registerProtocol(matcher: CustomProtocolMatcher): ProtocolMatcher;
  listProtocols(): ProtocolName[];
  detectProtocol(input: RequestInput): DetectedProtocolMatch;
  explainMiss(input: RequestInput, opts?: FindMatchOptions): MissDiagnostics;

  loadRealtimeSessions(sessions?: RealtimeSessionsInput | null): void;
  getRealtimeSessions(opts?: RealtimeFilterOptions): RealtimeSessionRecord[];
  clearRealtimeSessions(): void;
  getActiveConnections(): RealtimeConnectionHandle[];
  stopAllRealtime(): void;
  resetRealtime(): void;
  setReplaySpeed(speed: number): void;
  getRealtimeStats(): RealtimeStats;

  // Strict mode & test assertions
  isStrictMode(): boolean;
  getStrictViolations(): StrictViolation[];
  clearStrictViolations(): void;
  getUnusedFixtures(opts?: UnusedFixturesOptions): FixtureEntry[];
  assertStrict(opts?: AssertStrictOptions): void;
  getInteractions(options?: {
    sessionId?: string;
    allSessions?: boolean;
    matcher?: RequestAssertionMatcher;
  }): SessionHistoryEntry[];
  assertRequested(
    matcher: RequestAssertionMatcher,
    options?: RequestCountAssertionOptions
  ): SessionHistoryEntry[];
  assertNotRequested(
    matcher: RequestAssertionMatcher,
    options?: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes">
  ): void;
  assertRequestCount(
    matcher: RequestAssertionMatcher,
    expectedCount: number,
    options?: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes">
  ): SessionHistoryEntry[];
  assertNoMisses(): void;
  assertNoStrictViolations(): void;
  assertAllFixturesUsed(opts?: UnusedFixturesOptions): void;
  assertRealtimeReplayed(kind?: RealtimeKind, minCount?: number): void;
  getSummary(): TestHarnessSummary;
  formatSummary(): string;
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

export interface VitestSuiteHarness {
  readonly current: VitestHarnessController;
  readonly isActive: boolean;
  getEngine(): MockReplayEngine;
  setMode(mode: MockReplayMode): void;
  setScenario(scenario: string): void;
  loadFixtures(fixtures?: FixturesInput | null): void;
  loadRealtimeSessions(sessions?: RealtimeSessionsInput | null): void;
  assertStrict(opts?: AssertStrictOptions): void;
  assertRequested(
    matcher: RequestAssertionMatcher,
    options?: RequestCountAssertionOptions
  ): SessionHistoryEntry[];
  assertNotRequested(
    matcher: RequestAssertionMatcher,
    options?: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes">
  ): void;
  assertRequestCount(
    matcher: RequestAssertionMatcher,
    expectedCount: number,
    options?: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes">
  ): SessionHistoryEntry[];
  assertNoMisses(): void;
  assertNoStrictViolations(): void;
  assertAllFixturesUsed(opts?: UnusedFixturesOptions): void;
  assertRealtimeReplayed(kind?: RealtimeKind, minCount?: number): void;
  getSummary(): TestHarnessSummary;
}

function buildTestRealtimeOption(
  realtime: boolean | RealtimeOptions | undefined,
  store: FixtureStore | null,
  readOnly: boolean
): boolean | RealtimeOptions {
  if (realtime === false) {
    return false;
  }

  const base: RealtimeOptions = isPlainObject(realtime) ? { ...realtime } : {};
  const userRealtimeOnRecord = base.onRecord;
  const hasExplicitTiming = base.timing !== undefined || base.speed !== undefined;

  return {
    ...base,
    ...(!hasExplicitTiming ? { timing: "instant" as const } : {}),
    onRecord: async (session: RealtimeSessionRecord) => {
      if (store && !readOnly) {
        store.saveRealtimeSession(session);
      }
      if (userRealtimeOnRecord) {
        await userRealtimeOnRecord(session);
      }
    }
  };
}

/**
 * Creates and installs an isolated, deterministic Mock & Replay Harness instance
 * tailored for Vitest unit and integration tests (Node.js and DOM environments).
 */
export function createVitestHarness(options: VitestHarnessOptions = {}): VitestHarnessController {
  const {
    fixtureFile,
    fixturesDir,
    testName,
    testFile,
    workerId,
    isolateFixtures,
    isolateSession = true,
    interceptFetch = true,
    interceptXHR = true,
    interceptWebSocket,
    interceptSSE,
    interceptNodeHttp = false,
    strictInCI = true,
    disallowRecordInCI = true,
    readOnly: explicitReadOnly,
    verifyOnTeardown: explicitVerifyOnTeardown,
    ci: explicitCI,
    env,
    rootDir,
    onRecord: userOnRecord,
    ...engineOptions
  } = options;

  const isCI = explicitCI !== undefined ? explicitCI : isCIEnvironment(env);
  const strictRequested =
    engineOptions.strict === true ||
    (isPlainObject(engineOptions.strict) && engineOptions.strict.enabled !== false);

  const mode = resolveTestMode({
    mode: engineOptions.mode,
    strict: strictRequested,
    ci: isCI,
    strictInCI,
    disallowRecordInCI,
    env
  });

  const readOnly =
    explicitReadOnly !== undefined
      ? explicitReadOnly
      : isCI && mode !== "record" && mode !== "auto";

  const fixturePath = resolveTestFixturePath({
    fixtureFile,
    fixturesDir,
    testFile,
    testName,
    isolateFixtures,
    rootDir
  });

  const isPerTestFile =
    !fixtureFile &&
    Boolean(fixturesDir) &&
    (isolateFixtures === true || (isolateFixtures !== false && Boolean(testName)));

  const store = fixturePath
    ? new FixtureStore(fixturePath, {
        fixturesDir: !isPerTestFile && fixturesDir ? fixturesDir : undefined
      })
    : null;

  const initialFixtures =
    engineOptions.fixtures !== undefined ? engineOptions.fixtures : store ? store.entries : [];

  const initialRealtimeSessions =
    engineOptions.realtimeSessions !== undefined
      ? engineOptions.realtimeSessions
      : store
        ? store.realtimeSessions
        : [];

  const sessionId =
    engineOptions.sessionId ??
    engineOptions.stateful?.defaultSessionId ??
    (isolateSession ? createIsolatedSessionId(testName, workerId) : "default");

  const envScenario = (env ?? process.env).MOCK_REPLAY_SCENARIO;
  const realtimeOption = buildTestRealtimeOption(engineOptions.realtime, store, readOnly);

  const engine = new MockReplayEngine({
    ...engineOptions,
    mode,
    ...(envScenario && !engineOptions.scenario && !engineOptions.stateful?.scenario
      ? { scenario: envScenario }
      : {}),
    stateful: {
      ...(engineOptions.stateful || {}),
      defaultSessionId: sessionId
    },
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

  const verifyOnTeardown = explicitVerifyOnTeardown ?? engine.isStrictMode();

  const target = getGlobalTarget();
  const rawFetch = target.fetch;
  const cleanups: Array<() => void> = [];

  if (interceptFetch && typeof target.fetch === "function") {
    cleanups.push(installFetchHarness(engine));
  }

  if (interceptXHR && typeof target.XMLHttpRequest === "function") {
    cleanups.push(installXHRHarness(engine));
  }

  if (interceptNodeHttp) {
    cleanups.push(installNodeHttpHarness(engine));
  }

  const shouldInstallWs = interceptWebSocket ?? engine.realtimeConfig.websocket.enabled;
  if (shouldInstallWs && engine.realtimeConfig.websocket.enabled) {
    const hadWs = typeof target.WebSocket === "function";
    if (!hadWs) {
      target.WebSocket = createNodeReplayWebSocketClass();
    }
    const uninstallWs = installWebSocketHarness(engine);
    cleanups.push(() => {
      uninstallWs();
      if (!hadWs) {
        Reflect.deleteProperty(target, "WebSocket");
      }
    });
  }

  const shouldInstallSse = interceptSSE ?? engine.realtimeConfig.sse.enabled;
  if (shouldInstallSse && engine.realtimeConfig.sse.enabled) {
    const hadEs = typeof target.EventSource === "function";
    if (!hadEs) {
      target.EventSource = createNodeFetchEventSourceClass(rawFetch);
    }
    const uninstallSse = installSSEHarness(engine);
    cleanups.push(() => {
      uninstallSse();
      if (!hadEs) {
        Reflect.deleteProperty(target, "EventSource");
      }
    });
  }

  let uninstalled = false;

  const controller: VitestHarnessController = {
    engine,
    store,
    fixturePath,
    sessionId,
    isCI,
    verifyOnTeardown,

    uninstall(): void {
      if (uninstalled) return;
      uninstalled = true;
      engine.stopAllRealtime();
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]();
      }
    },

    teardown(teardownOpts: VitestTeardownOptions = {}): void {
      try {
        if (!teardownOpts.skipVerify && verifyOnTeardown) {
          engine.assertStrict({
            failOnUnusedFixtures: teardownOpts.failOnUnusedFixtures
          });
        }
      } finally {
        controller.uninstall();
      }
    },

    reset(): void {
      engine.resetAllSessions();
      engine.resetRealtime();
      engine.resetStats();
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
    getFixtureSequence: (sig, opts) => engine.getFixtureSequence(sig, opts),
    hasFixture: (input, opts) => engine.hasFixture(input, opts),
    loadFixtures: (fixtures) => engine.loadFixtures(fixtures),
    exportFixtures: () => engine.exportFixtures(),
    clearFixtures: () => engine.clearFixtures(),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats(),

    createSession: (id, opts) => engine.createSession(id, opts),
    getSession: (id) => engine.getSession(id),
    getActiveSession: () => engine.getActiveSession(),
    getActiveSessionId: () => engine.getActiveSessionId(),
    setActiveSession: (id) => engine.setActiveSession(id),
    listSessions: () => engine.listSessions(),
    resetSession: (id) => engine.resetSession(id),
    resetSequence: (sig, id) => engine.resetSequence(sig, id),
    resetAllSessions: () => engine.resetAllSessions(),
    deleteSession: (id) => engine.deleteSession(id),
    getSessionHistory: (id) => engine.getSessionHistory(id),

    registerProtocol: (matcher) => engine.registerProtocol(matcher),
    listProtocols: () => engine.listProtocols(),
    detectProtocol: (input) => engine.detectProtocol(input),
    explainMiss: (input, opts) => engine.explainMiss(input, opts),

    loadRealtimeSessions: (sessions) => engine.loadRealtimeSessions(sessions),
    getRealtimeSessions: (opts) => engine.getRealtimeSessions(opts),
    clearRealtimeSessions: () => engine.clearRealtimeSessions(),
    getActiveConnections: () => engine.getActiveConnections(),
    stopAllRealtime: () => engine.stopAllRealtime(),
    resetRealtime: () => engine.resetRealtime(),
    setReplaySpeed: (speed) => engine.setReplaySpeed(speed),
    getRealtimeStats: () => engine.getRealtimeStats(),

    isStrictMode: () => engine.isStrictMode(),
    getStrictViolations: () => engine.getStrictViolations(),
    clearStrictViolations: () => engine.clearStrictViolations(),
    getUnusedFixtures: (opts) => engine.getUnusedFixtures(opts),
    assertStrict: (opts) => assertStrict(engine, opts),
    getInteractions: (opts) => getInteractions(engine, opts),
    assertRequested: (matcher, opts) => assertRequested(engine, matcher, opts),
    assertNotRequested: (matcher, opts) => assertNotRequested(engine, matcher, opts),
    assertRequestCount: (matcher, count, opts) => assertRequestCount(engine, matcher, count, opts),
    assertNoMisses: () => assertNoMisses(engine),
    assertNoStrictViolations: () => assertNoStrictViolations(engine),
    assertAllFixturesUsed: (opts) => assertAllFixturesUsed(engine, opts),
    assertRealtimeReplayed: (kind, minCount) => assertRealtimeReplayed(engine, kind, minCount),
    getSummary: () => getTestSummary(engine),
    formatSummary: () => formatTestSummary(getTestSummary(engine)),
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

  return controller;
}

/**
 * Runs an async test callback inside a freshly isolated Mock & Replay Harness scope.
 * Automatically verifies strict expectations when the callback succeeds and always
 * cleans up interceptors and timers in `finally`.
 */
export async function withMockReplay<T>(
  options: VitestHarnessOptions,
  fn: (harness: VitestHarnessController) => T | Promise<T>
): Promise<T> {
  const harness = createVitestHarness(options);
  try {
    const result = await fn(harness);
    if (harness.verifyOnTeardown) {
      harness.assertStrict();
    }
    return result;
  } finally {
    harness.uninstall();
  }
}

function resolveLifecycleHooks(explicit?: VitestHooksLike): VitestHooksLike {
  if (explicit) {
    return explicit;
  }
  const g = globalThis as unknown as Partial<VitestHooksLike>;
  if (typeof g.beforeEach === "function" && typeof g.afterEach === "function") {
    return {
      beforeEach: g.beforeEach.bind(globalThis),
      afterEach: g.afterEach.bind(globalThis)
    };
  }
  throw new MockReplayConfigError(
    `setupMockReplay() requires Vitest lifecycle hooks. Pass { hooks: { beforeEach, afterEach } } ` +
      `imported from "vitest", enable Vitest "globals: true", or use withMockReplay() / createVitestFixture().`,
    "hooks"
  );
}

/**
 * Registers per-test isolated Mock & Replay Harness lifecycle hooks (`beforeEach` / `afterEach`)
 * for a Vitest `describe` suite. Every test gets a fresh isolated engine, session, and cleanup.
 */
export function setupMockReplay(options: SetupMockReplayOptions = {}): VitestSuiteHarness {
  const { hooks: explicitHooks, ...baseOptions } = options;
  const hooks = resolveLifecycleHooks(explicitHooks);

  let activeHarness: VitestHarnessController | null = null;

  hooks.beforeEach((ctx) => {
    const taskName = ctx?.task?.name;
    const taskFile = ctx?.task?.file?.filepath || ctx?.task?.file?.name;
    activeHarness = createVitestHarness({
      ...baseOptions,
      ...(taskName && !baseOptions.testName ? { testName: taskName } : {}),
      ...(taskFile && !baseOptions.testFile ? { testFile: taskFile } : {})
    });
  });

  hooks.afterEach((ctx) => {
    const harness = activeHarness;
    activeHarness = null;
    if (!harness) return;
    const alreadyFailed = ctx?.task?.result?.state === "fail";
    harness.teardown({ skipVerify: alreadyFailed });
  });

  const requireActive = (): VitestHarnessController => {
    if (!activeHarness) {
      throw new MockReplayAssertionError(
        "No active Vitest harness. Access the harness returned by setupMockReplay() inside a test (`it` / `test`) or `beforeEach` hook."
      );
    }
    return activeHarness;
  };

  return {
    get current(): VitestHarnessController {
      return requireActive();
    },
    get isActive(): boolean {
      return activeHarness !== null;
    },
    getEngine: () => requireActive().engine,
    setMode: (mode) => requireActive().setMode(mode),
    setScenario: (scenario) => requireActive().setScenario(scenario),
    loadFixtures: (fixtures) => requireActive().loadFixtures(fixtures),
    loadRealtimeSessions: (sessions) => requireActive().loadRealtimeSessions(sessions),
    assertStrict: (opts) => requireActive().assertStrict(opts),
    assertRequested: (matcher, opts) => requireActive().assertRequested(matcher, opts),
    assertNotRequested: (matcher, opts) => requireActive().assertNotRequested(matcher, opts),
    assertRequestCount: (matcher, count, opts) =>
      requireActive().assertRequestCount(matcher, count, opts),
    assertNoMisses: () => requireActive().assertNoMisses(),
    assertNoStrictViolations: () => requireActive().assertNoStrictViolations(),
    assertAllFixturesUsed: (opts) => requireActive().assertAllFixturesUsed(opts),
    assertRealtimeReplayed: (kind, minCount) =>
      requireActive().assertRealtimeReplayed(kind, minCount),
    getSummary: () => requireActive().getSummary()
  };
}

export type VitestFixtureFn = (
  ctx: VitestTestContextLike,
  use: (harness: VitestHarnessController) => Promise<void>
) => Promise<void>;

/**
 * Creates a Vitest `test.extend({ mockReplay: createVitestFixture(...) })` fixture factory
 * with automatic per-test isolation, strict verification, and leak-free cleanup.
 */
export function createVitestFixture(options: VitestHarnessOptions = {}): VitestFixtureFn {
  return async ({ task }, use) => {
    const taskName = task?.name;
    const taskFile = task?.file?.filepath || task?.file?.name;
    const harness = createVitestHarness({
      ...options,
      ...(taskName && !options.testName ? { testName: taskName } : {}),
      ...(taskFile && !options.testFile ? { testFile: taskFile } : {})
    });

    try {
      await use(harness);
      if (harness.verifyOnTeardown) {
        harness.assertStrict();
      }
    } finally {
      harness.uninstall();
    }
  };
}

export {
  MockReplayAssertionError,
  assertAllFixturesUsed,
  assertNoMisses,
  assertNoStrictViolations,
  assertNotRequested,
  assertRealtimeReplayed,
  assertRequestCount,
  assertRequested,
  assertStrict,
  formatTestSummary,
  getInteractions,
  getTestSummary,
  mockReplayMatchers,
  registerMockReplayMatchers,
  type EngineLikeTarget,
  type ExpectLike,
  type ExpectMatcherFn,
  type ExpectMatcherResult,
  type MockReplayCustomMatchers,
  type RequestAssertionFilter,
  type RequestAssertionMatcher,
  type RequestCountAssertionOptions,
  type TestHarnessSummary
} from "../testing/assertions.js";
export {
  hashTestIdentifier,
  isCIEnvironment,
  resolveTestMode,
  slugifyTestSegment,
  type ResolveTestModeOptions
} from "../testing/ci.js";
export {
  createIsolatedSessionId,
  resolveTestFixturePath,
  type ResolveTestFixturePathOptions
} from "../testing/isolation.js";
export { MockReplayStrictError } from "../core/types.js";
