/**
 * Deterministic Chaos Engineering Engine for Mock & Replay Harness.
 * Supports predefined & custom network profiles, network failure injection,
 * HTTP error injection with consecutive-failure & recovery rules, malformed
 * response simulation, prioritized chaos scenarios, and seeded reproducibility.
 * Disabled by default; browser-safe with zero Node.js built-ins.
 */

import { shouldInterceptUrl } from "../normalize.js";
import { cloneDeep, isPlainObject } from "../shared.js";
import {
  MockReplayChaosError,
  MockReplayConfigError,
  type ChaosEvent,
  type ChaosFaultType,
  type ChaosHttpErrorConfig,
  type ChaosLatencyConfig,
  type ChaosMalformedConfig,
  type ChaosOptions,
  type ChaosScenario,
  type ChaosScenarioInput,
  type ChaosStats,
  type NetworkFailureType,
  type NetworkProfileConfig,
  type NetworkProfileName,
  type NormalizedChaosConfig,
  type NormalizedNetworkProfile,
  type ProtocolName,
  type RealtimeEvent,
  type RealtimeKind,
  type RecordedResponse,
  type RequestInput,
  type UrlPattern
} from "../types.js";
import {
  VALID_MALFORMED_TYPES,
  applyMalformedRealtimeEvent,
  applyMalformedResponse
} from "./malformed.js";
import { SeededRandom } from "./prng.js";
import {
  NETWORK_PROFILE_NAMES,
  NETWORK_PROFILES,
  computeSimulatedDelayMs,
  estimatePayloadBytes,
  resolveNetworkProfile
} from "./profiles.js";

export const VALID_CHAOS_FAULT_TYPES: readonly ChaosFaultType[] = Object.freeze([
  "network-failure",
  "http-error",
  "malformed-response",
  "latency",
  "network-profile"
]);

export const VALID_NETWORK_FAILURE_TYPES: readonly NetworkFailureType[] = Object.freeze([
  "disconnect",
  "connection-reset",
  "abort",
  "timeout",
  "intermittent",
  "dns-failure",
  "random-network"
]);

const RANDOM_FAILURE_POOL: readonly NetworkFailureType[] = Object.freeze([
  "disconnect",
  "connection-reset",
  "abort",
  "timeout",
  "dns-failure"
]);

export const DEFAULT_HTTP_ERROR_STATUS_TEXT: Readonly<Record<number, string>> = Object.freeze({
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout"
});

interface FailureDescriptor {
  code: string;
  message: string;
}

const NETWORK_FAILURE_DESCRIPTORS: Readonly<
  Record<Exclude<NetworkFailureType, "random-network">, FailureDescriptor>
> = Object.freeze({
  disconnect: {
    code: "ERR_INTERNET_DISCONNECTED",
    message: "Network disconnected unexpectedly"
  },
  "connection-reset": {
    code: "ECONNRESET",
    message: "Connection reset by peer (ECONNRESET)"
  },
  abort: {
    code: "ECONNABORTED",
    message: "Request aborted unexpectedly"
  },
  timeout: {
    code: "ETIMEDOUT",
    message: "Network connection timed out"
  },
  intermittent: {
    code: "ERR_INTERMITTENT_CONNECTIVITY",
    message: "Intermittent network connectivity loss"
  },
  "dns-failure": {
    code: "ENOTFOUND",
    message: "DNS resolution failed (ENOTFOUND)"
  }
});

export interface ChaosHttpDecision {
  applied: boolean;
  requestDelayMs: number;
  responseDelayMs: number;
  timeoutMs: number | null;
  bandwidthBytesPerSec: number | null;
  jitterMs: number;
  networkError?: MockReplayChaosError;
  httpErrorResponse?: RecordedResponse;
  malformed?: ChaosMalformedConfig;
  scenarioId?: string;
  scenarioName?: string;
  event?: ChaosEvent;
}

export interface ChaosRealtimeDecision {
  applied: boolean;
  delayMs: number;
  networkError?: MockReplayChaosError;
  closeCode?: number;
  closeReason?: string;
  malformed?: ChaosMalformedConfig;
  scenarioId?: string;
  scenarioName?: string;
  event?: ChaosEvent;
}

interface ScenarioInternalState {
  scenario: ChaosScenario;
  consecutiveCount: number;
  recoveryRemaining: number;
}

function validateUrlPatterns(
  raw: UrlPattern | UrlPattern[] | undefined,
  field: string
): UrlPattern[] | undefined {
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  for (const item of list) {
    if (typeof item !== "string" && !(item instanceof RegExp)) {
      throw new MockReplayConfigError(
        `"${field}" must be a string, RegExp, or array of strings/RegExps.`,
        field
      );
    }
  }
  return [...list];
}

