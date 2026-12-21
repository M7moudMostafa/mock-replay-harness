import {
  appendMatchedHeadersToSignature,
  cloneDeep,
  isPlainObject,
  normalizeDataValue,
  normalizeRequestHeaders,
  normalizeUrl,
  parseBodyForMatching,
  shouldInterceptUrl
} from "../normalize.js";
import type {
  FixtureEntry,
  JsonRpcProtocolOptions,
  NormalizedMatchingConfig,
  NormalizedRequest,
  ProtocolDetectionResult,
  ProtocolMatcher,
  ProtocolMetadata,
  RecordedResponse,
  RequestInput
} from "../types.js";

export interface JsonRpcRequestObject {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown> | unknown[] | null;
  id?: string | number | null;
}

export interface JsonRpcDetectionResult extends ProtocolDetectionResult {
  matched: boolean;
  isBatch?: boolean;
  calls?: JsonRpcRequestObject[];
  rawBody?: JsonRpcRequestObject | JsonRpcRequestObject[];
}

interface NormalizedJsonRpcCall {
  method: string;
  params: unknown;
  notification: boolean;
  id?: string | number | null;
}

interface NormalizedJsonRpcRequest extends NormalizedRequest {
  isBatch?: boolean;
  calls?: NormalizedJsonRpcCall[];
}

/**
 * Checks whether a single parsed value conforms to a JSON-RPC 2.0 request or notification object.
 * Per JSON-RPC 2.0 spec:
 * - `jsonrpc` MUST be exactly `"2.0"`
 * - `method` MUST be a non-empty string
 * - `params` if present MUST be a structured value (object or array) or undefined/null
 * - `id` if present MUST be string, number, or null (omitted = notification)
 */
export function isJsonRpcRequestObject(value: unknown): value is JsonRpcRequestObject {
  if (!isPlainObject(value)) return false;
  if (value.jsonrpc !== "2.0") return false;
  if (typeof value.method !== "string" || value.method.trim() === "") return false;
  if (value.params !== undefined && value.params !== null && typeof value.params !== "object") {
    return false;
  }
  if (
    "id" in value &&
    value.id !== undefined &&
    value.id !== null &&
    typeof value.id !== "string" &&
    typeof value.id !== "number"
  ) {
    return false;
  }
  return true;
}

/**
 * Detects whether an HTTP request carries a JSON-RPC 2.0 single or batch payload.
 */
export function detectJsonRpcRequest(
  input: RequestInput | null | undefined,
  protocolCfg: JsonRpcProtocolOptions = {}
): JsonRpcDetectionResult {
  if (!input) return { matched: false };

  if (Array.isArray(protocolCfg.endpoints) && protocolCfg.endpoints.length > 0) {
    if (
      !shouldInterceptUrl(input.url || "", protocolCfg.endpoints, undefined, protocolCfg.baseUrl)
    ) {
      return { matched: false };
    }
  }

  const parsedBody = parseBodyForMatching(input.body);
  if (isJsonRpcRequestObject(parsedBody)) {
    return {
      matched: true,
      isBatch: false,
      calls: [parsedBody],
      rawBody: parsedBody
    };
  }

  if (
    Array.isArray(parsedBody) &&
    parsedBody.length > 0 &&
    parsedBody.every((item): item is JsonRpcRequestObject => isJsonRpcRequestObject(item))
  ) {
    return {
      matched: true,
      isBatch: true,
      calls: parsedBody,
      rawBody: parsedBody
    };
  }

  return { matched: false };
}

function isNotification(call: JsonRpcRequestObject): boolean {
  return !Object.prototype.hasOwnProperty.call(call, "id") || call.id === undefined;
}

function normalizeJsonRpcCall(
  call: JsonRpcRequestObject,
  matchingCfg: NormalizedMatchingConfig | undefined,
  protocolCfg: JsonRpcProtocolOptions
): NormalizedJsonRpcCall {
  const notification = isNotification(call);
  const rawParams = call.params === undefined ? null : call.params;
  const params = normalizeDataValue(rawParams, matchingCfg);
  const normalized: NormalizedJsonRpcCall = {
    method: call.method,
    params,
    notification
  };
  if (protocolCfg.ignoreId === false && !notification) {
    normalized.id = call.id;
  }
  return normalized;
}

function buildSingleCallSignature(
  httpMethod: string,
  url: string,
  normalizedCall: NormalizedJsonRpcCall,
  normalizedHeaders: Record<string, string>,
  matchingCfg: NormalizedMatchingConfig | undefined,
  protocolCfg: JsonRpcProtocolOptions
): string {
  const kind = normalizedCall.notification ? "JSONRPC::NOTIFY" : "JSONRPC";
  const idPart =
    protocolCfg.ignoreId === false && !normalizedCall.notification
      ? `::id=${JSON.stringify(normalizedCall.id)}`
      : "";
  const baseSignature = `${kind}::${httpMethod}::${url}::${normalizedCall.method}::${JSON.stringify(
    normalizedCall.params
  )}${idPart}`;
  return appendMatchedHeadersToSignature(baseSignature, normalizedHeaders, matchingCfg);
}

