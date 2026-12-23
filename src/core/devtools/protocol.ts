/**
 * Type-safe, versioned DevTools communication protocol (v1) and controller.
 * Enforces strict action allowlisting, message boundary validation, authorization,
 * sensitive-data redaction, and safe non-destructive live overrides.
 * Browser-safe: zero Node.js built-ins.
 */

import type { MockReplayEngine } from "../engine.js";
import { cloneDeep, isPlainObject } from "../shared.js";
import { getFixtureIdentityKey } from "../strict.js";
import {
  isFixtureEntry,
  isFixtureFileSchema,
  type ActivityEvent,
  type ChaosScenarioInput,
  type ChaosStats,
  type DiffReport,
  type EngineStats,
  type FixtureEntry,
  type FixtureFileSchema,
  type LiveResponseOverride,
  type MockReplayMode,
  type NetworkProfileConfig,
  type NetworkProfileName,
  type NormalizedNetworkProfile,
  type ProtocolName,
  type RealtimeSessionRecord,
  type RealtimeStats,
  type RecordedRequest,
  type RecordedResponse
} from "../types.js";
import type { ActivityFilterOptions } from "./activity.js";
import { compareRequests, compareResponses } from "./diff.js";
import type { ResponseOverridePatch } from "./overrides.js";

export const DEVTOOLS_CHANNEL = "mock-replay-harness:devtools" as const;
export const DEVTOOLS_PROTOCOL_VERSION = 1 as const;

export const DEVTOOLS_ACTIONS = Object.freeze([
  "ping",
  "getStatus",
  "setMode",
  "setScenario",
  "getRecordings",
  "getRecording",
  "importRecordings",
  "exportRecordings",
  "deleteRecording",
  "updateResponseOverride",
  "restoreResponseOverride",
  "restoreAllOverrides",
  "saveOverridePermanently",
  "getChaosState",
  "setChaosEnabled",
  "setChaosSeed",
  "resetChaos",
  "upsertChaosScenario",
  "deleteChaosScenario",
  "toggleChaosScenario",
  "getNetworkProfile",
  "setNetworkProfile",
  "compareResponses",
  "compareRequests",
  "getActivity",
  "clearActivity"
] as const);

export type DevToolsAction = (typeof DEVTOOLS_ACTIONS)[number];

export type DevToolsEventName = "activity" | "status" | "chaos" | "recordings";

export interface DevToolsRequestMessage {
  channel: typeof DEVTOOLS_CHANNEL;
  protocolVersion: number;
  type: "request";
  id: string;
  action: DevToolsAction;
  payload?: Record<string, unknown>;
  token?: string;
}