function validateScenarioInput(input: ChaosScenarioInput, autoId: string): ChaosScenario {
  if (!isPlainObject(input)) {
    throw new MockReplayConfigError("Chaos scenario must be a plain object.", "chaos.scenarios");
  }
  if (typeof input.name !== "string" || input.name.trim() === "") {
    throw new MockReplayConfigError(
      'Chaos scenario "name" must be a non-empty string.',
      "chaos.scenarios.name"
    );
  }
  if (!VALID_CHAOS_FAULT_TYPES.includes(input.type)) {
    throw new MockReplayConfigError(
      `Chaos scenario "type" must be one of: ${VALID_CHAOS_FAULT_TYPES.join(", ")}.`,
      "chaos.scenarios.type"
    );
  }

  const probability = input.probability ?? 1;
  if (
    typeof probability !== "number" ||
    Number.isNaN(probability) ||
    probability < 0 ||
    probability > 1
  ) {
    throw new MockReplayConfigError(
      `Chaos scenario "probability" must be a number between 0 and 1.`,
      "chaos.scenarios.probability"
    );
  }

  const priority = input.priority ?? 0;
  if (typeof priority !== "number" || Number.isNaN(priority)) {
    throw new MockReplayConfigError(
      `Chaos scenario "priority" must be a number.`,
      "chaos.scenarios.priority"
    );
  }

  const durationMs = input.durationMs ?? null;
  if (
    durationMs !== null &&
    (typeof durationMs !== "number" || Number.isNaN(durationMs) || durationMs <= 0)
  ) {
    throw new MockReplayConfigError(
      `Chaos scenario "durationMs" must be a positive number or null.`,
      "chaos.scenarios.durationMs"
    );
  }

  const maxExecutions = input.maxExecutions ?? null;
  if (
    maxExecutions !== null &&
    (typeof maxExecutions !== "number" || !Number.isInteger(maxExecutions) || maxExecutions <= 0)
  ) {
    throw new MockReplayConfigError(
      `Chaos scenario "maxExecutions" must be a positive integer or null.`,
      "chaos.scenarios.maxExecutions"
    );
  }

  const url = validateUrlPatterns(input.url, "chaos.scenarios.url");

  let methods: string[] | undefined;
  if (input.methods !== undefined) {
    if (!Array.isArray(input.methods) || input.methods.some((m) => typeof m !== "string")) {
      throw new MockReplayConfigError(
        `Chaos scenario "methods" must be an array of HTTP method strings.`,
        "chaos.scenarios.methods"
      );
    }
    methods = input.methods.map((m) => m.toUpperCase());
  }

  let protocols: Array<ProtocolName | RealtimeKind> | undefined;
  if (input.protocols !== undefined) {
    if (!Array.isArray(input.protocols) || input.protocols.some((p) => typeof p !== "string")) {
      throw new MockReplayConfigError(
        `Chaos scenario "protocols" must be an array of protocol names.`,
        "chaos.scenarios.protocols"
      );
    }
    protocols = [...input.protocols];
  }

  if (input.type === "network-failure") {
    const nf = input.networkFailure ?? "disconnect";
    if (!VALID_NETWORK_FAILURE_TYPES.includes(nf)) {
      throw new MockReplayConfigError(
        `Chaos scenario "networkFailure" must be one of: ${VALID_NETWORK_FAILURE_TYPES.join(", ")}.`,
        "chaos.scenarios.networkFailure"
      );
    }
  }

  let httpError: ChaosHttpErrorConfig | undefined;
  if (input.type === "http-error") {
    const rawErr = input.httpError ?? { status: 500 };
    if (
      !isPlainObject(rawErr) ||
      typeof rawErr.status !== "number" ||
      !Number.isInteger(rawErr.status) ||
      rawErr.status < 100 ||
      rawErr.status > 599
    ) {
      throw new MockReplayConfigError(
        `Chaos scenario "httpError.status" must be a valid HTTP status code (100-599).`,
        "chaos.scenarios.httpError.status"
      );
    }
    httpError = {
      ...rawErr,
      ...(rawErr.headers ? { headers: { ...rawErr.headers } } : {}),
      ...(rawErr.body !== undefined ? { body: cloneDeep(rawErr.body) } : {})
    };
  }

  let malformed: ChaosMalformedConfig | undefined;
  if (input.type === "malformed-response") {
    const rawMal = input.malformed ?? { type: "invalid-json" };
    if (!isPlainObject(rawMal) || !VALID_MALFORMED_TYPES.includes(rawMal.type)) {
      throw new MockReplayConfigError(
        `Chaos scenario "malformed.type" must be one of: ${VALID_MALFORMED_TYPES.join(", ")}.`,
        "chaos.scenarios.malformed.type"
      );
    }
    malformed = {
      ...rawMal,
      ...(rawMal.fields ? { fields: [...rawMal.fields] } : {}),
      ...(rawMal.headers ? { headers: { ...rawMal.headers } } : {})
    };
  }

  let latency: ChaosLatencyConfig | undefined;
  if (input.type === "latency") {
    const rawLat = input.latency ?? { latencyMs: 500 };
    if (!isPlainObject(rawLat)) {
      throw new MockReplayConfigError(
        `Chaos scenario "latency" must be a plain object.`,
        "chaos.scenarios.latency"
      );
    }
    latency = { ...rawLat };
  }

  const networkProfile =
    input.type === "network-profile"
      ? resolveNetworkProfile(input.networkProfile ?? "slow-3g", "chaos.scenarios.networkProfile")
      : undefined;

  const enabled = input.enabled ?? true;
  if (typeof enabled !== "boolean") {
    throw new MockReplayConfigError(
      `Chaos scenario "enabled" must be a boolean.`,
      "chaos.scenarios.enabled"
    );
  }

  const id = typeof input.id === "string" && input.id.trim() !== "" ? input.id.trim() : autoId;

  return {
    id,
    name: input.name.trim(),
    description: typeof input.description === "string" ? input.description : "",
    enabled,
    url,
    methods,
    protocols,
    type: input.type,
    probability,
    priority,
    durationMs,
    maxExecutions,
    networkFailure:
      input.type === "network-failure" ? (input.networkFailure ?? "disconnect") : undefined,
    httpError,
    malformed,
    latency,
    networkProfile,
    activatedAt: enabled ? Date.now() : null,
    executions: 0
  };
}

