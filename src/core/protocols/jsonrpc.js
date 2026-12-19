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

/**
 * Checks whether a single parsed value conforms to a JSON-RPC 2.0 request or notification object.
 * Per JSON-RPC 2.0 spec:
 * - `jsonrpc` MUST be exactly `"2.0"`
 * - `method` MUST be a non-empty string
 * - `params` if present MUST be a structured value (object or array) or undefined/null
 * - `id` if present MUST be string, number, or null (omitted = notification)
 */
export function isJsonRpcRequestObject(value) {
  if (!isPlainObject(value)) return false;
  if (value.jsonrpc !== "2.0") return false;
  if (typeof value.method !== "string" || value.method.trim() === "") return false;
  if (
    value.params !== undefined &&
    value.params !== null &&
    typeof value.params !== "object"
  ) {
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
 * @param {object} input
 * @param {object} [protocolCfg]
 * @returns {{ matched: boolean, isBatch?: boolean, calls?: object[], rawBody?: any }}
 */
export function detectJsonRpcRequest(input, protocolCfg = {}) {
  if (!input) return { matched: false };

  if (Array.isArray(protocolCfg.endpoints) && protocolCfg.endpoints.length > 0) {
    if (!shouldInterceptUrl(input.url || "", protocolCfg.endpoints, undefined, protocolCfg.baseUrl)) {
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
    parsedBody.every((item) => isJsonRpcRequestObject(item))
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

function isNotification(call) {
  return !Object.prototype.hasOwnProperty.call(call, "id") || call.id === undefined;
}

function normalizeJsonRpcCall(call, matchingCfg, protocolCfg) {
  const notification = isNotification(call);
  const rawParams = call.params === undefined ? null : call.params;
  const params = normalizeDataValue(rawParams, matchingCfg);
  const normalized = {
    method: call.method,
    params,
    notification
  };
  if (protocolCfg.ignoreId === false && !notification) {
    normalized.id = call.id;
  }
  return normalized;
}

function buildSingleCallSignature(httpMethod, url, normalizedCall, normalizedHeaders, matchingCfg, protocolCfg) {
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
export function adaptJsonRpcResponse(entry, rawInput, protocolCfg = {}) {
  if (!entry || !entry.response || protocolCfg.syncResponseId === false) {
    return entry;
  }

  const detection = detectJsonRpcRequest(rawInput, protocolCfg);
  if (!detection.matched) {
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
      // Preserve id: null on JSON-RPC parse/invalid-request errors only if incoming has no id;
      // otherwise synchronize id with incoming request id.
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
  const recordedIdToIndex = new Map();
  if (recordedCalls && recordedCalls.length === incomingCalls.length) {
    recordedCalls.forEach((call, idx) => {
      if (isPlainObject(call) && !isNotification(call)) {
        recordedIdToIndex.set(call.id, idx);
      }
    });
  }

  const incomingNonNotifications = incomingCalls.filter((c) => !isNotification(c));
  let positionalCursor = 0;

  const adaptedItems = responseBody.map((resItem) => {
    const clonedItem = cloneDeep(resItem);
    if (!isPlainObject(clonedItem) || clonedItem.jsonrpc !== "2.0") {
      return clonedItem;
    }

    if (recordedIdToIndex.size > 0 && "id" in clonedItem && recordedIdToIndex.has(clonedItem.id)) {
      const idx = recordedIdToIndex.get(clonedItem.id);
      const matchingIncoming = incomingCalls[idx];
      if (matchingIncoming && !isNotification(matchingIncoming)) {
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
 * @param {object} [protocolCfg]
 */
export function createJsonRpcProtocolMatcher(protocolCfg = {}) {
  const cfg = {
    enabled: true,
    ignoreId: true,
    syncResponseId: true,
    resolveBatchFromIndividual: true,
    endpoints: undefined,
    ...protocolCfg
  };

  return {
    name: "json-rpc",

    detect(input, matchingCfg) {
      if (!cfg.enabled) return { matched: false };
      return detectJsonRpcRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
    },

    normalize(input, matchingCfg) {
      const detection = detectJsonRpcRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
      const httpMethod = (input.method || "POST").toUpperCase();
      const url = normalizeUrl(input.url, matchingCfg);
      const headers = normalizeRequestHeaders(input.headers, matchingCfg);

      if (!detection.matched) {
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
    },

    buildSignature(input, matchingCfg) {
      const normalized = this.normalize(input, matchingCfg);
      if (!normalized.isBatch) {
        return buildSingleCallSignature(
          normalized.method,
          normalized.url,
          normalized.calls[0],
          normalized.headers,
          matchingCfg,
          cfg
        );
      }

      const batchKey = JSON.stringify(normalized.calls);
      const baseSignature = `JSONRPC_BATCH::${normalized.method}::${normalized.url}::${batchKey}`;
      return appendMatchedHeadersToSignature(baseSignature, normalized.headers, matchingCfg);
    },

    adaptResponse(entry, rawInput) {
      return adaptJsonRpcResponse(entry, rawInput, cfg);
    },

    /**
     * Resolves a JSON-RPC batch request by matching each item individually when no
     * direct batch fixture exists.
     */
    resolveBatchFallback(rawInput, resolveSingle) {
      if (!cfg.resolveBatchFromIndividual) return null;
      const detection = detectJsonRpcRequest(rawInput, cfg);
      if (!detection.matched || !detection.isBatch) return null;

      const results = [];
      let matchedAny = false;
      let allNotifications = true;

      for (const call of detection.calls) {
        const subInput = {
          ...rawInput,
          body: call
        };
        const subMatch = resolveSingle(subInput);

        if (isNotification(call)) {
          // Notifications do not require a response object in a batch reply.
          // If a notification fixture exists we still mark matched; otherwise allow notification in mixed batch.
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
        const adapted = adaptJsonRpcResponse(subMatch.entry, subInput, cfg);
        results.push(cloneDeep(adapted.response.body));
      }

      if (allNotifications) {
        // Per JSON-RPC 2.0 spec, a batch containing only notifications MUST return nothing (204).
        if (!matchedAny) {
          // Require at least one notification fixture to exist so unknown notification batches still miss in strict replay
          return null;
        }
        return {
          status: 204,
          statusText: "No Content",
          headers: {},
          body: null
        };
      }

      if (!matchedAny) return null;

      return {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: results,
        contentType: "application/json"
      };
    },

    formatLabel(input) {
      const detection = detectJsonRpcRequest(input, cfg);
      if (!detection.matched) return `JSON-RPC: ${input.url || "/"}`;
      if (detection.isBatch) {
        const names = detection.calls.slice(0, 3).map((c) => c.method).join(", ");
        const suffix = detection.calls.length > 3 ? ", ..." : "";
        return `JSON-RPC: batch(${detection.calls.length}) [${names}${suffix}]`;
      }
      const call = detection.calls[0];
      return isNotification(call)
        ? `JSON-RPC: ${call.method} (notification)`
        : `JSON-RPC: ${call.method}`;
    },

    getMetadata(input, matchingCfg) {
      const normalized = this.normalize(input, matchingCfg);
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

    explainDiff(incomingInput, candidateEntry, matchingCfg) {
      const reasons = [];
      const inc = this.normalize(incomingInput, matchingCfg);
      const recDetect = detectJsonRpcRequest(candidateEntry.request || {}, cfg);
      if (!recDetect.matched) {
        reasons.push(`recorded fixture uses protocol "${candidateEntry.protocol || "rest"}" instead of json-rpc`);
        return reasons;
      }

      const rec = this.normalize(candidateEntry.request || {}, matchingCfg);
      if (inc.url !== rec.url) {
        reasons.push(`different endpoint URL (recorded "${rec.url}" vs received "${inc.url}")`);
      }
      if (inc.isBatch !== rec.isBatch) {
        reasons.push(
          `batch mismatch (recorded ${rec.isBatch ? "batch" : "single"} vs received ${inc.isBatch ? "batch" : "single"})`
        );
        return reasons;
      }

      if (!inc.isBatch) {
        const incCall = inc.calls[0];
        const recCall = rec.calls[0];
        if (incCall.method !== recCall.method) {
          reasons.push(`different JSON-RPC method (recorded "${recCall.method}" vs received "${incCall.method}")`);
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
      } else {
        if (inc.calls.length !== rec.calls.length) {
          reasons.push(`different batch size (recorded ${rec.calls.length} vs received ${inc.calls.length})`);
        } else {
          reasons.push("different JSON-RPC batch methods or params");
        }
      }

      if (reasons.length === 0) {
        reasons.push("different matched headers, request id, or scenario/session");
      }
      return reasons;
    }
  };
}