export interface DevToolsResponseMessage<T = unknown> {
  channel: typeof DEVTOOLS_CHANNEL;
  protocolVersion: typeof DEVTOOLS_PROTOCOL_VERSION;
  type: "response";
  id: string;
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

export interface DevToolsEventMessage<T = unknown> {
  channel: typeof DEVTOOLS_CHANNEL;
  protocolVersion: typeof DEVTOOLS_PROTOCOL_VERSION;
  type: "event";
  event: DevToolsEventName;
  payload: T;
  timestamp: string;
}

export interface DevToolsStoreAdapter {
  save(entry: FixtureEntry): void;
  remove(
    signature: string,
    options?: { sequenceIndex?: number; sessionId?: string | null; scenario?: string | null }
  ): boolean;
  saveRealtimeSession?(session: RealtimeSessionRecord): void;
}

export interface DevToolsControllerOptions {
  store?: DevToolsStoreAdapter | null;
  allowPersistentSaves?: boolean;
  authToken?: string;
  appInfo?: {
    name?: string;
    url?: string;
    runtime?: "browser" | "node";
  };
}

export interface DevToolsRecordingItem {
  key: string;
  signature: string;
  protocol: ProtocolName;
  method: string;
  url: string;
  status: number;
  scenario: string;
  sessionId: string;
  sequenceIndex: number;
  recordedAt: string;
  durationMs?: number;
  overridden: boolean;
  entry: FixtureEntry;
  effectiveEntry: FixtureEntry;
  override: LiveResponseOverride | null;
}

export interface DevToolsStatusSnapshot {
  protocolVersion: typeof DEVTOOLS_PROTOCOL_VERSION;
  connected: true;
  appInfo: {
    name: string;
    url: string;
    runtime: "browser" | "node";
  };
  mode: MockReplayMode;
  scenario: string;
  scenarios: string[];
  strict: boolean;
  allowPersistentSaves: boolean;
  stats: EngineStats;
  realtimeStats: RealtimeStats;
  chaosStats: ChaosStats;
  networkProfile: NormalizedNetworkProfile;
  recordingsCount: number;
  realtimeSessionsCount: number;
  overridesCount: number;
  activityCount: number;
}

export interface DevToolsController {
  readonly protocolVersion: typeof DEVTOOLS_PROTOCOL_VERSION;
  handleMessage(raw: unknown): DevToolsResponseMessage;
  getStatus(): DevToolsStatusSnapshot;
  subscribe(listener: (event: DevToolsEventMessage) => void): () => void;
  destroy(): void;
}

export function isDevToolsMessage(value: unknown): value is { channel: typeof DEVTOOLS_CHANNEL } {
  return isPlainObject(value) && value.channel === DEVTOOLS_CHANNEL;
}

export function validateDevToolsRequest(
  raw: unknown
):
  | { valid: true; request: DevToolsRequestMessage }
  | { valid: false; id: string; error: { code: string; message: string } } {
  if (!isPlainObject(raw)) {
    return {
      valid: false,
      id: "unknown",
      error: { code: "INVALID_MESSAGE", message: "DevTools message must be a plain object." }
    };
  }
  const id = typeof raw.id === "string" && raw.id.trim() !== "" ? raw.id : "unknown";

  if (raw.channel !== DEVTOOLS_CHANNEL || raw.type !== "request") {
    return {
      valid: false,
      id,
      error: { code: "INVALID_ENVELOPE", message: "Invalid DevTools request envelope." }
    };
  }

  if (raw.protocolVersion !== DEVTOOLS_PROTOCOL_VERSION) {
    return {
      valid: false,
      id,
      error: {
        code: "VERSION_MISMATCH",
        message: `Unsupported DevTools protocol version "${String(raw.protocolVersion)}". Expected ${DEVTOOLS_PROTOCOL_VERSION}.`
      }
    };
  }

  if (typeof raw.id !== "string" || raw.id.trim() === "") {
    return {
      valid: false,
      id: "unknown",
      error: {
        code: "MISSING_CORRELATION_ID",
        message: "DevTools request requires a non-empty string id."
      }
    };
  }

  if (typeof raw.action !== "string" || !DEVTOOLS_ACTIONS.includes(raw.action as DevToolsAction)) {
    return {
      valid: false,
      id,
      error: {
        code: "UNKNOWN_ACTION",
        message: `Action "${String(raw.action)}" is not permitted by the DevTools protocol.`
      }
    };
  }

  if (raw.payload !== undefined && !isPlainObject(raw.payload)) {
    return {
      valid: false,
      id,
      error: {
        code: "INVALID_PAYLOAD",
        message: "DevTools request payload must be a plain object."
      }
    };
  }

  return {
    valid: true,
    request: {
      channel: DEVTOOLS_CHANNEL,
      protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
      type: "request",
      id,
      action: raw.action as DevToolsAction,
      payload: raw.payload,
      token: typeof raw.token === "string" ? raw.token : undefined
    }
  };
}

function makeOk<T>(id: string, data: T): DevToolsResponseMessage<T> {
  return {
    channel: DEVTOOLS_CHANNEL,
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    type: "response",
    id,
    ok: true,
    data
  };
}

function makeErr(id: string, code: string, message: string): DevToolsResponseMessage {
  return {
    channel: DEVTOOLS_CHANNEL,
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    type: "response",
    id,
    ok: false,
    error: { code, message }
  };
}

/**
 * Creates a secure, transport-agnostic DevTools protocol controller bound to a MockReplayEngine.
 * Used identically by Standalone DevTools Studio (HTTP+SSE), Vite middleware, and Chrome Extension.
 */
export function createDevToolsController(
  engine: MockReplayEngine,
  options: DevToolsControllerOptions = {}
): DevToolsController {
  const store = options.store ?? null;
  const allowPersistentSaves =
    options.allowPersistentSaves ?? engine.devtoolsConfig.allowPersistentSaves;
  const authToken = options.authToken;
  const appInfo = {
    name: options.appInfo?.name || "Mock & Replay Harness App",
    url: options.appInfo?.url || "",
    runtime: options.appInfo?.runtime || (typeof window !== "undefined" ? "browser" : "node")
  };

  const listeners = new Set<(event: DevToolsEventMessage) => void>();

  const emit = (event: DevToolsEventName, payload: unknown): void => {
    const msg: DevToolsEventMessage = {
      channel: DEVTOOLS_CHANNEL,
      protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
      type: "event",
      event,
      payload,
      timestamp: new Date().toISOString()
    };
    for (const listener of Array.from(listeners)) {
      try {
        listener(msg);
      } catch {
        // Subscriber failure never impacts core harness
      }
    }
  };

  const unsubActivity = engine.activity.subscribe((activityEvent: ActivityEvent) => {
    emit("activity", activityEvent);
  });

  const buildRecordingItem = (entry: FixtureEntry): DevToolsRecordingItem => {
    const safeOriginal = engine.sanitizer.sanitizeFixture(cloneDeep(entry));
    const key = getFixtureIdentityKey(entry);
    const { entry: effectiveRaw, overridden } = engine.overrides.applyOverride(safeOriginal);
    const safeEffective = overridden
      ? engine.sanitizer.sanitizeFixture(effectiveRaw)
      : safeOriginal;
    const rawOverride = engine.overrides.getOverride(key);
    const safeOverride = rawOverride
      ? {
          ...rawOverride,
          ...(rawOverride.headers
            ? { headers: engine.sanitizer.sanitizeHeaders(rawOverride.headers) }
            : {}),
          ...(rawOverride.body !== undefined
            ? { body: engine.sanitizer.sanitizeBody(rawOverride.body) }
            : {})
        }
      : null;

    return {
      key,
      signature: safeOriginal.signature,
      protocol: safeOriginal.protocol || "rest",
      method: safeOriginal.request.method,
      url: safeOriginal.request.url,
      status: safeEffective.response.status,
      scenario: safeOriginal.scenario || "default",
      sessionId: safeOriginal.sessionId || engine.statefulConfig.defaultSessionId,
      sequenceIndex: safeOriginal.sequenceIndex ?? 0,
      recordedAt: safeOriginal.recordedAt,
      ...(typeof safeOriginal.durationMs === "number"
        ? { durationMs: safeOriginal.durationMs }
        : {}),
      overridden,
      entry: safeOriginal,
      effectiveEntry: safeEffective,
      override: safeOverride
    };
  };

  const getStatus = (): DevToolsStatusSnapshot => ({
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    connected: true,
    appInfo,
    mode: engine.getMode(),
    scenario: engine.getScenario(),
    scenarios: engine.listScenarios(),
    strict: engine.isStrictMode(),
    allowPersistentSaves,
    stats: engine.getStats(),
    realtimeStats: engine.getRealtimeStats(),
    chaosStats: engine.chaos.getStats(),
    networkProfile: engine.chaos.getNetworkProfile(),
    recordingsCount: engine.getFixtures().length,
    realtimeSessionsCount: engine.getRealtimeSessions().length,
    overridesCount: engine.overrides.listOverrides().length,
    activityCount: engine.activity.size()
  });

  const findEntryByKey = (key: string): FixtureEntry | null => {
    for (const entry of engine.getFixtures()) {
      if (getFixtureIdentityKey(entry) === key) {
        return entry;
      }
    }
    return null;
  };

  const handleMessage = (raw: unknown): DevToolsResponseMessage => {
    const validated = validateDevToolsRequest(raw);
    if (!validated.valid) {
      return makeErr(validated.id, validated.error.code, validated.error.message);
    }

    const req = validated.request;
    if (authToken && req.token !== authToken) {
      return makeErr(req.id, "UNAUTHORIZED", "Invalid or missing DevTools authorization token.");
    }

    const payload = req.payload ?? {};

    try {
      switch (req.action) {
        case "ping":
          return makeOk(req.id, {
            pong: true,
            protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
            appInfo
          });

        case "getStatus":
          return makeOk(req.id, getStatus());

        case "setMode": {
          engine.setMode(payload.mode as MockReplayMode);
          const status = getStatus();
          emit("status", status);
          return makeOk(req.id, status);
        }

        case "setScenario": {
          engine.setScenario(payload.scenario as string);
          const status = getStatus();
          emit("status", status);
          return makeOk(req.id, status);
        }

        case "getRecordings": {
          let items = engine.getFixtures().map(buildRecordingItem);
          if (typeof payload.protocol === "string" && payload.protocol !== "") {
            items = items.filter((item) => item.protocol === payload.protocol);
          }
          if (typeof payload.method === "string" && payload.method !== "") {
            const m = payload.method.toUpperCase();
            items = items.filter((item) => item.method.toUpperCase() === m);
          }
          if (typeof payload.status === "number") {
            items = items.filter((item) => item.status === payload.status);
          }
          if (typeof payload.search === "string" && payload.search.trim() !== "") {
            const needle = payload.search.trim().toLowerCase();
            items = items.filter(
              (item) =>
                item.url.toLowerCase().includes(needle) ||
                item.signature.toLowerCase().includes(needle)
            );
          }
          const realtimeSessions = engine
            .getRealtimeSessions()
            .map((s) => engine.sanitizer.sanitizeRealtimeSession(cloneDeep(s)));
          return makeOk(req.id, { recordings: items, realtimeSessions });
        }

        case "getRecording": {
          const key = typeof payload.key === "string" ? payload.key : "";
          const found = findEntryByKey(key);
          if (!found) {
            return makeErr(req.id, "NOT_FOUND", `Recording "${key}" was not found.`);
          }
          return makeOk(req.id, buildRecordingItem(found));
        }

        case "importRecordings": {
          const data = payload.data;
          let importedCount = 0;
          let importedRealtime = 0;
          if (isFixtureFileSchema(data)) {
            const validEntries = data.fixtures
              .filter(isFixtureEntry)
              .map((e) => engine.sanitizer.sanitizeFixture(e));
            engine.loadFixtures(validEntries);
            importedCount = validEntries.length;
            if (Array.isArray(data.realtimeSessions)) {
              const safeRt = data.realtimeSessions.map((s) =>
                engine.sanitizer.sanitizeRealtimeSession(s)
              );
              engine.loadRealtimeSessions(safeRt);
              importedRealtime = safeRt.length;
            }
            if (store && allowPersistentSaves && payload.persist === true) {
              for (const entry of validEntries) store.save(entry);
              if (store.saveRealtimeSession && Array.isArray(data.realtimeSessions)) {
                for (const s of data.realtimeSessions) {
                  store.saveRealtimeSession(engine.sanitizer.sanitizeRealtimeSession(s));
                }
              }
            }
          } else if (Array.isArray(data)) {
            const validEntries = data
              .filter(isFixtureEntry)
              .map((e) => engine.sanitizer.sanitizeFixture(e));
            engine.loadFixtures(validEntries);
            importedCount = validEntries.length;
            if (store && allowPersistentSaves && payload.persist === true) {
              for (const entry of validEntries) store.save(entry);
            }
          } else {
            return makeErr(
              req.id,
              "INVALID_IMPORT",
              "Import payload must be a FixtureFileSchema or an array of FixtureEntry items."
            );
          }
          emit("recordings", { importedCount, importedRealtime });
          emit("status", getStatus());
          return makeOk(req.id, { importedCount, importedRealtime });
        }

        case "exportRecordings": {
          const snapshot: FixtureFileSchema = engine.exportFixtures();
          const sanitized: FixtureFileSchema = {
            ...snapshot,
            fixtures: snapshot.fixtures.map((e) => engine.sanitizer.sanitizeFixture(e)),
            ...(snapshot.realtimeSessions
              ? {
                  realtimeSessions: snapshot.realtimeSessions.map((s) =>
                    engine.sanitizer.sanitizeRealtimeSession(s)
                  )
                }
              : {})
          };
          return makeOk(req.id, sanitized);
        }

        case "deleteRecording": {
          if (payload.confirm !== true) {
            return makeErr(
              req.id,
              "CONFIRMATION_REQUIRED",
              "Deleting a recording requires explicit { confirm: true }."
            );
          }
          const key = typeof payload.key === "string" ? payload.key : "";
          const found = findEntryByKey(key);
          if (!found) {
            return makeErr(req.id, "NOT_FOUND", `Recording "${key}" was not found.`);
          }
          engine.removeFixtureByKey(key);
          engine.overrides.restoreOverride(key);
          if (store && allowPersistentSaves && payload.persist === true) {
            store.remove(found.signature, {
              sequenceIndex: found.sequenceIndex,
              sessionId: found.sessionId ?? null,
              scenario: found.scenario ?? null
            });
          }
          emit("recordings", { deletedKey: key });
          emit("status", getStatus());
          return makeOk(req.id, { deleted: true, key });
        }

        case "updateResponseOverride": {
          const key = typeof payload.key === "string" ? payload.key : "";
          const found = findEntryByKey(key);
          if (!found) {
            return makeErr(req.id, "NOT_FOUND", `Recording "${key}" was not found.`);
          }
          const patch: ResponseOverridePatch = {};
          if (payload.status !== undefined) {
            if (
              typeof payload.status !== "number" ||
              !Number.isInteger(payload.status) ||
              payload.status < 100 ||
              payload.status > 599
            ) {
              return makeErr(
                req.id,
                "INVALID_STATUS",
                "Response status must be an integer between 100 and 599."
              );
            }
            patch.status = payload.status;
          }
          if (typeof payload.statusText === "string") patch.statusText = payload.statusText;
          if (isPlainObject(payload.headers)) {
            patch.headers = payload.headers as Record<string, string>;
          }
          if ("body" in payload) {
            patch.body = payload.body;
          }
          if (typeof payload.contentType === "string") patch.contentType = payload.contentType;

          const override = engine.overrides.setOverride(key, found.signature, patch);
          const item = buildRecordingItem(found);
          engine.activity.record({
            kind: "override",
            protocol: found.protocol || "rest",
            method: found.request.method,
            url: found.request.url,
            status: item.effectiveEntry.response.status,
            signature: found.signature,
            overridden: true
          });
          emit("recordings", { overriddenKey: key });
          emit("status", getStatus());
          return makeOk(req.id, { override, recording: item });
        }

        case "restoreResponseOverride": {
          const key = typeof payload.key === "string" ? payload.key : "";
          const restored = engine.overrides.restoreOverride(key);
          emit("recordings", { restoredKey: key });
          emit("status", getStatus());
          return makeOk(req.id, { restored, key });
        }

        case "restoreAllOverrides": {
          engine.overrides.restoreAll();
          emit("recordings", { restoredAll: true });
          emit("status", getStatus());
          return makeOk(req.id, { restoredAll: true });
        }

        case "saveOverridePermanently": {
          if (!allowPersistentSaves) {
            return makeErr(
              req.id,
              "PERSISTENCE_DISABLED",
              "Permanent recording modification is disabled. Enable allowPersistentSaves explicitly to write overrides to recordings."
            );
          }
          if (payload.confirm !== true) {
            return makeErr(
              req.id,
              "CONFIRMATION_REQUIRED",
              "Saving an override permanently requires explicit { confirm: true }."
            );
          }
          const key = typeof payload.key === "string" ? payload.key : "";
          const found = findEntryByKey(key);
          if (!found) {
            return makeErr(req.id, "NOT_FOUND", `Recording "${key}" was not found.`);
          }
          const { entry: merged, overridden } = engine.overrides.applyOverride(found);
          if (!overridden) {
            return makeErr(req.id, "NO_OVERRIDE", `No active live override exists for "${key}".`);
          }
          const cleanedHeaders = { ...merged.response.headers };
          delete cleanedHeaders["x-mock-replay-override"];
          const sanitizedUpdated = engine.sanitizer.sanitizeFixture({
            ...merged,
            response: { ...merged.response, headers: cleanedHeaders }
          });
          engine.replaceFixtureByKey(key, sanitizedUpdated);
          engine.overrides.restoreOverride(key);
          if (store) {
            store.save(sanitizedUpdated);
          }
          emit("recordings", { savedKey: key });
          emit("status", getStatus());
          return makeOk(req.id, { saved: true, recording: buildRecordingItem(sanitizedUpdated) });
        }

        case "getChaosState":
          return makeOk(req.id, {
            enabled: engine.chaos.isEnabled(),
            seed: engine.chaos.getSeed(),
            networkProfile: engine.chaos.getNetworkProfile(),
            availableProfiles: engine.chaos.listNetworkProfiles(),
            scenarios: engine.chaos.listScenarios(),
            stats: engine.chaos.getStats(),
            events: engine.chaos.getEvents(100)
          });

        case "setChaosEnabled": {
          if (payload.enabled === true) engine.chaos.enable();
          else engine.chaos.disable();
          const state = {
            enabled: engine.chaos.isEnabled(),
            stats: engine.chaos.getStats()
          };
          emit("chaos", state);
          emit("status", getStatus());
          return makeOk(req.id, state);
        }

        case "setChaosSeed": {
          const seed =
            payload.seed === null ||
            typeof payload.seed === "number" ||
            typeof payload.seed === "string"
              ? payload.seed
              : null;
          engine.chaos.setSeed(seed);
          emit("chaos", { seed });
          return makeOk(req.id, { seed });
        }

        case "resetChaos": {
          engine.chaos.reset();
          emit("chaos", { reset: true });
          emit("status", getStatus());
          return makeOk(req.id, { reset: true, stats: engine.chaos.getStats() });
        }

        case "upsertChaosScenario": {
          const input = payload.scenario as ChaosScenarioInput;
          const existing =
            isPlainObject(input) && typeof input.id === "string"
              ? engine.chaos.getScenario(input.id)
              : null;
          const saved = existing
            ? engine.chaos.updateScenario(existing.id, input)!
            : engine.chaos.addScenario(input);
          emit("chaos", { scenario: saved });
          emit("status", getStatus());
          return makeOk(req.id, { scenario: saved });
        }

        case "deleteChaosScenario": {
          const id = typeof payload.id === "string" ? payload.id : "";
          const deleted = engine.chaos.removeScenario(id);
          emit("chaos", { deletedId: id });
          emit("status", getStatus());
          return makeOk(req.id, { deleted, id });
        }

        case "toggleChaosScenario": {
          const id = typeof payload.id === "string" ? payload.id : "";
          const enabled = payload.enabled === true;
          const changed = enabled
            ? engine.chaos.activateScenario(id)
            : engine.chaos.deactivateScenario(id);
          if (!changed) {
            return makeErr(req.id, "NOT_FOUND", `Chaos scenario "${id}" was not found.`);
          }
          const scenario = engine.chaos.getScenario(id);
          emit("chaos", { scenario });
          emit("status", getStatus());
          return makeOk(req.id, { scenario });
        }

        case "getNetworkProfile":
          return makeOk(req.id, {
            active: engine.chaos.getNetworkProfile(),
            available: engine.chaos.listNetworkProfiles()
          });

        case "setNetworkProfile": {
          const profileInput = payload.profile as NetworkProfileName | NetworkProfileConfig;
          const active = engine.chaos.setNetworkProfile(profileInput);
          if (payload.enableChaos !== false && active.name !== "online") {
            engine.chaos.enable();
          }
          emit("chaos", { networkProfile: active });
          emit("status", getStatus());
          return makeOk(req.id, { active, chaosEnabled: engine.chaos.isEnabled() });
        }

        case "compareResponses": {
          let left = payload.original as RecordedResponse | undefined;
          let right = payload.modified as RecordedResponse | undefined;
          if (!left && typeof payload.key === "string") {
            const found = findEntryByKey(payload.key);
            if (!found) {
              return makeErr(req.id, "NOT_FOUND", `Recording "${payload.key}" was not found.`);
            }
            const item = buildRecordingItem(found);
            left = item.entry.response;
            right = right ?? item.effectiveEntry.response;
          }
          if (!left || !right) {
            return makeErr(
              req.id,
              "INVALID_COMPARE",
              "compareResponses requires { original, modified } or { key }."
            );
          }
          const diff: DiffReport = compareResponses(left, right);
          return makeOk(req.id, { original: left, modified: right, diff });
        }

        case "compareRequests": {
          const left = payload.original as RecordedRequest | undefined;
          const right = payload.actual as RecordedRequest | undefined;
          if (!left || !right) {
            return makeErr(
              req.id,
              "INVALID_COMPARE",
              "compareRequests requires both original and actual requests."
            );
          }
          const diff: DiffReport = compareRequests(left, right);
          return makeOk(req.id, { original: left, actual: right, diff });
        }

        case "getActivity": {
          const filter = (payload.filter as ActivityFilterOptions | undefined) ?? {};
          return makeOk(req.id, { events: engine.activity.getEvents(filter) });
        }

        case "clearActivity": {
          engine.activity.clear();
          emit("status", getStatus());
          return makeOk(req.id, { cleared: true });
        }
      }
    } catch (err) {
      return makeErr(req.id, "ACTION_FAILED", err instanceof Error ? err.message : String(err));
    }
  };

  return {
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    handleMessage,
    getStatus,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy() {
      unsubActivity();
      listeners.clear();
    }
  };
}
