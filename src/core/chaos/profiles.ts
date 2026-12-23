/**
 * Predefined and custom network condition profiles (Online, Fast 4G, Regular 4G,
 * 3G, Slow 3G, Offline, and custom configurations) with latency, jitter, timeout,
 * and bandwidth delay calculations.
 * Browser-safe: zero Node.js built-ins.
 */

import { isPlainObject } from "../shared.js";
import {
  MockReplayConfigError,
  type NetworkProfileConfig,
  type NetworkProfileName,
  type NormalizedNetworkProfile
} from "../types.js";
import type { SeededRandom } from "./prng.js";

export const NETWORK_PROFILE_NAMES: readonly NetworkProfileName[] = Object.freeze([
  "online",
  "fast-4g",
  "regular-4g",
  "3g",
  "slow-3g",
  "offline"
]);

export const NETWORK_PROFILES: Readonly<Record<NetworkProfileName, NormalizedNetworkProfile>> =
  Object.freeze({
    online: Object.freeze({
      name: "online",
      offline: false,
      requestLatencyMs: 0,
      responseLatencyMs: 0,
      jitterMs: 0,
      timeoutMs: null,
      bandwidthBytesPerSec: null,
      intermittentDropProbability: 0
    }),
    "fast-4g": Object.freeze({
      name: "fast-4g",
      offline: false,
      requestLatencyMs: 30,
      responseLatencyMs: 50,
      jitterMs: 15,
      timeoutMs: null,
      bandwidthBytesPerSec: 500_000,
      intermittentDropProbability: 0
    }),
    "regular-4g": Object.freeze({
      name: "regular-4g",
      offline: false,
      requestLatencyMs: 70,
      responseLatencyMs: 110,
      jitterMs: 30,
      timeoutMs: null,
      bandwidthBytesPerSec: 187_500,
      intermittentDropProbability: 0
    }),
    "3g": Object.freeze({
      name: "3g",
      offline: false,
      requestLatencyMs: 180,
      responseLatencyMs: 260,
      jitterMs: 70,
      timeoutMs: null,
      bandwidthBytesPerSec: 93_750,
      intermittentDropProbability: 0
    }),
    "slow-3g": Object.freeze({
      name: "slow-3g",
      offline: false,
      requestLatencyMs: 400,
      responseLatencyMs: 600,
      jitterMs: 150,
      timeoutMs: null,
      bandwidthBytesPerSec: 6_250,
      intermittentDropProbability: 0
    }),
    offline: Object.freeze({
      name: "offline",
      offline: true,
      requestLatencyMs: 0,
      responseLatencyMs: 0,
      jitterMs: 0,
      timeoutMs: null,
      bandwidthBytesPerSec: 0,
      intermittentDropProbability: 1
    })
  });

function assertNonNegativeNumber(value: unknown, field: string): asserts value is number {
  if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
    throw new MockReplayConfigError(`"${field}" must be a non-negative number.`, field);
  }
}

/**
 * Resolves a predefined profile name or validates a custom network profile object.
 */