function buildInjectedHttpErrorResponse(cfg: ChaosHttpErrorConfig): RecordedResponse {
  const status = cfg.status;
  const statusText = cfg.statusText ?? DEFAULT_HTTP_ERROR_STATUS_TEXT[status] ?? "Error";
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-mock-replay-chaos": "http-error",
    ...(status === 429 || status === 503 ? { "retry-after": "5" } : {}),
    ...(cfg.headers
      ? Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k.toLowerCase(), v]))
      : {})
  };
  const body =
    cfg.body !== undefined
      ? cloneDeep(cfg.body)
      : {
          error: statusText,
          status,
          injectedBy: "mock-replay-harness"
        };

  return {
    status,
    statusText,
    headers,
    body,
    contentType: headers["content-type"]
  };
}

/**
 * Isolated, deterministic Chaos Engineering engine attached to a MockReplayEngine.
 */
export class ChaosEngine {
  private _enabled: boolean;
  private _networkProfile: NormalizedNetworkProfile;
  private readonly _rng: SeededRandom;
  private readonly _scenarios: ScenarioInternalState[] = [];
  private readonly _onChaosEvent?: (event: ChaosEvent) => void;
  private _events: ChaosEvent[] = [];
  private _scenarioCounter = 0;
  private _eventCounter = 0;
  private readonly _maxEvents = 250;
  private readonly _baseUrl?: string;

  private _stats = {
    totalEvaluated: 0,
    totalInjected: 0,
    networkFailures: 0,
    httpErrors: 0,
    malformedResponses: 0,
    latencyInjections: 0
  };

  constructor(config: ChaosOptions | NormalizedChaosConfig = {}, baseUrl?: string) {
    const normalized = normalizeChaosConfig({ chaos: config });
    this._enabled = normalized.enabled;
    this._networkProfile = { ...normalized.networkProfile };
    this._rng = new SeededRandom(normalized.seed);
    this._onChaosEvent = normalized.onChaosEvent;
    this._baseUrl = baseUrl;

    for (const scenarioInput of normalized.scenarios) {
      this.addScenario(scenarioInput);
    }
  }

  isEnabled(): boolean {
    return this._enabled;
  }

  enable(): void {
    this._enabled = true;
  }

  disable(): void {
    this._enabled = false;
  }

  setSeed(seed: number | string | null): void {
    this._rng.setSeed(seed);
  }

  getSeed(): number | string | null {
    return this._rng.getSeed();
  }

  setNetworkProfile(profile: NetworkProfileName | NetworkProfileConfig): NormalizedNetworkProfile {
    this._networkProfile = resolveNetworkProfile(profile, "chaos.networkProfile");
    return this.getNetworkProfile();
  }

  getNetworkProfile(): NormalizedNetworkProfile {
    return { ...this._networkProfile };
  }

  listNetworkProfiles(): NormalizedNetworkProfile[] {
    return NETWORK_PROFILE_NAMES.map((name) => ({ ...NETWORK_PROFILES[name] }));
  }

  clearScenarios(): void {
    this._scenarios.length = 0;
  }

  addScenario(input: ChaosScenarioInput): ChaosScenario {
    const autoId = `chaos-${++this._scenarioCounter}`;
    const scenario = validateScenarioInput(input, autoId);
    const existingIdx = this._scenarios.findIndex((s) => s.scenario.id === scenario.id);
    const entry: ScenarioInternalState = {
      scenario,
      consecutiveCount: 0,
      recoveryRemaining: 0
    };
    if (existingIdx >= 0) {
      this._scenarios[existingIdx] = entry;
    } else {
      this._scenarios.push(entry);
    }
    return this._cloneScenario(scenario);
  }