/**
 * Adapts a recorded JSON-RPC response entry so that response `id` fields match the
 * incoming request's dynamic `id` values without mutating the stored fixture.
 */
export function adaptJsonRpcResponse(
  entry: FixtureEntry,
  rawInput: RequestInput,
  protocolCfg: JsonRpcProtocolOptions = {}
): FixtureEntry {
  if (!entry || !entry.response || protocolCfg.syncResponseId === false) {
    return entry;
  }

  const detection = detectJsonRpcRequest(rawInput, protocolCfg);
  if (!detection.matched || !detection.calls) {
    return entry;
  }

  const responseBody = entry.response.body;
  if (responseBody === null || responseBody === undefined) {
    return entry;
  }

  // Single JSON-RPC call
  if (!detection.isBatch) {
    const incomingCall = detection.calls[0];
    if (isNotification(incomingCall)) {
      return entry;
    }

    if (isPlainObject(responseBody) && responseBody.jsonrpc === "2.0") {
      const clonedBody = cloneDeep(responseBody);
      clonedBody.id = incomingCall.id;
      return {
        ...entry,
        response: {
          ...entry.response,
          body: clonedBody
        }
      };
    }

    return entry;
  }

  // Batch JSON-RPC response
  if (!Array.isArray(responseBody)) {
    return entry;
  }

  const incomingCalls = detection.calls;
  const recordedBody = parseBodyForMatching(entry.request?.body);
  const recordedCalls = Array.isArray(recordedBody) ? recordedBody : null;

  // Build recorded request id -> batch index map so even out-of-order batch responses map accurately
  const recordedIdToIndex = new Map<unknown, number>();
  if (recordedCalls && recordedCalls.length === incomingCalls.length) {
    recordedCalls.forEach((call, idx) => {
      if (isJsonRpcRequestObject(call) && !isNotification(call)) {
        recordedIdToIndex.set(call.id, idx);
      }
    });
  }

  const incomingNonNotifications = incomingCalls.filter((c) => !isNotification(c));
  let positionalCursor = 0;

  const adaptedItems = (responseBody as unknown[]).map((resItem) => {
    const clonedItem = cloneDeep(resItem);
    if (!isPlainObject(clonedItem) || clonedItem.jsonrpc !== "2.0") {
      return clonedItem;
    }

    if (recordedIdToIndex.size > 0 && "id" in clonedItem && recordedIdToIndex.has(clonedItem.id)) {
      const idx = recordedIdToIndex.get(clonedItem.id)!;
      const matchingIncoming = incomingCalls[idx];
      if (!isNotification(matchingIncoming)) {
        clonedItem.id = matchingIncoming.id;
        return clonedItem;
      }
    }

    if (positionalCursor < incomingNonNotifications.length) {
      clonedItem.id = incomingNonNotifications[positionalCursor].id;
      positionalCursor += 1;
    }

    return clonedItem;
  });

  return {
    ...entry,
    response: {
      ...entry.response,
      body: adaptedItems
    }
  };
}

/**
 * Creates the modular JSON-RPC 2.0 protocol matcher.
 */
