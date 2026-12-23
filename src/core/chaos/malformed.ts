/**
 * Non-mutating malformed response simulator supporting REST, JSON-RPC 2.0,
 * GraphQL, WebSocket, and SSE payloads.
 * Browser-safe: zero Node.js built-ins.
 */

import { cloneDeep, isPlainObject } from "../shared.js";
import type {
  ChaosMalformedConfig,
  MalformedResponseType,
  RealtimeEvent,
  RecordedResponse
} from "../types.js";

export const VALID_MALFORMED_TYPES: readonly MalformedResponseType[] = Object.freeze([
  "invalid-json",
  "empty",
  "truncated",
  "missing-fields",
  "wrong-types",
  "unexpected-structure",
  "invalid-headers",
  "unexpected-content-type"
]);

function mutateValueType(value: unknown): unknown {
  if (typeof value === "string") return 999999;
  if (typeof value === "number") return "NaN_CORRUPTED";
  if (typeof value === "boolean") return "not-a-boolean";
  if (Array.isArray(value)) return { corruptedArray: true };
  if (isPlainObject(value)) return ["unexpected-array"];
  return { unexpectedNullReplacement: true };
}

function removeFieldsRecursive(
  target: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const fieldSet = new Set(fields);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(target)) {
    if (fieldSet.has(k)) continue;
    if (isPlainObject(v)) {
      out[k] = removeFieldsRecursive(v, fields);
    } else if (Array.isArray(v)) {
      out[k] = (v as readonly unknown[]).map((item: unknown) =>
        isPlainObject(item) ? removeFieldsRecursive(item, fields) : item
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

function corruptFieldTypes(
  target: Record<string, unknown>,
  fields?: readonly string[]
): Record<string, unknown> {
  const keys = fields && fields.length > 0 ? new Set(fields) : null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(target)) {
    if (keys === null || keys.has(k)) {
      out[k] = mutateValueType(v);
    } else if (isPlainObject(v)) {
      out[k] = corruptFieldTypes(v, fields);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function serializeToText(body: unknown): string {
  if (body === null || body === undefined) return "";
  if (typeof body === "string") return body;
  return JSON.stringify(body);
}

/**
 * Applies a malformed response mutation to a RecordedResponse without mutating the original.
 */
export function applyMalformedResponse(
  response: RecordedResponse,
  config: ChaosMalformedConfig
): RecordedResponse {
  const cloned: RecordedResponse = {
    status: response.status,
    statusText: response.statusText ?? "",
    headers: { ...response.headers },
    body: cloneDeep(response.body),
    ...(response.contentType ? { contentType: response.contentType } : {})
  };

  switch (config.type) {
    case "invalid-json": {
      cloned.headers["content-type"] = "application/json";
      cloned.contentType = "application/json";
      cloned.body = config.rawBody ?? '{"__mrh_corrupted": [1, 2, ';
      return cloned;
    }

    case "empty": {
      cloned.body = "";
      return cloned;
    }

    case "truncated": {
      const raw = serializeToText(cloned.body);
      const cutAt =
        typeof config.truncateBytes === "number"
          ? Math.max(0, Math.min(raw.length, config.truncateBytes))
          : Math.max(1, Math.floor(raw.length * (config.truncateRatio ?? 0.5)));
      cloned.body = raw.length > 0 ? raw.slice(0, cutAt) : "";
      return cloned;
    }

    case "missing-fields": {
      if (isPlainObject(cloned.body)) {
        const fieldsToDrop =
          config.fields && config.fields.length > 0
            ? config.fields
            : Object.keys(cloned.body).slice(0, 1);
        cloned.body = removeFieldsRecursive(cloned.body, fieldsToDrop);
      } else if (Array.isArray(cloned.body)) {
        cloned.body = (cloned.body as readonly unknown[]).map((item: unknown) => {
          if (!isPlainObject(item)) return item;
          const fieldsToDrop =
            config.fields && config.fields.length > 0
              ? config.fields
              : Object.keys(item).slice(0, 1);
          return removeFieldsRecursive(item, fieldsToDrop);
        });
      } else {
        cloned.body = {};
      }
      return cloned;
    }

    case "wrong-types": {
      if (isPlainObject(cloned.body)) {
        cloned.body = corruptFieldTypes(cloned.body, config.fields);
      } else {
        cloned.body = mutateValueType(cloned.body);
      }
      return cloned;
    }

    case "unexpected-structure": {
      if (config.payload !== undefined) {
        cloned.body = cloneDeep(config.payload);
      } else if (Array.isArray(cloned.body)) {
        cloned.body = { unexpectedEnvelope: true, count: cloned.body.length };
      } else {
        cloned.body = ["__unexpected_structure__", cloned.body];
      }
      return cloned;
    }

    case "invalid-headers": {
      cloned.headers = {
        ...cloned.headers,
        "x-mrh-malformed-header": "corrupted",
        "content-encoding": "unknown-invalid-codec",
        ...(config.headers ?? {})
      };
      return cloned;
    }

    case "unexpected-content-type": {
      const ct = config.contentType || "text/html; charset=utf-8";
      cloned.headers["content-type"] = ct;
      cloned.contentType = ct;
      return cloned;
    }
  }
}

/**
 * Applies a malformed payload mutation to a real-time WebSocket or SSE event without mutating the original.
 */
export function applyMalformedRealtimeEvent(
  event: RealtimeEvent,
  config: ChaosMalformedConfig
): RealtimeEvent {
  const copy: RealtimeEvent = { ...event };
  if (copy.dataType === "binary") {
    if (config.type === "empty") {
      copy.data = "";
      copy.byteLength = 0;
    } else if (config.type === "truncated" && typeof copy.data === "string") {
      copy.data = copy.data.slice(0, Math.max(0, Math.floor(copy.data.length / 2)));
    }
    return copy;
  }

  const rawText = typeof copy.data === "string" ? copy.data : "";
  let parsedBody: unknown = rawText;
  try {
    parsedBody = JSON.parse(rawText);
  } catch {
    parsedBody = rawText;
  }

  const mutated = applyMalformedResponse({ status: 200, headers: {}, body: parsedBody }, config);
  copy.data = typeof mutated.body === "string" ? mutated.body : JSON.stringify(mutated.body);
  return copy;
}
