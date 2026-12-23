/**
 * First-class Playwright E2E integration for Mock & Replay Harness (`mock-replay-harness/playwright`).
 * Supports deterministic browser and Node.js E2E recording & replay across REST, JSON-RPC 2.0,
 * GraphQL, WebSockets, and Server-Sent Events (SSE) with zero runtime dependencies.
 */

import { installFetchHarness } from "../browser/fetch.js";
import type { ChaosRealtimeDecision } from "../core/chaos/engine.js";
import { applyMalformedRealtimeEvent } from "../core/chaos/malformed.js";
import {
  MockReplayEngine,
  type FindMatchOptions,
  type GetFixturesOptions
} from "../core/engine.js";
import { decodeBase64ToBytes, encodeBytesToBase64 } from "../core/realtime/binary.js";
import type { RealtimeFilterOptions } from "../core/realtime/manager.js";
import { RealtimeScheduler } from "../core/realtime/scheduler.js";
import { createSSEParser, formatSSEEvent } from "../core/realtime/sse-parser.js";
import { normalizeHeaders } from "../core/sanitizer.js";
import type { ReplaySessionOptions } from "../core/session.js";
import { isPlainObject, parseStructuredBody } from "../core/shared.js";
import { FixtureStore } from "../core/store.js";
import {
  buildMissStrictViolation,
  buildPassthroughBlockedViolation,
  buildRealtimeMissStrictViolation
} from "../core/strict.js";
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
  type RealtimeEvent,
  type RealtimeKind,
  type RealtimeOptions,
  type RealtimeSessionRecord,
  type RealtimeSessionsInput,
  type RealtimeStats,
  type RecordedResponse,
  type ReplaySessionHandle,
  type RequestInput,
  type SessionHistoryEntry,
  type StrictViolation,
  type UnusedFixturesOptions
} from "../core/types.js";
import { installNodeHttpHarness } from "../server/node-http.js";
import {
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
  type RequestAssertionMatcher,
  type RequestCountAssertionOptions,
  type TestHarnessSummary
} from "../testing/assertions.js";
import { isCIEnvironment, resolveTestMode } from "../testing/ci.js";
import { createIsolatedSessionId, resolveTestFixturePath } from "../testing/isolation.js";

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const STRIPPED_FULFILL_HEADERS = new Set([
  "content-length",
  "content-encoding",
  "transfer-encoding"
]);

// ---------------------------------------------------------------------------
// Structural Playwright Interfaces (Zero Runtime Dependency on @playwright/test)
// ---------------------------------------------------------------------------

export interface PlaywrightRequestLike {
  url(): string;
  method(): string;
  headers(): Record<string, string>;
  postData(): string | null;
}

export interface PlaywrightAPIResponseLike {
  status(): number;
  statusText(): string;
  headers(): Record<string, string>;
  text(): Promise<string>;
}

export interface PlaywrightFulfillOptions {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  contentType?: string;
}

export interface PlaywrightRouteLike {
  request(): PlaywrightRequestLike;
  continue(overrides?: Record<string, unknown>): Promise<void>;
  abort(errorCode?: string): Promise<void>;
  fulfill(options: PlaywrightFulfillOptions): Promise<void>;
  fetch(options?: Record<string, unknown>): Promise<PlaywrightAPIResponseLike>;
}

export interface PlaywrightWebSocketServerLike {
  send(data: string | Uint8Array): void;
  onMessage(handler: (data: string | Uint8Array) => void): void;
  onClose(handler: (code?: number, reason?: string) => void): void;
  close(options?: { code?: number; reason?: string }): Promise<void> | void;
}

export interface PlaywrightWebSocketRouteLike {
  url(): string;
  send(data: string | Uint8Array): void;
  onMessage(handler: (data: string | Uint8Array) => void): void;
  onClose(handler: (code?: number, reason?: string) => void): void;
  close(options?: { code?: number; reason?: string }): Promise<void> | void;
  connectToServer(): PlaywrightWebSocketServerLike;
}

export type PlaywrightRouteUrlPattern = string | RegExp | ((url: URL) => boolean);

export interface PlaywrightTargetLike {
  route(
    url: PlaywrightRouteUrlPattern,
    handler: (route: PlaywrightRouteLike) => Promise<void> | void
  ): Promise<void>;
  unroute(
    url: PlaywrightRouteUrlPattern,
    handler?: (route: PlaywrightRouteLike) => Promise<void> | void
  ): Promise<void>;
  routeWebSocket?(
    url: PlaywrightRouteUrlPattern,
    handler: (ws: PlaywrightWebSocketRouteLike) => Promise<void> | void
  ): Promise<void>;
  addInitScript?(script: string): Promise<void>;
}