export function createJsonRpcProtocolMatcher(
  protocolCfg: JsonRpcProtocolOptions = {}
): ProtocolMatcher {
  const cfg = {
    enabled: true,
    ignoreId: true,
    syncResponseId: true,
    resolveBatchFromIndividual: true,
    endpoints: undefined,
    ...protocolCfg
  };

  function normalize(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig
  ): NormalizedJsonRpcRequest {
    const detection = detectJsonRpcRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
    const httpMethod = (input.method || "POST").toUpperCase();
    const url = normalizeUrl(input.url, matchingCfg);
    const headers = normalizeRequestHeaders(input.headers, matchingCfg);

    if (!detection.matched || !detection.calls) {
      return { method: httpMethod, url, headers, body: null };
    }

    const calls = detection.calls.map((call) => normalizeJsonRpcCall(call, matchingCfg, cfg));
    return {
      protocol: "json-rpc",
      method: httpMethod,
      url,
      headers,
      isBatch: detection.isBatch,
      calls,
      body: detection.isBatch ? calls : calls[0]
    };
  }

  return {
    name: "json-rpc",

    detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): JsonRpcDetectionResult {
      if (!cfg.enabled) return { matched: false };
      return detectJsonRpcRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
    },

    normalize,

    buildSignature(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string {
      const normalized = normalize(input, matchingCfg);
      if (!normalized.calls || normalized.calls.length === 0) {
        return `JSONRPC::${normalized.method}::${normalized.url}::null`;
      }
      const calls = normalized.calls;
      if (!normalized.isBatch) {
        return buildSingleCallSignature(
          normalized.method,
          normalized.url,
          calls[0],
          normalized.headers,
          matchingCfg,
          cfg
        );
      }

      const batchKey = JSON.stringify(calls);
      const baseSignature = `JSONRPC_BATCH::${normalized.method}::${normalized.url}::${batchKey}`;
      return appendMatchedHeadersToSignature(baseSignature, normalized.headers, matchingCfg);
    },

    adaptResponse(entry: FixtureEntry, rawInput: RequestInput): FixtureEntry {
      return adaptJsonRpcResponse(entry, rawInput, cfg);
    },

    /**
     * Resolves a JSON-RPC batch request by matching each item individually when no
     * direct batch fixture exists.
     */
    resolveBatchFallback(
      rawInput: RequestInput,
      resolveSingle: (
        subInput: RequestInput
      ) => { entry: { response: RecordedResponse } | null } | null
    ): RecordedResponse | null {
      if (!cfg.resolveBatchFromIndividual) return null;
      const detection = detectJsonRpcRequest(rawInput, cfg);
      if (!detection.matched || !detection.isBatch || !detection.calls) return null;

      const results: unknown[] = [];
      let matchedAny = false;
      let allNotifications = true;

      for (const call of detection.calls) {
        const subInput: RequestInput = {
          ...rawInput,
          body: call
        };
        const subMatch = resolveSingle(subInput);

        if (isNotification(call)) {
          if (subMatch && subMatch.entry) {
            matchedAny = true;
          }
          continue;
        }

        allNotifications = false;
        if (!subMatch || !subMatch.entry) {
          return null;
        }
        matchedAny = true;
        const adapted = adaptJsonRpcResponse(subMatch.entry as FixtureEntry, subInput, cfg);
        results.push(cloneDeep(adapted.response.body));
      }

      if (allNotifications) {
        if (!matchedAny) {
          return null;
        }
        return {
          status: 204,
          statusText: "No Content",
          headers: {},
          body: null
        };
      }

      return {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: results,
        contentType: "application/json"
      };
    },

    formatLabel(input: RequestInput): string {
      const detection = detectJsonRpcRequest(input, cfg);
      if (!detection.matched || !detection.calls) return `JSON-RPC: ${input.url || "/"}`;
      if (detection.isBatch) {
        const names = detection.calls
          .slice(0, 3)
          .map((c) => c.method)
          .join(", ");
        const suffix = detection.calls.length > 3 ? ", ..." : "";
        return `JSON-RPC: batch(${detection.calls.length}) [${names}${suffix}]`;
      }
      const call = detection.calls[0];
      return isNotification(call)
        ? `JSON-RPC: ${call.method} (notification)`
        : `JSON-RPC: ${call.method}`;
    },

    getMetadata(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolMetadata {
      const normalized = normalize(input, matchingCfg);
      if (!normalized.calls) return { protocol: "json-rpc" };
      if (normalized.isBatch) {
        return {
          protocol: "json-rpc",
          isBatch: true,
          methods: normalized.calls.map((c) => c.method),
          batchSize: normalized.calls.length
        };
      }
      return {
        protocol: "json-rpc",
        isBatch: false,
        rpcMethod: normalized.calls[0].method,
        notification: normalized.calls[0].notification
      };
    },

    explainDiff(
      incomingInput: RequestInput,
      candidateEntry: FixtureEntry,
      matchingCfg?: NormalizedMatchingConfig
    ): string[] {
      const reasons: string[] = [];
      const inc = normalize(incomingInput, matchingCfg);
      if (!inc.calls) {
        reasons.push("incoming request is not a valid JSON-RPC payload");
        return reasons;
      }

      const recDetect = detectJsonRpcRequest(candidateEntry.request, cfg);
      if (!recDetect.matched) {
        reasons.push(
          `recorded fixture uses protocol "${candidateEntry.protocol || "rest"}" instead of json-rpc`
        );
        return reasons;
      }

      const rec = normalize(candidateEntry.request, matchingCfg);
      if (inc.url !== rec.url) {
        reasons.push(`different endpoint URL (recorded "${rec.url}" vs received "${inc.url}")`);
      }
      if (inc.isBatch !== rec.isBatch) {
        reasons.push(
          `batch mismatch (recorded ${rec.isBatch ? "batch" : "single"} vs received ${inc.isBatch ? "batch" : "single"})`
        );
        return reasons;
      }

      const incCalls = inc.calls;
      const recCalls = rec.calls!;

      if (!inc.isBatch) {
        const incCall = incCalls[0];
        const recCall = recCalls[0];
        if (incCall.method !== recCall.method) {
          reasons.push(
            `different JSON-RPC method (recorded "${recCall.method}" vs received "${incCall.method}")`
          );
        }
        if (incCall.notification !== recCall.notification) {
          reasons.push(
            `notification mismatch (recorded ${recCall.notification ? "notification" : "request with id"} vs received ${incCall.notification ? "notification" : "request with id"})`
          );
        }
        if (JSON.stringify(incCall.params) !== JSON.stringify(recCall.params)) {
          reasons.push(
            `same method "${incCall.method}", different params (recorded ${JSON.stringify(recCall.params)} vs received ${JSON.stringify(incCall.params)})`
          );
        }
      } else if (incCalls.length !== recCalls.length) {
        reasons.push(
          `different batch size (recorded ${recCalls.length} vs received ${incCalls.length})`
        );
      } else {
        reasons.push("different JSON-RPC batch methods or params");
      }

      if (reasons.length === 0) {
        reasons.push("different matched headers, request id, or scenario/session");
      }
      return reasons;
    }
  };
}