  updateScenario(idOrName: string, patch: Partial<ChaosScenarioInput>): ChaosScenario | null {
    const found = this._findState(idOrName);
    if (!found) return null;
    const prev = found.scenario;
    const merged: ChaosScenarioInput = {
      id: prev.id,
      name: patch.name ?? prev.name,
      description: patch.description ?? prev.description,
      enabled: patch.enabled ?? prev.enabled,
      url: patch.url !== undefined ? patch.url : prev.url,
      methods: patch.methods !== undefined ? patch.methods : prev.methods,
      protocols: patch.protocols !== undefined ? patch.protocols : prev.protocols,
      type: patch.type ?? prev.type,
      probability: patch.probability ?? prev.probability,
      priority: patch.priority ?? prev.priority,
      durationMs: patch.durationMs !== undefined ? patch.durationMs : prev.durationMs,
      maxExecutions: patch.maxExecutions !== undefined ? patch.maxExecutions : prev.maxExecutions,
      networkFailure: patch.networkFailure ?? prev.networkFailure,
      httpError: patch.httpError ?? prev.httpError,
      malformed: patch.malformed ?? prev.malformed,
      latency: patch.latency ?? prev.latency,
      networkProfile: patch.networkProfile ?? prev.networkProfile
    };
    const updated = validateScenarioInput(merged, prev.id);
    updated.executions = prev.executions;
    found.scenario = updated;
    found.consecutiveCount = 0;
    found.recoveryRemaining = 0;
    return this._cloneScenario(updated);
  }

  removeScenario(idOrName: string): boolean {
    const idx = this._scenarios.findIndex(
      (s) => s.scenario.id === idOrName || s.scenario.name === idOrName
    );
    if (idx < 0) return false;
    this._scenarios.splice(idx, 1);
    return true;
  }

  getScenario(idOrName: string): ChaosScenario | null {
    const found = this._findState(idOrName);
    return found ? this._cloneScenario(found.scenario) : null;
  }

  listScenarios(): ChaosScenario[] {
    return this._scenarios.map((s) => this._cloneScenario(s.scenario));
  }

  activateScenario(idOrName: string): boolean {
    const found = this._findState(idOrName);
    if (!found) return false;
    found.scenario.enabled = true;
    found.scenario.activatedAt = Date.now();
    return true;
  }

  deactivateScenario(idOrName: string): boolean {
    const found = this._findState(idOrName);
    if (!found) return false;
    found.scenario.enabled = false;
    found.scenario.activatedAt = null;
    return true;
  }

  reset(): void {
    this._rng.reset();
    this._events = [];
    this._stats = {
      totalEvaluated: 0,
      totalInjected: 0,
      networkFailures: 0,
      httpErrors: 0,
      malformedResponses: 0,
      latencyInjections: 0
    };
    for (const item of this._scenarios) {
      item.scenario.executions = 0;
      item.consecutiveCount = 0;
      item.recoveryRemaining = 0;
      if (item.scenario.enabled) {
        item.scenario.activatedAt = Date.now();
      }
    }
  }

  getStats(): ChaosStats {
    return {
      enabled: this._enabled,
      seed: this._rng.getSeed(),
      networkProfile: this._networkProfile.name,
      ...this._stats,
      activeScenarios: this._scenarios.filter((s) => s.scenario.enabled).length
    };
  }

  getEvents(limit?: number): ChaosEvent[] {
    if (limit !== undefined && limit >= 0) {
      return this._events.slice(-limit).map((e) => ({ ...e }));
    }
    return this._events.map((e) => ({ ...e }));
  }

  clearEvents(): void {
    this._events = [];
  }