export function resolveNetworkProfile(
  profile?: NetworkProfileName | NetworkProfileConfig,
  fieldPrefix = "chaos.networkProfile"
): NormalizedNetworkProfile {
  if (profile === undefined) {
    return { ...NETWORK_PROFILES.online };
  }

  if (typeof profile === "string") {
    const key = profile.trim().toLowerCase() as NetworkProfileName;
    if (!NETWORK_PROFILE_NAMES.includes(key)) {
      throw new MockReplayConfigError(
        `"${fieldPrefix}" must be one of: ${NETWORK_PROFILE_NAMES.join(", ")}. Received "${profile}".`,
        fieldPrefix
      );
    }
    return { ...NETWORK_PROFILES[key] };
  }

  if (!isPlainObject(profile)) {
    throw new MockReplayConfigError(
      `"${fieldPrefix}" must be a profile name or plain object.`,
      fieldPrefix
    );
  }

  const baseName =
    typeof profile.name === "string" &&
    NETWORK_PROFILE_NAMES.includes(profile.name.toLowerCase() as NetworkProfileName)
      ? NETWORK_PROFILES[profile.name.toLowerCase() as NetworkProfileName]
      : NETWORK_PROFILES.online;

  const offline = profile.offline ?? baseName.offline;
  if (typeof offline !== "boolean") {
    throw new MockReplayConfigError(
      `"${fieldPrefix}.offline" must be a boolean.`,
      `${fieldPrefix}.offline`
    );
  }

  const sharedLatency = profile.latencyMs;
  if (sharedLatency !== undefined) {
    assertNonNegativeNumber(sharedLatency, `${fieldPrefix}.latencyMs`);
  }

  const requestLatencyMs =
    profile.requestLatencyMs !== undefined
      ? profile.requestLatencyMs
      : sharedLatency !== undefined
        ? Math.floor(sharedLatency / 2)
        : baseName.requestLatencyMs;
  assertNonNegativeNumber(requestLatencyMs, `${fieldPrefix}.requestLatencyMs`);

  const responseLatencyMs =
    profile.responseLatencyMs !== undefined
      ? profile.responseLatencyMs
      : sharedLatency !== undefined
        ? sharedLatency - Math.floor(sharedLatency / 2)
        : baseName.responseLatencyMs;
  assertNonNegativeNumber(responseLatencyMs, `${fieldPrefix}.responseLatencyMs`);

  const jitterMs = profile.jitterMs ?? baseName.jitterMs;
  assertNonNegativeNumber(jitterMs, `${fieldPrefix}.jitterMs`);

  const timeoutMs = profile.timeoutMs !== undefined ? profile.timeoutMs : baseName.timeoutMs;
  if (timeoutMs !== null) {
    assertNonNegativeNumber(timeoutMs, `${fieldPrefix}.timeoutMs`);
  }

  const bandwidthBytesPerSec =
    profile.bandwidthBytesPerSec !== undefined
      ? profile.bandwidthBytesPerSec
      : baseName.bandwidthBytesPerSec;
  if (bandwidthBytesPerSec !== null) {
    assertNonNegativeNumber(bandwidthBytesPerSec, `${fieldPrefix}.bandwidthBytesPerSec`);
  }

  const intermittentDropProbability =
    profile.intermittentDropProbability ?? baseName.intermittentDropProbability;
  if (
    typeof intermittentDropProbability !== "number" ||
    Number.isNaN(intermittentDropProbability) ||
    intermittentDropProbability < 0 ||
    intermittentDropProbability > 1
  ) {
    throw new MockReplayConfigError(
      `"${fieldPrefix}.intermittentDropProbability" must be a number between 0 and 1.`,
      `${fieldPrefix}.intermittentDropProbability`
    );
  }

  const name =
    typeof profile.name === "string" && profile.name.trim() !== "" ? profile.name.trim() : "custom";

  return {
    name,
    offline,
    requestLatencyMs,
    responseLatencyMs,
    jitterMs,
    timeoutMs,
    bandwidthBytesPerSec,
    intermittentDropProbability
  };
}

/**
 * Estimates serialized payload byte length for bandwidth throttling simulation.
 */
export function estimatePayloadBytes(payload: unknown): number {
  if (payload === null || payload === undefined) return 0;
  if (typeof payload === "string") return payload.length;
  if (payload instanceof Uint8Array) return payload.byteLength;
  if (payload instanceof ArrayBuffer) return payload.byteLength;
  return JSON.stringify(payload).length;
}

/**
 * Computes simulated delay in milliseconds from base latency, symmetric jitter,
 * and bandwidth throttling for a given payload size.
 */
export function computeSimulatedDelayMs(
  baseLatencyMs: number,
  jitterMs: number,
  bandwidthBytesPerSec: number | null,
  payloadBytes: number,
  rng: SeededRandom
): number {
  const jitterOffset = jitterMs > 0 ? Math.round(rng.nextRange(-jitterMs, jitterMs)) : 0;
  const bandwidthDelayMs =
    bandwidthBytesPerSec !== null && bandwidthBytesPerSec > 0 && payloadBytes > 0
      ? Math.round((payloadBytes / bandwidthBytesPerSec) * 1000)
      : 0;
  return Math.max(0, baseLatencyMs + jitterOffset + bandwidthDelayMs);
}
