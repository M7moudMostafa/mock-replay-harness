/**
 * Reusable testing inspection utilities, strict assertions, summary formatters,
 * and Vitest-compatible `expect.extend()` matchers.
 * Browser-safe: uses zero Node.js built-ins.
 */

import { MockReplayEngine } from "../core/engine.js";
import type {
  AssertStrictOptions,
  EngineStats,
  FixtureEntry,
  MockReplayMode,
  RealtimeKind,
  RealtimeStats,
  SessionHistoryEntry,
  StrictViolation,
  UnusedFixturesOptions
} from "../core/types.js";

export type EngineLikeTarget = MockReplayEngine | { readonly engine: MockReplayEngine };

export interface RequestAssertionFilter {
  method?: string;
  url?: string | RegExp;
  status?: number;
  signature?: string;
  type?: "replay" | "record" | "miss";
  sessionId?: string;
}

export type RequestAssertionMatcher =
  string | RegExp | RequestAssertionFilter | ((entry: SessionHistoryEntry) => boolean);

export interface RequestCountAssertionOptions {
  times?: number;
  minTimes?: number;
  maxTimes?: number;
  sessionId?: string;
  allSessions?: boolean;
  type?: "replay" | "record" | "miss";
}

export interface TestHarnessSummary {
  mode: MockReplayMode;
  strict: boolean;
  stats: EngineStats;
  realtime: RealtimeStats;
  strictViolations: StrictViolation[];
  unusedFixtures: FixtureEntry[];
  totalFixtures: number;
  totalRealtimeSessions: number;
}

export class MockReplayAssertionError extends Error {
  readonly code = "MOCK_REPLAY_ASSERTION_ERROR";
  readonly expected?: unknown;
  readonly actual?: unknown;