  /**
   * Evaluates chaos rules and active network profile for an HTTP request.
   * When chaos is disabled, returns a fast no-op decision with zero overhead.
   */
  evaluateHttp(
    request: RequestInput,
    protocol: ProtocolName = "rest",
    now = Date.now()
  ): ChaosHttpDecision {
    const noop: ChaosHttpDecision = {
      applied: false,
      requestDelayMs: 0,
      responseDelayMs: 0,
      timeoutMs: null,
      bandwidthBytesPerSec: null,
      jitterMs: 0
    };

    if (!this._enabled) {
      return noop;
    }

    this._stats.totalEvaluated += 1;
    const method = (request.method || "GET").toUpperCase();
    const url = request.url;
    const reqBytes = estimatePayloadBytes(request.body);

    // 1. Check active scenarios sorted by priority descending (stable order)
    const matchedState = this._selectMatchingScenario(url, method, protocol, now);
    let activeProfile = this._networkProfile;

    if (matchedState) {
      const sc = matchedState.scenario;
      sc.executions += 1;

      if (sc.type === "network-profile" && sc.networkProfile) {
        activeProfile = sc.networkProfile;
      } else if (sc.type === "network-failure") {
        const failureType = this._resolveNetworkFailureType(sc.networkFailure!);
        const err = this._createNetworkError(failureType, url, protocol, method, sc.name);
        const event = this._recordEvent({
          kind: "network-failure",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol,
          method,
          url,
          failureType,
          detail: err.message
        });
        this._stats.totalInjected += 1;
        this._stats.networkFailures += 1;
        return {
          ...noop,
          applied: true,
          networkError: err,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      } else if (sc.type === "http-error" && sc.httpError) {
        const shouldFail = this._evaluateConsecutiveRecovery(matchedState, sc.httpError);
        if (shouldFail) {
          const response = buildInjectedHttpErrorResponse(sc.httpError);
          const profileDelayMs =
            computeSimulatedDelayMs(
              activeProfile.requestLatencyMs,
              activeProfile.jitterMs,
              activeProfile.bandwidthBytesPerSec,
              reqBytes,
              this._rng
            ) +
            computeSimulatedDelayMs(
              activeProfile.responseLatencyMs,
              activeProfile.jitterMs,
              null,
              0,
              this._rng
            );
          const event = this._recordEvent({
            kind: "http-error",
            scenarioId: sc.id,
            scenarioName: sc.name,
            protocol,
            method,
            url,
            status: response.status,
            ...(profileDelayMs > 0 ? { delayMs: profileDelayMs } : {}),
            detail: `Injected HTTP ${response.status} ${response.statusText || ""}`.trim()
          });
          this._stats.totalInjected += 1;
          this._stats.httpErrors += 1;
          return {
            ...noop,
            applied: true,
            requestDelayMs: profileDelayMs,
            httpErrorResponse: response,
            scenarioId: sc.id,
            scenarioName: sc.name,
            event
          };
        }
      } else if (sc.type === "malformed-response" && sc.malformed) {
        const profileReqDelayMs = computeSimulatedDelayMs(
          activeProfile.requestLatencyMs,
          activeProfile.jitterMs,
          activeProfile.bandwidthBytesPerSec,
          reqBytes,
          this._rng
        );
        const profileResDelayMs = computeSimulatedDelayMs(
          activeProfile.responseLatencyMs,
          activeProfile.jitterMs,
          null,
          0,
          this._rng
        );
        const event = this._recordEvent({
          kind: "malformed-response",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol,
          method,
          url,
          malformedType: sc.malformed.type,
          detail: `Injected malformed response (${sc.malformed.type})`
        });
        this._stats.totalInjected += 1;
        this._stats.malformedResponses += 1;
        return {
          ...noop,
          applied: true,
          requestDelayMs: profileReqDelayMs,
          responseDelayMs: profileResDelayMs,
          timeoutMs: activeProfile.timeoutMs,
          bandwidthBytesPerSec: activeProfile.bandwidthBytesPerSec,
          jitterMs: activeProfile.jitterMs,
          malformed: sc.malformed,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      } else if (sc.type === "latency" && sc.latency) {
        const lat = sc.latency;
        const reqBase =
          lat.requestLatencyMs !== undefined
            ? lat.requestLatencyMs
            : lat.latencyMs !== undefined
              ? Math.floor(lat.latencyMs / 2)
              : 0;
        const resBase =
          lat.responseLatencyMs !== undefined
            ? lat.responseLatencyMs
            : lat.latencyMs !== undefined
              ? lat.latencyMs - Math.floor(lat.latencyMs / 2)
              : 0;
        const jitter = lat.jitterMs ?? 0;
        const bw = lat.bandwidthBytesPerSec ?? null;
        const timeoutMs = lat.timeoutMs ?? null;

        const requestDelayMs = computeSimulatedDelayMs(reqBase, jitter, bw, reqBytes, this._rng);
        const responseDelayMs = computeSimulatedDelayMs(resBase, jitter, null, 0, this._rng);

        if (timeoutMs !== null && requestDelayMs + responseDelayMs > timeoutMs) {
          const err = this._createNetworkError("timeout", url, protocol, method, sc.name);
          const event = this._recordEvent({
            kind: "network-failure",
            scenarioId: sc.id,
            scenarioName: sc.name,
            protocol,
            method,
            url,
            failureType: "timeout",
            delayMs: timeoutMs,
            detail: `Simulated latency (${requestDelayMs + responseDelayMs}ms) exceeded timeout (${timeoutMs}ms)`
          });
          this._stats.totalInjected += 1;
          this._stats.networkFailures += 1;
          return {
            ...noop,
            applied: true,
            requestDelayMs: timeoutMs,
            timeoutMs,
            networkError: err,
            scenarioId: sc.id,
            scenarioName: sc.name,
            event
          };
        }

        const event = this._recordEvent({
          kind: "latency",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol,
          method,
          url,
          delayMs: requestDelayMs + responseDelayMs,
          detail: `Injected latency (${requestDelayMs}ms req / ${responseDelayMs}ms res)`
        });
        this._stats.totalInjected += 1;
        this._stats.latencyInjections += 1;
        return {
          applied: true,
          requestDelayMs,
          responseDelayMs,
          timeoutMs,
          bandwidthBytesPerSec: bw,
          jitterMs: jitter,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      }
    }

    // 2. Apply active network profile (global or scenario-overridden)
    const matchedId = matchedState ? matchedState.scenario.id : undefined;
    const matchedName = matchedState ? matchedState.scenario.name : undefined;

    if (activeProfile.offline) {
      const err = this._createNetworkError("disconnect", url, protocol, method, matchedName);
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: matchedId,
        scenarioName: matchedName,
        protocol,
        method,
        url,
        failureType: "disconnect",
        detail: `Network profile "${activeProfile.name}" is offline`
      });
      this._stats.totalInjected += 1;
      this._stats.networkFailures += 1;
      return {
        ...noop,
        applied: true,
        networkError: err,
        scenarioId: matchedId,
        scenarioName: matchedName,
        event
      };
    }

    if (
      activeProfile.intermittentDropProbability > 0 &&
      this._rng.chance(activeProfile.intermittentDropProbability)
    ) {
      const err = this._createNetworkError("intermittent", url, protocol, method, matchedName);
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: matchedId,
        scenarioName: matchedName,
        protocol,
        method,
        url,
        failureType: "intermittent",
        detail: `Intermittent connectivity drop under profile "${activeProfile.name}"`
      });
      this._stats.totalInjected += 1;
      this._stats.networkFailures += 1;
      return {
        ...noop,
        applied: true,
        networkError: err,
        scenarioId: matchedId,
        scenarioName: matchedName,
        event
      };
    }