export interface PlaywrightTestInfoLike {
  title?: string;
  titlePath?: string[];
  file?: string;
  workerIndex?: number;
  parallelIndex?: number;
  retry?: number;
  status?: string;
  expectedStatus?: string;
}

export interface PlaywrightHarnessOptions extends MockReplayEngineOptions {
  urlPattern?: PlaywrightRouteUrlPattern;
  wsUrlPattern?: PlaywrightRouteUrlPattern;
  testName?: string;
  testFile?: string;
  workerId?: string | number;
  isolateFixtures?: boolean;
  isolateSession?: boolean;
  interceptWebSocket?: boolean;
  interceptSSE?: boolean;
  interceptNodeFetch?: boolean;
  interceptNodeHttp?: boolean;
  injectInitScript?: boolean;
  strictInCI?: boolean;
  disallowRecordInCI?: boolean;
  readOnly?: boolean;
  verifyOnTeardown?: boolean;
  ci?: boolean;
  env?: Record<string, string | undefined>;
  rootDir?: string;
}

export interface PlaywrightFixtureOptions extends PlaywrightHarnessOptions {
  target?: "page" | "context";
}

export interface PlaywrightHarnessController {
  readonly engine: MockReplayEngine;
  readonly store: FixtureStore | null;
  readonly fixturePath: string | null;
  readonly sessionId: string;
  readonly isCI: boolean;
  readonly verifyOnTeardown: boolean;

  detach(): Promise<void>;
  uninstall(): Promise<void>;
  verify(opts?: AssertStrictOptions): void;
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

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

/**
 * Generates an HTML-safe browser initialization script suitable for Playwright's
 * `page.addInitScript()` or `context.addInitScript()`, exposing deterministic harness
 * state on `window` for debugging or client-side inspection.
 */
export function createPlaywrightInitScript(options: {
  mode: MockReplayMode;
  scenario?: string;
  fixtures?: FixtureEntry[];
  realtimeSessions?: RealtimeSessionRecord[];
}): string {
  const config = {
    mode: options.mode,
    scenario: options.scenario ?? "default"
  };
  return (
    `window.__MOCK_REPLAY_CONFIG__ = ${escapeJsonForScript(config)};\n` +
    `window.__MOCK_REPLAY_FIXTURES__ = ${escapeJsonForScript(options.fixtures ?? [])};\n` +
    `window.__MOCK_REPLAY_REALTIME_SESSIONS__ = ${escapeJsonForScript(
      options.realtimeSessions ?? []
    )};`
  );
}

function buildFulfillPayloadFromResponse(
  response: RecordedResponse,
  includeHitHeader = true,
  preserveInvalidHeaders = false
): PlaywrightFulfillOptions {
  const status = response.status || 200;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(response.headers)) {
    if (preserveInvalidHeaders || !STRIPPED_FULFILL_HEADERS.has(k.toLowerCase())) {
      headers[k.toLowerCase()] = v;
    }
  }
  if (includeHitHeader) {
    headers["x-mock-replay-harness"] = "hit";
  }

  if (NULL_BODY_STATUSES.has(status)) {
    return { status, headers, body: "" };
  }

  const rawBody = response.body;
  let body: string;
  if (rawBody === null || rawBody === undefined) {
    body = "";
  } else if (typeof rawBody === "string") {
    body = rawBody;
    if (!headers["content-type"]) {
      headers["content-type"] = response.contentType || "text/plain; charset=utf-8";
    }
  } else {
    body = JSON.stringify(rawBody);
    if (!headers["content-type"]) {
      headers["content-type"] = response.contentType || "application/json";
    }
  }

  return { status, headers, body };
}

function mapFailureCodeToPlaywrightAbort(failureCode?: string): string {
  switch (failureCode) {
    case "ECONNRESET":
      return "connectionreset";
    case "ETIMEDOUT":
      return "timedout";
    case "ENOTFOUND":
      return "namenotresolved";
    case "ERR_INTERNET_DISCONNECTED":
      return "internetdisconnected";
    case "ABORT_ERR":
      return "aborted";
    default:
      return "failed";
  }
}