  constructor(message: string, details: { expected?: unknown; actual?: unknown } = {}) {
    super(`[Mock & Replay Harness] Assertion failed: ${message}`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MockReplayAssertionError";
    if (details.expected !== undefined) this.expected = details.expected;
    if (details.actual !== undefined) this.actual = details.actual;
  }
}

export function extractEngine(target: EngineLikeTarget): MockReplayEngine {
  if (target instanceof MockReplayEngine) {
    return target;
  }
  if (target && typeof target === "object" && target.engine instanceof MockReplayEngine) {
    return target.engine;
  }
  throw new MockReplayAssertionError(
    "Expected a MockReplayEngine or harness controller instance with an .engine property."
  );
}

function matchesUrlPattern(url: string, pattern: string | RegExp): boolean {
  if (pattern instanceof RegExp) {
    return pattern.test(url);
  }
  return url === pattern || url.includes(pattern);
}

export function matchesInteraction(
  entry: SessionHistoryEntry,
  matcher: RequestAssertionMatcher
): boolean {
  if (typeof matcher === "function") {
    return matcher(entry);
  }
  if (typeof matcher === "string" || matcher instanceof RegExp) {
    return matchesUrlPattern(entry.url, matcher);
  }
  if (matcher.method !== undefined && entry.method.toUpperCase() !== matcher.method.toUpperCase()) {
    return false;
  }
  if (matcher.url !== undefined && !matchesUrlPattern(entry.url, matcher.url)) {
    return false;
  }
  if (matcher.status !== undefined && entry.status !== matcher.status) {
    return false;
  }
  if (matcher.signature !== undefined && entry.signature !== matcher.signature) {
    return false;
  }
  if (matcher.type !== undefined && entry.type !== matcher.type) {
    return false;
  }
  if (matcher.sessionId !== undefined && entry.sessionId !== matcher.sessionId) {
    return false;
  }
  return true;
}

function describeMatcher(matcher: RequestAssertionMatcher): string {
  if (typeof matcher === "string") return `"${matcher}"`;
  if (matcher instanceof RegExp) return String(matcher);
  if (typeof matcher === "function")
    return matcher.name ? `predicate(${matcher.name})` : "custom predicate";
  const parts: string[] = [];
  if (matcher.type) parts.push(`type=${matcher.type}`);
  if (matcher.method) parts.push(matcher.method.toUpperCase());
  if (matcher.url) parts.push(matcher.url instanceof RegExp ? String(matcher.url) : matcher.url);
  if (matcher.status !== undefined) parts.push(`status=${matcher.status}`);
  if (matcher.signature) parts.push(`signature=${matcher.signature}`);
  if (matcher.sessionId) parts.push(`session=${matcher.sessionId}`);
  return parts.length > 0 ? parts.join(" ") : "any request";
}

function formatHistoryPreview(entries: readonly SessionHistoryEntry[]): string {
  if (entries.length === 0) {
    return "  (no recorded/replayed interactions)";
  }
  return entries
    .slice(0, 10)
    .map(
      (item, idx) =>
        `  ${idx + 1}. [${item.type.toUpperCase()}] ${item.method} ${item.url}` +
        (item.status !== null ? ` -> ${item.status}` : " -> MISS")
    )
    .join("\n");
}

/**
 * Retrieves recorded, replayed, and missed HTTP interactions from an engine or controller.
 */
export function getInteractions(
  target: EngineLikeTarget,
  options: { sessionId?: string; allSessions?: boolean; matcher?: RequestAssertionMatcher } = {}
): SessionHistoryEntry[] {
  const engine = extractEngine(target);
  let history: SessionHistoryEntry[];

  if (options.allSessions) {
    history = [];
    for (const id of engine.listSessions()) {
      history.push(...engine.getSessionHistory(id));
    }
  } else {
    history = engine.getSessionHistory(options.sessionId);
  }

  if (!options.matcher) {
    return history;
  }
  return history.filter((item) => matchesInteraction(item, options.matcher!));
}

function getFilteredMatches(
  target: EngineLikeTarget,
  matcher: RequestAssertionMatcher,
  options: RequestCountAssertionOptions = {}
): { all: SessionHistoryEntry[]; matched: SessionHistoryEntry[] } {
  const all = getInteractions(target, {
    sessionId: options.sessionId,
    allSessions: options.allSessions
  });
  const matched = all.filter((entry) => {
    if (options.type && entry.type !== options.type) {
      return false;
    }
    return matchesInteraction(entry, matcher);
  });
  return { all, matched };
}

/**
 * Asserts that a matching request occurred (with optional exact, min, or max count checks).
 */
export function assertRequested(
  target: EngineLikeTarget,
  matcher: RequestAssertionMatcher,
  options: RequestCountAssertionOptions = {}
): SessionHistoryEntry[] {
  const { all, matched } = getFilteredMatches(target, matcher, options);
  const label = describeMatcher(matcher);
  const count = matched.length;

  if (options.times !== undefined && count !== options.times) {
    throw new MockReplayAssertionError(
      `Expected ${label} to be called ${options.times} time(s), but observed ${count}.\nObserved interactions:\n${formatHistoryPreview(all)}`,
      { expected: options.times, actual: count }
    );
  }

  if (options.minTimes !== undefined && count < options.minTimes) {
    throw new MockReplayAssertionError(
      `Expected ${label} to be called at least ${options.minTimes} time(s), but observed ${count}.\nObserved interactions:\n${formatHistoryPreview(all)}`,
      { expected: `>= ${options.minTimes}`, actual: count }
    );
  }

  if (options.maxTimes !== undefined && count > options.maxTimes) {
    throw new MockReplayAssertionError(
      `Expected ${label} to be called at most ${options.maxTimes} time(s), but observed ${count}.\nObserved interactions:\n${formatHistoryPreview(all)}`,
      { expected: `<= ${options.maxTimes}`, actual: count }
    );
  }

  if (
    options.times === undefined &&
    options.minTimes === undefined &&
    options.maxTimes === undefined &&
    count === 0
  ) {
    throw new MockReplayAssertionError(
      `Expected ${label} to have been requested at least once, but observed 0 matches.\nObserved interactions:\n${formatHistoryPreview(all)}`,
      { expected: ">= 1", actual: 0 }
    );
  }

  return matched;
}

/**
 * Asserts that no interaction matched the given matcher.
 */
export function assertNotRequested(
  target: EngineLikeTarget,
  matcher: RequestAssertionMatcher,
  options: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes"> = {}
): void {
  assertRequested(target, matcher, { ...options, times: 0 });
}

/**
 * Asserts that a matching request occurred an exact number of times.
 */
export function assertRequestCount(
  target: EngineLikeTarget,
  matcher: RequestAssertionMatcher,
  expectedCount: number,
  options: Omit<RequestCountAssertionOptions, "times" | "minTimes" | "maxTimes"> = {}
): SessionHistoryEntry[] {
  return assertRequested(target, matcher, { ...options, times: expectedCount });
}

/**
 * Asserts that zero HTTP and real-time misses occurred.
 */
export function assertNoMisses(target: EngineLikeTarget): void {
  const engine = extractEngine(target);
  const stats = engine.getStats();
  const rtStats = engine.getRealtimeStats();
  const totalMisses = stats.misses + rtStats.wsMisses + rtStats.sseMisses;
  if (totalMisses > 0) {
    const missedHistory = getInteractions(engine, {
      allSessions: true,
      matcher: { type: "miss" }
    });
    throw new MockReplayAssertionError(
      `Expected zero replay misses, but observed ${stats.misses} HTTP miss(es), ${rtStats.wsMisses} WebSocket miss(es), and ${rtStats.sseMisses} SSE miss(es).\n${formatHistoryPreview(missedHistory)}`,
      { expected: 0, actual: totalMisses }
    );
  }
}

/**
 * Asserts that zero strict violations occurred (without requiring unused fixtures to be checked).
 */
export function assertNoStrictViolations(target: EngineLikeTarget): void {
  const engine = extractEngine(target);
  engine.assertStrict({ failOnUnusedFixtures: false });
}

/**
 * Asserts that all loaded fixtures for the active scenario were exercised at least once.
 */
export function assertAllFixturesUsed(
  target: EngineLikeTarget,
  options: UnusedFixturesOptions = {}
): void {
  const engine = extractEngine(target);
  const unused = engine.getUnusedFixtures(options);
  if (unused.length > 0) {
    const list = unused
      .map((f, idx) => `  ${idx + 1}. ${f.request.method} ${f.request.url} (${f.signature})`)
      .join("\n");
    throw new MockReplayAssertionError(
      `Expected all recorded fixtures to be used, but ${unused.length} fixture(s) were never requested:\n${list}`,
      { expected: 0, actual: unused.length }
    );
  }
}

/**
 * Asserts full strict mode compliance on the engine or controller.
 */
export function assertStrict(target: EngineLikeTarget, options: AssertStrictOptions = {}): void {
  const engine = extractEngine(target);
  engine.assertStrict(options);
}

/**
 * Asserts that WebSocket and/or SSE real-time sessions were replayed.
 */
export function assertRealtimeReplayed(
  target: EngineLikeTarget,
  kind?: RealtimeKind,
  minCount = 1
): void {
  const engine = extractEngine(target);
  const rtStats = engine.getRealtimeStats();
  const actual =
    kind === "websocket"
      ? rtStats.wsReplayed
      : kind === "sse"
        ? rtStats.sseReplayed
        : rtStats.wsReplayed + rtStats.sseReplayed;
  const label = kind === "websocket" ? "WebSocket" : kind === "sse" ? "SSE" : "real-time";

  if (actual < minCount) {
    throw new MockReplayAssertionError(
      `Expected at least ${minCount} ${label} session replay(s), but observed ${actual}.`,
      { expected: minCount, actual }
    );
  }
}

/**
 * Builds a structured summary snapshot of the harness run for CI reporting and assertions.
 */
export function getTestSummary(target: EngineLikeTarget): TestHarnessSummary {
  const engine = extractEngine(target);
  return {
    mode: engine.getMode(),
    strict: engine.isStrictMode(),
    stats: engine.getStats(),
    realtime: engine.getRealtimeStats(),
    strictViolations: engine.getStrictViolations(),
    unusedFixtures: engine.getUnusedFixtures(),
    totalFixtures: engine.getFixtures().length,
    totalRealtimeSessions: engine.getRealtimeSessions().length
  };
}

/**
 * Formats a TestHarnessSummary into a concise, human-readable CI log report.
 */
export function formatTestSummary(summary: TestHarnessSummary): string {
  const lines = [
    `Mock & Replay Harness Summary (mode: ${summary.mode}, strict: ${summary.strict ? "on" : "off"})`,
    `  HTTP: hits=${summary.stats.hits}, misses=${summary.stats.misses}, recorded=${summary.stats.recorded}, passthrough=${summary.stats.passthrough}`,
    `  Real-Time: wsReplayed=${summary.realtime.wsReplayed}, wsMisses=${summary.realtime.wsMisses}, sseReplayed=${summary.realtime.sseReplayed}, sseMisses=${summary.realtime.sseMisses}`,
    `  Fixtures: total=${summary.totalFixtures}, unused=${summary.unusedFixtures.length}, realtimeSessions=${summary.totalRealtimeSessions}`,
    `  Strict Violations: ${summary.strictViolations.length}`
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Vitest-compatible `expect.extend()` Custom Matchers
// ---------------------------------------------------------------------------

export interface ExpectMatcherResult {
  pass: boolean;
  message: () => string;
  actual?: unknown;
  expected?: unknown;
}

export type ExpectMatcherFn = (received: unknown, ...args: unknown[]) => ExpectMatcherResult;

export interface ExpectLike {
  extend(matchers: Record<string, ExpectMatcherFn>): void;
}

export interface MockReplayCustomMatchers {
  toHaveReplayed(
    received: EngineLikeTarget,
    matcher: RequestAssertionMatcher,
    options?: Omit<RequestCountAssertionOptions, "type">
  ): ExpectMatcherResult;
  toHaveRequested(
    received: EngineLikeTarget,
    matcher: RequestAssertionMatcher,
    options?: RequestCountAssertionOptions
  ): ExpectMatcherResult;
  toHaveNoMissedRequests(received: EngineLikeTarget): ExpectMatcherResult;
  toHaveNoStrictViolations(received: EngineLikeTarget): ExpectMatcherResult;
  toHaveUsedAllFixtures(
    received: EngineLikeTarget,
    options?: UnusedFixturesOptions
  ): ExpectMatcherResult;
  toHaveReplayedRealtime(
    received: EngineLikeTarget,
    kind?: RealtimeKind,
    minCount?: number
  ): ExpectMatcherResult;
}

function evaluateCountMatch(
  count: number,
  options: RequestCountAssertionOptions
): { pass: boolean; expectationText: string } {
  if (options.times !== undefined) {
    return {
      pass: count === options.times,
      expectationText: `exactly ${options.times} time(s)`
    };
  }
  const minOk = options.minTimes === undefined || count >= options.minTimes;
  const maxOk = options.maxTimes === undefined || count <= options.maxTimes;
  if (options.minTimes !== undefined || options.maxTimes !== undefined) {
    const bounds: string[] = [];
    if (options.minTimes !== undefined) bounds.push(`at least ${options.minTimes}`);
    if (options.maxTimes !== undefined) bounds.push(`at most ${options.maxTimes}`);
    return {
      pass: minOk && maxOk,
      expectationText: `${bounds.join(" and ")} time(s)`
    };
  }
  return {
    pass: count > 0,
    expectationText: "at least 1 time(s)"
  };
}

/**
 * Reusable Vitest-compatible custom matchers for `expect.extend(mockReplayMatchers)`.
 */
export const mockReplayMatchers: MockReplayCustomMatchers = {
  toHaveReplayed(received, matcher, options = {}) {
    const { all, matched } = getFilteredMatches(received, matcher, {
      ...options,
      type: "replay"
    });
    const { pass, expectationText } = evaluateCountMatch(matched.length, options);
    const label = describeMatcher(matcher);
    return {
      pass,
      actual: matched.length,
      expected: options.times ?? options.minTimes ?? 1,
      message: () =>
        pass
          ? `Expected harness NOT to have replayed ${label} (${expectationText}), but observed ${matched.length}.`
          : `Expected harness to have replayed ${label} (${expectationText}), but observed ${matched.length}.\nObserved interactions:\n${formatHistoryPreview(all)}`
    };
  },

  toHaveRequested(received, matcher, options = {}) {
    const { all, matched } = getFilteredMatches(received, matcher, options);
    const { pass, expectationText } = evaluateCountMatch(matched.length, options);
    const label = describeMatcher(matcher);
    return {
      pass,
      actual: matched.length,
      expected: options.times ?? options.minTimes ?? 1,
      message: () =>
        pass
          ? `Expected harness NOT to have requested ${label} (${expectationText}), but observed ${matched.length}.`
          : `Expected harness to have requested ${label} (${expectationText}), but observed ${matched.length}.\nObserved interactions:\n${formatHistoryPreview(all)}`
    };
  },

  toHaveNoMissedRequests(received) {
    const engine = extractEngine(received);
    const stats = engine.getStats();
    const rtStats = engine.getRealtimeStats();
    const totalMisses = stats.misses + rtStats.wsMisses + rtStats.sseMisses;
    const pass = totalMisses === 0;
    return {
      pass,
      actual: totalMisses,
      expected: 0,
      message: () =>
        pass
          ? "Expected harness to have at least one missed request, but observed 0 misses."
          : `Expected zero missed requests, but observed ${stats.misses} HTTP, ${rtStats.wsMisses} WebSocket, and ${rtStats.sseMisses} SSE miss(es).`
    };
  },

  toHaveNoStrictViolations(received) {
    const engine = extractEngine(received);
    const violations = engine.getStrictViolations();
    const pass = violations.length === 0;
    return {
      pass,
      actual: violations.length,
      expected: 0,
      message: () =>
        pass
          ? "Expected harness to have strict violations, but observed 0."
          : `Expected zero strict violations, but observed ${violations.length}:\n${violations
              .map((v, i) => `  ${i + 1}. [${v.kind}] ${v.message}`)
              .join("\n")}`
    };
  },

  toHaveUsedAllFixtures(received, options = {}) {
    const engine = extractEngine(received);
    const unused = engine.getUnusedFixtures(options);
    const pass = unused.length === 0;
    return {
      pass,
      actual: unused.length,
      expected: 0,
      message: () =>
        pass
          ? "Expected some fixtures to remain unused, but all fixtures were exercised."
          : `Expected all fixtures to be used, but ${unused.length} remained unused:\n${unused
              .map((f, i) => `  ${i + 1}. ${f.request.method} ${f.request.url}`)
              .join("\n")}`
    };
  },

  toHaveReplayedRealtime(received, kind, minCount = 1) {
    const engine = extractEngine(received);
    const rtStats = engine.getRealtimeStats();
    const actual =
      kind === "websocket"
        ? rtStats.wsReplayed
        : kind === "sse"
          ? rtStats.sseReplayed
          : rtStats.wsReplayed + rtStats.sseReplayed;
    const pass = actual >= minCount;
    const label = kind === "websocket" ? "WebSocket" : kind === "sse" ? "SSE" : "real-time";
    return {
      pass,
      actual,
      expected: minCount,
      message: () =>
        pass
          ? `Expected fewer than ${minCount} ${label} replay(s), but observed ${actual}.`
          : `Expected at least ${minCount} ${label} replay(s), but observed ${actual}.`
    };
  }
};

/**
 * Registers `mockReplayMatchers` on a Vitest `expect` instance.
 */
export function registerMockReplayMatchers(expectObj: ExpectLike): void {
  expectObj.extend(mockReplayMatchers as unknown as Record<string, ExpectMatcherFn>);
}