    const requestDelayMs = computeSimulatedDelayMs(
      activeProfile.requestLatencyMs,
      activeProfile.jitterMs,
      activeProfile.bandwidthBytesPerSec,
      reqBytes,
      this._rng
    );
    const responseDelayMs = computeSimulatedDelayMs(
      activeProfile.responseLatencyMs,
      activeProfile.jitterMs,
      null,
      0,
      this._rng
    );

    if (
      activeProfile.timeoutMs !== null &&
      requestDelayMs + responseDelayMs > activeProfile.timeoutMs
    ) {
      const err = this._createNetworkError("timeout", url, protocol, method, matchedName);
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: matchedId,
        scenarioName: matchedName,
        protocol,
        method,
        url,
        failureType: "timeout",
        delayMs: activeProfile.timeoutMs,
        detail: `Profile "${activeProfile.name}" latency exceeded timeout (${activeProfile.timeoutMs}ms)`
      });
      this._stats.totalInjected += 1;
      this._stats.networkFailures += 1;
      return {
        ...noop,
        applied: true,
        requestDelayMs: activeProfile.timeoutMs,
        timeoutMs: activeProfile.timeoutMs,
        networkError: err,
        scenarioId: matchedId,
        scenarioName: matchedName,
        event
      };
    }

    const hasProfileEffect =
      requestDelayMs > 0 ||
      responseDelayMs > 0 ||
      activeProfile.bandwidthBytesPerSec !== null ||
      activeProfile.timeoutMs !== null;

    if (hasProfileEffect) {
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: matchedId,
        scenarioName: matchedName,
        protocol,
        method,
        url,
        delayMs: requestDelayMs + responseDelayMs,
        detail: `Applied network profile "${activeProfile.name}" (${requestDelayMs + responseDelayMs}ms)`
      });
      this._stats.totalInjected += 1;
      this._stats.latencyInjections += 1;
      return {
        applied: true,
        requestDelayMs,
        responseDelayMs,
        timeoutMs: activeProfile.timeoutMs,
        bandwidthBytesPerSec: activeProfile.bandwidthBytesPerSec,
        jitterMs: activeProfile.jitterMs,
        scenarioId: matchedId,
        scenarioName: matchedName,
        event
      };
    }

    return noop;
  }

  /**
   * Computes additional response transfer delay (bandwidth throttling) + applies malformed
   * response mutations cleanly without mutating stored fixtures.
   */
  applyHttpResponseChaos(
    response: RecordedResponse,
    decision: ChaosHttpDecision
  ): { response: RecordedResponse; extraDelayMs: number; timedOut: boolean } {
    const mutated = decision.malformed
      ? applyMalformedResponse(response, decision.malformed)
      : response;

    const responseBytes = estimatePayloadBytes(mutated.body);
    const bandwidthDelayMs =
      decision.bandwidthBytesPerSec !== null &&
      decision.bandwidthBytesPerSec > 0 &&
      responseBytes > 0
        ? Math.round((responseBytes / decision.bandwidthBytesPerSec) * 1000)
        : 0;

    const totalResponseDelay = decision.responseDelayMs + bandwidthDelayMs;
    const timedOut =
      decision.timeoutMs !== null &&
      decision.requestDelayMs + totalResponseDelay > decision.timeoutMs;

    return {
      response: mutated,
      extraDelayMs: timedOut
        ? Math.max(0, decision.timeoutMs! - decision.requestDelayMs)
        : totalResponseDelay,
      timedOut
    };
  }

  /**
   * Evaluates chaos rules for real-time WebSocket or SSE connections.
   */
  evaluateRealtime(kind: RealtimeKind, url: string, now = Date.now()): ChaosRealtimeDecision {
    const noop: ChaosRealtimeDecision = { applied: false, delayMs: 0 };
    if (!this._enabled) {
      return noop;
    }

    this._stats.totalEvaluated += 1;
    const matchedState = this._selectMatchingScenario(url, undefined, kind, now);
    let activeProfile = this._networkProfile;

    if (matchedState) {
      const sc = matchedState.scenario;
      sc.executions += 1;

      if (sc.type === "network-profile" && sc.networkProfile) {
        activeProfile = sc.networkProfile;
      } else if (sc.type === "network-failure") {
        const failureType = this._resolveNetworkFailureType(sc.networkFailure!);
        const err = this._createNetworkError(failureType, url, kind, undefined, sc.name);
        const event = this._recordEvent({
          kind: "network-failure",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol: kind,
          url,
          failureType,
          detail: err.message
        });
        this._stats.totalInjected += 1;
        this._stats.networkFailures += 1;
        return {
          applied: true,
          delayMs: 0,
          networkError: err,
          closeCode: 1006,
          closeReason: err.message,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      } else if (sc.type === "malformed-response" && sc.malformed) {
        const event = this._recordEvent({
          kind: "malformed-response",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol: kind,
          url,
          malformedType: sc.malformed.type,
          detail: `Injected malformed ${kind.toUpperCase()} stream (${sc.malformed.type})`
        });
        this._stats.totalInjected += 1;
        this._stats.malformedResponses += 1;
        return {
          applied: true,
          delayMs: 0,
          malformed: sc.malformed,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      } else if (sc.type === "latency" && sc.latency) {
        const base =
          sc.latency.latencyMs ??
          (sc.latency.requestLatencyMs ?? 0) + (sc.latency.responseLatencyMs ?? 0);
        const delayMs = computeSimulatedDelayMs(base, sc.latency.jitterMs ?? 0, null, 0, this._rng);
        const event = this._recordEvent({
          kind: "latency",
          scenarioId: sc.id,
          scenarioName: sc.name,
          protocol: kind,
          url,
          delayMs,
          detail: `Injected ${kind.toUpperCase()} latency (${delayMs}ms)`
        });
        this._stats.totalInjected += 1;
        this._stats.latencyInjections += 1;
        return {
          applied: true,
          delayMs,
          scenarioId: sc.id,
          scenarioName: sc.name,
          event
        };
      }
    }

    const rtMatchedId = matchedState ? matchedState.scenario.id : undefined;
    const rtMatchedName = matchedState ? matchedState.scenario.name : undefined;

    if (
      activeProfile.offline ||
      (activeProfile.intermittentDropProbability > 0 &&
        this._rng.chance(activeProfile.intermittentDropProbability))
    ) {
      const failureType: NetworkFailureType = activeProfile.offline ? "disconnect" : "intermittent";
      const err = this._createNetworkError(failureType, url, kind, undefined, rtMatchedName);
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: rtMatchedId,
        scenarioName: rtMatchedName,
        protocol: kind,
        url,
        failureType,
        detail: err.message
      });
      this._stats.totalInjected += 1;
      this._stats.networkFailures += 1;
      return {
        applied: true,
        delayMs: 0,
        networkError: err,
        closeCode: 1006,
        closeReason: err.message,
        scenarioId: rtMatchedId,
        scenarioName: rtMatchedName,
        event
      };
    }

    const delayMs = computeSimulatedDelayMs(
      activeProfile.requestLatencyMs + activeProfile.responseLatencyMs,
      activeProfile.jitterMs,
      null,
      0,
      this._rng
    );
    if (delayMs > 0) {
      const event = this._recordEvent({
        kind: "network-profile",
        scenarioId: rtMatchedId,
        scenarioName: rtMatchedName,
        protocol: kind,
        url,
        delayMs,
        detail: `Applied network profile "${activeProfile.name}" to ${kind.toUpperCase()} (${delayMs}ms)`
      });
      this._stats.totalInjected += 1;
      this._stats.latencyInjections += 1;
      return {
        applied: true,
        delayMs,
        scenarioId: rtMatchedId,
        scenarioName: rtMatchedName,
        event
      };
    }

    return noop;
  }

  /**
   * Mutates a batch of real-time events when malformed chaos is active for a stream.
   */
  applyRealtimeMalformedEvents(
    events: readonly RealtimeEvent[],
    config: ChaosMalformedConfig
  ): RealtimeEvent[] {
    return events.map((ev) => {
      if (ev.type === "message" || ev.type === "event") {
        return applyMalformedRealtimeEvent(ev, config);
      }
      return { ...ev };
    });
  }

  private _findState(idOrName: string): ScenarioInternalState | undefined {
    return this._scenarios.find((s) => s.scenario.id === idOrName || s.scenario.name === idOrName);
  }

  private _cloneScenario(s: ChaosScenario): ChaosScenario {
    return {
      ...s,
      ...(s.url ? { url: [...s.url] } : {}),
      ...(s.methods ? { methods: [...s.methods] } : {}),
      ...(s.protocols ? { protocols: [...s.protocols] } : {}),
      ...(s.httpError ? { httpError: cloneDeep(s.httpError) } : {}),
      ...(s.malformed ? { malformed: cloneDeep(s.malformed) } : {}),
      ...(s.latency ? { latency: { ...s.latency } } : {}),
      ...(s.networkProfile ? { networkProfile: { ...s.networkProfile } } : {})
    };
  }

  private _selectMatchingScenario(
    url: string,
    method: string | undefined,
    protocol: ProtocolName | RealtimeKind,
    now: number
  ): ScenarioInternalState | null {
    const eligible = this._scenarios
      .filter((state) => {
        const sc = state.scenario;
        if (!sc.enabled) return false;
        if (sc.maxExecutions !== null && sc.executions >= sc.maxExecutions) return false;
        if (sc.durationMs !== null && sc.activatedAt !== null && sc.activatedAt !== undefined) {
          if (now - sc.activatedAt > sc.durationMs) {
            return false;
          }
        }
        if (sc.url && !shouldInterceptUrl(url, sc.url, undefined, this._baseUrl)) {
          return false;
        }
        if (sc.methods && method && !sc.methods.includes(method.toUpperCase())) {
          return false;
        }
        if (sc.protocols && !sc.protocols.includes(protocol)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.scenario.priority - a.scenario.priority);

    for (const candidate of eligible) {
      if (this._rng.chance(candidate.scenario.probability)) {
        return candidate;
      }
    }
    return null;
  }

  private _evaluateConsecutiveRecovery(
    state: ScenarioInternalState,
    cfg: ChaosHttpErrorConfig
  ): boolean {
    if (cfg.consecutiveFailures === undefined || cfg.consecutiveFailures <= 0) {
      return true;
    }
    if (state.recoveryRemaining > 0) {
      state.recoveryRemaining -= 1;
      return false;
    }
    if (state.consecutiveCount < cfg.consecutiveFailures) {
      state.consecutiveCount += 1;
      return true;
    }
    if (cfg.recoveryAfter !== undefined && cfg.recoveryAfter > 0) {
      state.consecutiveCount = 0;
      state.recoveryRemaining = cfg.recoveryAfter - 1;
      return false;
    }
    return false;
  }

  private _resolveNetworkFailureType(
    type: NetworkFailureType
  ): Exclude<NetworkFailureType, "random-network"> {
    if (type === "random-network") {
      return this._rng.pick(RANDOM_FAILURE_POOL) as Exclude<NetworkFailureType, "random-network">;
    }
    return type;
  }

  private _createNetworkError(
    failureType: Exclude<NetworkFailureType, "random-network">,
    url: string,
    protocol: ProtocolName | RealtimeKind,
    method?: string,
    scenarioName?: string
  ): MockReplayChaosError {
    const desc = NETWORK_FAILURE_DESCRIPTORS[failureType];
    return new MockReplayChaosError(`${desc.message} for ${method ? `${method} ` : ""}${url}`, {
      faultType: failureType,
      failureCode: desc.code,
      scenarioName,
      url,
      method,
      protocol
    });
  }

  private _recordEvent(input: Omit<ChaosEvent, "id" | "timestamp">): ChaosEvent {
    const event: ChaosEvent = {
      id: `ce-${++this._eventCounter}`,
      timestamp: new Date().toISOString(),
      ...input
    };
    this._events.push(event);
    if (this._events.length > this._maxEvents) {
      this._events.shift();
    }
    this._onChaosEvent?.(event);
    return event;
  }
}

export function normalizeChaosConfig(
  options: { chaos?: boolean | ChaosOptions } = {}
): NormalizedChaosConfig {
  const raw = options.chaos;
  if (raw !== undefined && typeof raw !== "boolean" && !isPlainObject(raw)) {
    throw new MockReplayConfigError(`"chaos" must be a boolean or plain object.`, "chaos");
  }

  const obj: ChaosOptions =
    typeof raw === "boolean" ? { enabled: raw } : isPlainObject(raw) ? raw : {};

  const enabled = obj.enabled ?? false;
  if (typeof enabled !== "boolean") {
    throw new MockReplayConfigError(`"chaos.enabled" must be a boolean.`, "chaos.enabled");
  }

  const seed = obj.seed ?? null;
  if (seed !== null && typeof seed !== "number" && typeof seed !== "string") {
    throw new MockReplayConfigError(
      `"chaos.seed" must be a number, string, or null.`,
      "chaos.seed"
    );
  }

  const networkProfile = resolveNetworkProfile(obj.networkProfile, "chaos.networkProfile");

  const scenarios = obj.scenarios ?? [];
  if (!Array.isArray(scenarios)) {
    throw new MockReplayConfigError(`"chaos.scenarios" must be an array.`, "chaos.scenarios");
  }

  if (obj.onChaosEvent !== undefined && typeof obj.onChaosEvent !== "function") {
    throw new MockReplayConfigError(
      `"chaos.onChaosEvent" must be a function.`,
      "chaos.onChaosEvent"
    );
  }

  return {
    enabled,
    seed,
    networkProfile,
    scenarios: [...scenarios],
    onChaosEvent: obj.onChaosEvent
  };
}