function serializeSSESessionBody(
  session: RealtimeSessionRecord,
  chaosDecision?: ChaosRealtimeDecision
): string {
  const chunks: string[] = [];
  for (const rawEvent of session.events) {
    const ev =
      chaosDecision?.applied &&
      chaosDecision.malformed &&
      (rawEvent.type === "event" || rawEvent.type === "message")
        ? applyMalformedRealtimeEvent(rawEvent, chaosDecision.malformed)
        : rawEvent;
    if (ev.type === "event" || ev.type === "message") {
      chunks.push(
        formatSSEEvent({
          event: ev.eventType && ev.eventType !== "message" ? ev.eventType : undefined,
          id: ev.lastEventId || undefined,
          data: ev.data ?? ""
        })
      );
    }
  }
  return chunks.join("");
}

function sleepTracked(ms: number, activeTimers: Set<ReturnType<typeof setTimeout>>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      resolve();
    }, ms);
    activeTimers.add(timer);
  });
}

function buildPlaywrightRealtimeOption(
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
 * Attaches Mock & Replay Harness network interception to a Playwright `Page` or
 * `BrowserContext`, supporting REST, JSON-RPC 2.0, GraphQL, SSE, WebSocket routing,
 * and optional Node.js server/fetch bridging for full-stack deterministic E2E tests.
 */
export async function attachPlaywrightHarness(
  target: PlaywrightTargetLike,
  options: PlaywrightHarnessOptions = {}
): Promise<PlaywrightHarnessController> {
  if (
    !target ||
    typeof target !== "object" ||
    typeof target.route !== "function" ||
    typeof target.unroute !== "function"
  ) {
    throw new MockReplayConfigError(
      `attachPlaywrightHarness() requires a Playwright Page or BrowserContext with route() and unroute() methods.`,
      "target"
    );
  }

  const {
    urlPattern = "**/*",
    wsUrlPattern = /.*/,
    testName,
    testFile,
    workerId,
    isolateFixtures,
    isolateSession = true,
    interceptWebSocket = true,
    interceptSSE = true,
    interceptNodeFetch = false,
    interceptNodeHttp = false,
    injectInitScript = false,
    strictInCI = true,
    disallowRecordInCI = true,
    readOnly: explicitReadOnly,
    verifyOnTeardown: explicitVerifyOnTeardown,
    ci: explicitCI,
    env,
    rootDir,
    fixtureFile,
    fixturesDir,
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
  const realtimeOption = buildPlaywrightRealtimeOption(engineOptions.realtime, store, readOnly);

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
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const nodeCleanups: Array<() => void> = [];

  if (interceptNodeFetch && typeof globalThis.fetch === "function") {
    nodeCleanups.push(installFetchHarness(engine));
  }

  if (interceptNodeHttp) {
    nodeCleanups.push(installNodeHttpHarness(engine));
  }

  const httpRouteHandler = async (route: PlaywrightRouteLike): Promise<void> => {
    const req = route.request();
    const url = req.url();
    const method = (req.method() || "GET").toUpperCase();
    const headers = normalizeHeaders(req.headers());
    const rawPostData = req.postData();
    const reqDetails: RequestInput = {
      method,
      url,
      headers,
      body: parseStructuredBody(rawPostData)
    };

    const isSseRequest =
      interceptSSE &&
      engine.realtimeConfig.sse.enabled &&
      (headers.accept || "").toLowerCase().includes("text/event-stream");

    if (isSseRequest) {
      const sseChaos = engine.evaluateRealtimeChaos("sse", url);
      if (sseChaos.applied) {
        if (sseChaos.delayMs > 0) {
          await sleepTracked(sseChaos.delayMs, activeTimers);
        }
        if (sseChaos.networkError) {
          await route.abort(mapFailureCodeToPlaywrightAbort(sseChaos.networkError.failureCode));
          return;
        }
      }

      if (!engine.realtime.shouldIntercept("sse", url)) {
        if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
          engine.recordStrictViolation(
            buildPassthroughBlockedViolation(
              { url, protocol: "sse" },
              engine.getActiveSessionId(),
              engine.getScenario()
            )
          );
          await route.abort("blockedbyclient");
          return;
        }
        engine.notifyPassthrough({ protocol: "sse", url });
        await route.continue();
        return;
      }

      const activeMode = engine.getMode();
      if (activeMode === "replay" || activeMode === "strict" || activeMode === "auto") {
        const sseMatch = engine.realtime.findMatch("sse", url);
        if (sseMatch.session) {
          const sseBody = serializeSSESessionBody(sseMatch.session, sseChaos);
          await route.fulfill({
            status: 200,
            headers: {
              "content-type": "text/event-stream",
              "cache-control": "no-cache",
              "x-mock-replay-harness": "hit"
            },
            body: sseBody
          });
          return;
        }
        if (engine.isReplayOnlyMode()) {
          if (engine.isStrictMode() && engine.strictConfig.failOnRealtimeMiss) {
            engine.recordStrictViolation(
              buildRealtimeMissStrictViolation(
                "sse",
                url,
                sseMatch.signature,
                engine.getActiveSessionId(),
                engine.getScenario()
              )
            );
          }
          await route.abort("failed");
          return;
        }
      }

      // Record live SSE stream
      const startTime = Date.now();
      const liveRes = await route.fetch();
      const rawText = await liveRes.text();
      const events: RealtimeEvent[] = [{ seq: 0, offsetMs: 0, type: "open" }];
      let seq = 1;
      const parser = createSSEParser((ev) => {
        events.push({
          seq: seq++,
          offsetMs: Math.max(0, Date.now() - startTime),
          type: "event",
          eventType: ev.type,
          lastEventId: ev.lastEventId,
          data: ev.data
        });
      });
      parser.feed(rawText);
      parser.flush();
      events.push({
        seq,
        offsetMs: Math.max(0, Date.now() - startTime),
        type: "close",
        initiator: "server"
      });
      await engine.realtime.recordSession({
        kind: "sse",
        url,
        durationMs: Math.max(0, Date.now() - startTime),
        events
      });
      await route.fulfill({
        status: liveRes.status(),
        headers: liveRes.headers(),
        body: rawText
      });
      return;
    }

    const chaosDecision = engine.evaluateHttpChaos(reqDetails);
    if (chaosDecision.applied) {
      if (chaosDecision.requestDelayMs > 0) {
        await sleepTracked(chaosDecision.requestDelayMs, activeTimers);
      }
      if (chaosDecision.networkError) {
        await route.abort(mapFailureCodeToPlaywrightAbort(chaosDecision.networkError.failureCode));
        return;
      }
      if (chaosDecision.httpErrorResponse) {
        await route.fulfill(
          buildFulfillPayloadFromResponse(chaosDecision.httpErrorResponse, false)
        );
        return;
      }
    }

    if (engine.isPassthroughMode()) {
      engine.notifyPassthrough({ method, url });
      await route.continue();
      return;
    }

    if (!engine.shouldIntercept(url)) {
      if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
        engine.recordStrictViolation(
          buildPassthroughBlockedViolation(
            { method, url },
            engine.resolveSessionId(reqDetails),
            engine.resolveScenario(reqDetails)
          )
        );
        await route.abort("blockedbyclient");
        return;
      }
      engine.notifyPassthrough({ method, url });
      await route.continue();
      return;
    }

    const activeMode = engine.getMode();
    if (activeMode === "replay" || activeMode === "strict" || activeMode === "auto") {
      const matchResult = engine.findMatch(reqDetails);
      const { signature, entry } = matchResult;

      if (entry) {
        if (engine.isStrictMode()) {
          const strictViolation = engine.validateStrictMatch(reqDetails, entry, {
            sessionId: matchResult.sessionId,
            scenario: matchResult.scenario
          });
          if (strictViolation) {
            engine.recordStrictViolation(strictViolation);
            await route.abort("failed");
            return;
          }
        }
        engine.notifyHit(entry, {
          sessionId: matchResult.sessionId,
          sequenceIndex: matchResult.sequenceIndex,
          occurrence: matchResult.occurrence,
          exhausted: matchResult.exhausted,
          fallback: matchResult.fallback,
          protocol: matchResult.protocol,
          label: matchResult.label,
          method,
          url
        });

        let finalResponse = entry.response;
        let totalDelayMs = engine.replayDelayMs;
        if (chaosDecision.applied) {
          const afterChaos = engine.chaos.applyHttpResponseChaos(entry.response, chaosDecision);
          finalResponse = afterChaos.response;
          totalDelayMs += afterChaos.extraDelayMs;
          if (afterChaos.timedOut) {
            if (totalDelayMs > 0) {
              await sleepTracked(totalDelayMs, activeTimers);
            }
            await route.abort("timedout");
            return;
          }
        }

        if (totalDelayMs > 0) {
          await sleepTracked(totalDelayMs, activeTimers);
        }
        await route.fulfill(
          buildFulfillPayloadFromResponse(
            finalResponse,
            true,
            chaosDecision.malformed?.type === "invalid-headers"
          )
        );
        return;
      }

      if (engine.isReplayOnlyMode()) {
        engine.notifyMiss(signature, reqDetails, {
          sessionId: matchResult.sessionId,
          occurrence: matchResult.occurrence,
          exhausted: matchResult.exhausted,
          total: matchResult.total,
          protocol: matchResult.protocol,
          label: matchResult.label,
          diagnostics: matchResult.diagnostics
        });

        const shouldRecordStrict =
          engine.isStrictMode() &&
          (matchResult.exhausted
            ? engine.strictConfig.failOnSequenceExhausted
            : engine.strictConfig.failOnMissing);
        if (shouldRecordStrict) {
          engine.recordStrictViolation(buildMissStrictViolation(reqDetails, matchResult));
        }

        await route.abort("failed");
        return;
      }
    }

    // Record live HTTP interaction via route.fetch()
    const startTime = Date.now();
    const liveRes = await route.fetch();
    const durationMs = Date.now() - startTime;
    const status = liveRes.status();
    const statusText = liveRes.statusText();
    const rawHeaders = liveRes.headers();
    const responseHeaders = normalizeHeaders(rawHeaders);
    const contentType = responseHeaders["content-type"] || "";

    let rawText = "";
    let responseBody: unknown = null;
    if (!NULL_BODY_STATUSES.has(status)) {
      rawText = await liveRes.text();
      if (
        rawText !== "" &&
        (contentType.toLowerCase().includes("application/json") ||
          contentType.toLowerCase().includes("+json"))
      ) {
        try {
          responseBody = JSON.parse(rawText);
        } catch {
          responseBody = rawText;
        }
      } else {
        responseBody = rawText;
      }
    }

    const cleanRecorded: RecordedResponse = {
      status,
      statusText,
      headers: responseHeaders,
      body: responseBody,
      contentType: contentType || undefined
    };

    await engine.record(reqDetails, cleanRecorded, durationMs);

    if (chaosDecision.applied) {
      const afterChaos = engine.chaos.applyHttpResponseChaos(cleanRecorded, chaosDecision);
      if (afterChaos.extraDelayMs > 0) {
        await sleepTracked(afterChaos.extraDelayMs, activeTimers);
      }
      if (afterChaos.timedOut) {
        await route.abort("timedout");
        return;
      }
      if (chaosDecision.malformed) {
        await route.fulfill(
          buildFulfillPayloadFromResponse(
            afterChaos.response,
            false,
            chaosDecision.malformed.type === "invalid-headers"
          )
        );
        return;
      }
    }

    await route.fulfill({
      status,
      headers: rawHeaders,
      body: rawText
    });
  };

  await target.route(urlPattern, httpRouteHandler);

  if (
    interceptWebSocket &&
    engine.realtimeConfig.websocket.enabled &&
    typeof target.routeWebSocket === "function"
  ) {
    await target.routeWebSocket(wsUrlPattern, (wsRoute) => {
      const wsUrl = wsRoute.url();
      const wsChaos = engine.evaluateRealtimeChaos("websocket", wsUrl);

      if (wsChaos.applied && wsChaos.networkError) {
        void wsRoute.close({
          code: wsChaos.closeCode,
          reason: wsChaos.closeReason
        });
        return;
      }

      if (!engine.realtime.shouldIntercept("websocket", wsUrl)) {
        if (engine.isStrictMode() && engine.strictConfig.blockPassthrough) {
          engine.recordStrictViolation(
            buildPassthroughBlockedViolation(
              { url: wsUrl, protocol: "websocket" },
              engine.getActiveSessionId(),
              engine.getScenario()
            )
          );
          void wsRoute.close({ code: 1008, reason: "Blocked in strict mode" });
          return;
        }
        engine.notifyPassthrough({ protocol: "websocket", url: wsUrl });
        const server = wsRoute.connectToServer();
        wsRoute.onMessage((data) => server.send(data));
        server.onMessage((data) => wsRoute.send(data));
        wsRoute.onClose((code, reason) => {
          void server.close({ code, reason });
        });
        server.onClose((code, reason) => {
          void wsRoute.close({ code, reason });
        });
        return;
      }

      const activeMode = engine.getMode();
      if (activeMode === "replay" || activeMode === "strict" || activeMode === "auto") {
        const wsMatch = engine.realtime.findMatch("websocket", wsUrl);
        if (wsMatch.session) {
          const rtCfg = engine.realtimeConfig;
          const scheduler = new RealtimeScheduler(wsMatch.session.events, {
            timing: rtCfg.timing,
            speed: rtCfg.speed,
            maxDelayMs: rtCfg.maxDelayMs,
            syncOutgoing: rtCfg.websocket.syncOutgoing,
            onEvent: (rawEvent) => {
              const ev =
                wsChaos.applied &&
                wsChaos.malformed &&
                (rawEvent.type === "message" || rawEvent.type === "event")
                  ? applyMalformedRealtimeEvent(rawEvent, wsChaos.malformed)
                  : rawEvent;
              if (ev.type === "message") {
                if (ev.dataType === "binary") {
                  wsRoute.send(decodeBase64ToBytes(ev.data || ""));
                } else {
                  wsRoute.send(ev.data ?? "");
                }
              } else if (ev.type === "close") {
                engine.realtime.unregisterConnection(handle);
                void wsRoute.close({ code: ev.code ?? 1000, reason: ev.reason ?? "" });
              }
            },
            onComplete: () => {
              engine.realtime.unregisterConnection(handle);
            }
          });

          const handle: RealtimeConnectionHandle = {
            kind: "websocket",
            url: wsUrl,
            mode: "replay",
            scheduler,
            stop: () => {
              scheduler.stop();
              engine.realtime.unregisterConnection(handle);
            },
            close: (code?: number, reason?: string) => {
              handle.stop();
              void wsRoute.close({ code, reason });
            }
          };

          wsRoute.onMessage(() => {
            scheduler.notifyOutgoing();
          });
          wsRoute.onClose(() => {
            handle.stop();
          });

          engine.realtime.registerConnection(handle);
          if (wsChaos.applied && wsChaos.delayMs > 0) {
            const timer = setTimeout(() => {
              activeTimers.delete(timer);
              scheduler.start();
            }, wsChaos.delayMs);
            activeTimers.add(timer);
          } else {
            scheduler.start();
          }
          return;
        }

        if (engine.isReplayOnlyMode()) {
          if (engine.isStrictMode() && engine.strictConfig.failOnRealtimeMiss) {
            engine.recordStrictViolation(
              buildRealtimeMissStrictViolation(
                "websocket",
                wsUrl,
                wsMatch.signature,
                engine.getActiveSessionId(),
                engine.getScenario()
              )
            );
          }
          void wsRoute.close({
            code: 1006,
            reason: `No recorded WebSocket session found for ${wsUrl}`
          });
          return;
        }
      }

      // Record live WebSocket traffic
      const server = wsRoute.connectToServer();
      const startTime = Date.now();
      const events: RealtimeEvent[] = [{ seq: 0, offsetMs: 0, type: "open" }];
      let seq = 1;
      let finalized = false;

      const pushFrame = (direction: "incoming" | "outgoing", data: string | Uint8Array): void => {
        const offsetMs = Math.max(0, Date.now() - startTime);
        if (typeof data === "string") {
          events.push({
            seq: seq++,
            offsetMs,
            type: direction === "outgoing" ? "send" : "message",
            direction,
            dataType: "text",
            data
          });
        } else {
          events.push({
            seq: seq++,
            offsetMs,
            type: direction === "outgoing" ? "send" : "message",
            direction,
            dataType: "binary",
            encoding: "base64",
            byteLength: data.byteLength,
            data: encodeBytesToBase64(data)
          });
        }
      };

      const flush = (): Promise<RealtimeSessionRecord> =>
        engine.realtime.recordSession({
          kind: "websocket",
          url: wsUrl,
          durationMs: Math.max(0, Date.now() - startTime),
          events: [...events]
        });

      const finalize = (code: number, reason: string, initiator: "client" | "server"): void => {
        if (finalized) return;
        finalized = true;
        events.push({
          seq: seq++,
          offsetMs: Math.max(0, Date.now() - startTime),
          type: "close",
          code,
          reason,
          wasClean: true,
          initiator
        });
        engine.realtime.unregisterConnection(handle);
        void flush();
      };

      const handle: RealtimeConnectionHandle = {
        kind: "websocket",
        url: wsUrl,
        mode: "record",
        flush,
        stop: () => {
          finalize(1000, "Harness detached", "client");
          void server.close({ code: 1000, reason: "Harness detached" });
        },
        close: (code = 1000, reason = "") => {
          finalize(code, reason, "client");
          void server.close({ code, reason });
          void wsRoute.close({ code, reason });
        }
      };

      engine.realtime.registerConnection(handle);

      wsRoute.onMessage((data) => {
        pushFrame("outgoing", data);
        server.send(data);
      });
      server.onMessage((data) => {
        pushFrame("incoming", data);
        wsRoute.send(data);
      });
      wsRoute.onClose((code = 1000, reason = "") => {
        finalize(code, reason, "client");
        void server.close({ code, reason });
      });
      server.onClose((code = 1000, reason = "") => {
        finalize(code, reason, "server");
        void wsRoute.close({ code, reason });
      });
    });
  }

  if (injectInitScript && typeof target.addInitScript === "function") {
    await target.addInitScript(
      createPlaywrightInitScript({
        mode: engine.getMode(),
        scenario: engine.getScenario(),
        fixtures: engine.getFixtures(),
        realtimeSessions: engine.getRealtimeSessions()
      })
    );
  }

  let detached = false;

  const controller: PlaywrightHarnessController = {
    engine,
    store,
    fixturePath,
    sessionId,
    isCI,
    verifyOnTeardown,

    async detach(): Promise<void> {
      if (detached) return;
      detached = true;
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      engine.stopAllRealtime();
      for (let i = nodeCleanups.length - 1; i >= 0; i--) {
        nodeCleanups[i]();
      }
      await target.unroute(urlPattern, httpRouteHandler);
    },

    uninstall(): Promise<void> {
      return controller.detach();
    },

    verify(opts?: AssertStrictOptions): void {
      engine.assertStrict(opts);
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

export type PlaywrightFixtureFn = (
  fixtures: { page?: PlaywrightTargetLike; context?: PlaywrightTargetLike },
  use: (harness: PlaywrightHarnessController) => Promise<void>,
  testInfo?: PlaywrightTestInfoLike
) => Promise<void>;

/**
 * Creates a Playwright `test.extend({ mockReplay: createPlaywrightFixture(...) })` fixture
 * with automatic parallel-worker isolation, strict verification on teardown, and leak-free cleanup.
 */
export function createPlaywrightFixture(
  options: PlaywrightFixtureOptions = {}
): PlaywrightFixtureFn {
  const { target: targetKind = "page", ...baseOptions } = options;

  const runFixture = async (
    target: PlaywrightTargetLike | undefined,
    use: (harness: PlaywrightHarnessController) => Promise<void>,
    testInfo?: PlaywrightTestInfoLike
  ): Promise<void> => {
    if (!target) {
      throw new MockReplayConfigError(
        `Playwright fixture expected "${targetKind}" to be provided by Playwright's test runner.`,
        "target"
      );
    }

    const derivedTestName =
      baseOptions.testName ??
      (Array.isArray(testInfo?.titlePath) && testInfo.titlePath.length > 0
        ? testInfo.titlePath.join(" > ")
        : testInfo?.title);

    const derivedTestFile = baseOptions.testFile ?? testInfo?.file;
    const derivedWorkerId =
      baseOptions.workerId ?? testInfo?.parallelIndex ?? testInfo?.workerIndex;

    const harness = await attachPlaywrightHarness(target, {
      ...baseOptions,
      ...(derivedTestName ? { testName: derivedTestName } : {}),
      ...(derivedTestFile ? { testFile: derivedTestFile } : {}),
      ...(derivedWorkerId !== undefined ? { workerId: derivedWorkerId } : {})
    });

    let failed = false;
    try {
      await use(harness);
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      try {
        const testAlreadyFailed =
          failed ||
          (testInfo?.status !== undefined &&
            testInfo.status !== (testInfo.expectedStatus ?? "passed"));
        if (!testAlreadyFailed && harness.verifyOnTeardown) {
          harness.assertStrict();
        }
      } finally {
        await harness.detach();
      }
    }
  };

  if (targetKind === "context") {
    return async ({ context }, use, testInfo) => runFixture(context, use, testInfo);
  }
  return async ({ page }, use, testInfo) => runFixture(page, use, testInfo);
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
  type EngineLikeTarget,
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
