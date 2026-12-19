import { normalizeProtocolsConfig } from "../config.js";
import { normalizeRequest, normalizeUrl } from "../normalize.js";
import { createGraphQLProtocolMatcher } from "./graphql.js";
import { createJsonRpcProtocolMatcher } from "./jsonrpc.js";
import { createRestProtocolMatcher } from "./rest.js";

function wrapCustomMatcher(rawMatcher, index) {
  if (typeof rawMatcher === "function") {
    return {
      name: `custom-${index + 1}`,
      detect(input, matchingCfg) {
        const result = rawMatcher(input, matchingCfg);
        if (typeof result === "string" && result.length > 0) {
          return { matched: true, signature: result };
        }
        return { matched: false };
      },
      normalize(input, matchingCfg) {
        return normalizeRequest(input, matchingCfg);
      },
      buildSignature(input, matchingCfg, detection) {
        if (detection && typeof detection.signature === "string") {
          return detection.signature;
        }
        return rawMatcher(input, matchingCfg);
      },
      formatLabel(input) {
        return `Custom: ${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
      },
      getMetadata() {
        return { protocol: `custom-${index + 1}` };
      }
    };
  }

  const name = rawMatcher.name;
  const detectFn = rawMatcher.detect || rawMatcher.test;

  return {
    name,
    detect(input, matchingCfg) {
      const result = detectFn(input, matchingCfg);
      if (result && typeof result === "object") {
        return { matched: Boolean(result.matched ?? true), ...result };
      }
      return { matched: Boolean(result) };
    },
    normalize(input, matchingCfg) {
      if (typeof rawMatcher.normalize === "function") {
        return rawMatcher.normalize(input, matchingCfg);
      }
      return normalizeRequest(input, matchingCfg);
    },
    buildSignature(input, matchingCfg, detection) {
      if (typeof rawMatcher.buildSignature === "function") {
        return rawMatcher.buildSignature(input, matchingCfg, detection);
      }
      if (typeof rawMatcher.computeSignature === "function") {
        return rawMatcher.computeSignature(input, matchingCfg, detection);
      }
      const norm = this.normalize(input, matchingCfg);
      return `${name.toUpperCase()}::${JSON.stringify(norm)}`;
    },
    adaptResponse:
      typeof rawMatcher.adaptResponse === "function"
        ? (entry, rawInput, meta) => rawMatcher.adaptResponse(entry, rawInput, meta)
        : undefined,
    resolveBatchFallback:
      typeof rawMatcher.resolveBatchFallback === "function"
        ? (rawInput, resolveSingle) => rawMatcher.resolveBatchFallback(rawInput, resolveSingle)
        : undefined,
    formatLabel(input, matchingCfg) {
      if (typeof rawMatcher.formatLabel === "function") {
        return rawMatcher.formatLabel(input, matchingCfg);
      }
      return `${name}: ${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
    },
    getMetadata(input, matchingCfg) {
      if (typeof rawMatcher.getMetadata === "function") {
        return { protocol: name, ...rawMatcher.getMetadata(input, matchingCfg) };
      }
      return { protocol: name };
    },
    explainDiff(incomingInput, candidateEntry, matchingCfg) {
      if (typeof rawMatcher.explainDiff === "function") {
        return rawMatcher.explainDiff(incomingInput, candidateEntry, matchingCfg);
      }
      return [`did not match custom matcher "${name}"`];
    }
  };
}

/**
 * Applies optional custom matching rules (pre-normalization transforms or custom signature overrides)
 * without mutating the original input.
 */
function applyCustomRules(input, rules, matchingCfg) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return { request: input, signatureOverride: null };
  }

  let current = input;
  for (const rule of rules) {
    if (typeof rule === "function") {
      const result = rule(current, matchingCfg);
      if (typeof result === "string" && result.length > 0) {
        return { request: current, signatureOverride: result };
      }
      if (result && typeof result === "object") {
        current = result;
      }
      continue;
    }

    if (typeof rule.match === "function" && !rule.match(current, matchingCfg)) {
      continue;
    }

    if (typeof rule.transform === "function") {
      const transformed = rule.transform(current, matchingCfg);
      if (transformed && typeof transformed === "object") {
        current = transformed;
      }
    }

    if (typeof rule.signature === "function") {
      const sig = rule.signature(current, matchingCfg);
      if (typeof sig === "string" && sig.length > 0) {
        return { request: current, signatureOverride: sig };
      }
    }
  }

  return { request: current, signatureOverride: null };
}

/**
 * Creates a modular ProtocolRegistry that routes requests through custom matchers,
 * JSON-RPC 2.0, GraphQL, and REST matchers in deterministic priority order.
 */
export function createProtocolRegistry(options = {}) {
  const protocolsCfg =
    options && options.rest && options.jsonRpc && options.graphql
      ? options
      : normalizeProtocolsConfig(options);

  const customFromMatching = Array.isArray(options.customMatchers) ? options.customMatchers : [];
  const customFromProtocols = Array.isArray(protocolsCfg.custom) ? protocolsCfg.custom : [];
  const allCustom = [...customFromMatching, ...customFromProtocols].map((m, idx) =>
    wrapCustomMatcher(m, idx)
  );

  const jsonRpcMatcher = createJsonRpcProtocolMatcher(protocolsCfg.jsonRpc);
  const graphqlMatcher = createGraphQLProtocolMatcher(protocolsCfg.graphql);
  const restMatcher = createRestProtocolMatcher();

  const orderedMatchers = [];
  orderedMatchers.push(...allCustom);
  if (protocolsCfg.jsonRpc.enabled) {
    orderedMatchers.push(jsonRpcMatcher);
  }
  if (protocolsCfg.graphql.enabled) {
    orderedMatchers.push(graphqlMatcher);
  }
  if (protocolsCfg.rest.enabled) {
    orderedMatchers.push(restMatcher);
  }

  function register(matcher) {
    const wrapped = wrapCustomMatcher(matcher, orderedMatchers.length);
    // Insert custom matchers at highest priority (before built-in protocols)
    orderedMatchers.unshift(wrapped);
    return wrapped;
  }

  function listProtocols() {
    return orderedMatchers.map((m) => m.name);
  }

  function detect(input, matchingCfg) {
    const rules = matchingCfg?.rules ?? [];
    const { request, signatureOverride } = applyCustomRules(input, rules, matchingCfg);

    for (const matcher of orderedMatchers) {
      const detection = matcher.detect(request, matchingCfg);
      if (detection && detection.matched) {
        return {
          matcher,
          protocol: matcher.name,
          detection,
          request,
          signatureOverride
        };
      }
    }

    // Fallback to REST matcher if REST was disabled but no specialized protocol matched
    return {
      matcher: restMatcher,
      protocol: restMatcher.name,
      detection: { matched: true },
      request,
      signatureOverride
    };
  }

  function computeSignature(input, matchingCfg) {
    const resolved = detect(input, matchingCfg);
    if (resolved.signatureOverride) {
      return resolved.signatureOverride;
    }
    return resolved.matcher.buildSignature(resolved.request, matchingCfg, resolved.detection);
  }

  function formatLabel(input, matchingCfg) {
    const resolved = detect(input, matchingCfg);
    return resolved.matcher.formatLabel(resolved.request, matchingCfg, resolved.detection);
  }

  function getMetadata(input, matchingCfg) {
    const resolved = detect(input, matchingCfg);
    return resolved.matcher.getMetadata(resolved.request, matchingCfg, resolved.detection);
  }

  /**
   * Produces rich diagnostic info explaining why an incoming request did not match any fixture.
   */
  function explainMiss(input, candidates = [], matchingCfg = {}, context = {}) {
    const resolved = detect(input, matchingCfg);
    const signature = resolved.signatureOverride
      ? resolved.signatureOverride
      : resolved.matcher.buildSignature(resolved.request, matchingCfg, resolved.detection);
    const label = resolved.matcher.formatLabel(resolved.request, matchingCfg, resolved.detection);
    const normalizedIncoming = resolved.matcher.normalize(resolved.request, matchingCfg);

    if (!Array.isArray(candidates) || candidates.length === 0) {
      return {
        protocol: resolved.protocol,
        label,
        signature,
        normalizedRequest: normalizedIncoming,
        closestMatches: [],
        hint: "No fixtures are currently loaded. Run in 'record' or 'auto' mode to capture fixtures."
      };
    }

    // Check if the exact signature exists under a different scenario or session
    const sameSigDiffContext = candidates.filter((entry) => entry.signature === signature);
    if (sameSigDiffContext.length > 0) {
      const availableScenarios = Array.from(
        new Set(sameSigDiffContext.map((e) => e.scenario || "default"))
      );
      const availableSessions = Array.from(
        new Set(sameSigDiffContext.map((e) => e.sessionId || "default"))
      );
      return {
        protocol: resolved.protocol,
        label,
        signature,
        normalizedRequest: normalizedIncoming,
        closestMatches: sameSigDiffContext.slice(0, 3).map((entry) => ({
          signature: entry.signature,
          protocol: entry.protocol || "rest",
          label: entry.protocol
            ? `${entry.protocol} ${entry.request?.url || ""}`
            : `${entry.request?.method || "GET"} ${entry.request?.url || ""}`,
          reasons: [
            context.scenario && !availableScenarios.includes(context.scenario)
              ? `fixture recorded for scenario(s) [${availableScenarios.join(", ")}], active scenario is "${context.scenario}"`
              : `fixture recorded for session(s) [${availableSessions.join(", ")}], active session is "${context.sessionId || "default"}"`
          ]
        })),
        hint: `Matching signature exists in another scenario/session (scenarios: ${availableScenarios.join(", ")}; sessions: ${availableSessions.join(", ")}).`
      };
    }

    let incomingPath = "";
    try {
      incomingPath = normalizeUrl(resolved.request.url || "/", matchingCfg).split("?")[0];
    } catch {
      incomingPath = String(resolved.request.url || "").split("?")[0];
    }

    const scored = [];
    const seenSignatures = new Set();

    for (const entry of candidates) {
      if (!entry || !entry.request || seenSignatures.has(entry.signature)) continue;
      seenSignatures.add(entry.signature);

      let score = 0;
      let hasRelevantOverlap = false;
      let recPath = "";
      try {
        recPath = normalizeUrl(entry.request.url || "/", matchingCfg).split("?")[0];
      } catch {
        recPath = String(entry.request.url || "").split("?")[0];
      }

      if (recPath === incomingPath) {
        score += 5;
        hasRelevantOverlap = true;
      } else if (
        incomingPath &&
        recPath &&
        incomingPath !== "/" &&
        recPath !== "/" &&
        (recPath.includes(incomingPath) || incomingPath.includes(recPath))
      ) {
        score += 2;
        hasRelevantOverlap = true;
      }

      const entryProtocol = entry.protocol || detect(entry.request, matchingCfg).protocol;
      if (entryProtocol === resolved.protocol) score += 4;

      if (
        (entry.request.method || "GET").toUpperCase() ===
        (resolved.request.method || "GET").toUpperCase()
      ) {
        score += 1;
      }

      if (resolved.protocol === "json-rpc" && entryProtocol === "json-rpc") {
        const recMeta = jsonRpcMatcher.getMetadata(entry.request, matchingCfg);
        const incMeta = resolved.matcher.getMetadata(resolved.request, matchingCfg);
        if (incMeta.rpcMethod && recMeta.rpcMethod === incMeta.rpcMethod) {
          score += 6;
          hasRelevantOverlap = true;
        }
      }

      if (resolved.protocol === "graphql" && entryProtocol === "graphql") {
        const recMeta = graphqlMatcher.getMetadata(entry.request, matchingCfg);
        const incMeta = resolved.matcher.getMetadata(resolved.request, matchingCfg);
        if (incMeta.operationName && recMeta.operationName === incMeta.operationName) {
          score += 6;
          hasRelevantOverlap = true;
        }
      }

      if (hasRelevantOverlap && score >= 5) {
        const reasons =
          typeof resolved.matcher.explainDiff === "function"
            ? resolved.matcher.explainDiff(resolved.request, entry, matchingCfg)
            : ["request did not match recorded fixture"];
        const entryLabel = formatLabel(entry.request, matchingCfg);
        scored.push({
          score,
          signature: entry.signature,
          protocol: entryProtocol,
          label: entryLabel,
          reasons
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const closestMatches = scored.slice(0, 3).map(({ score: _score, ...rest }) => rest);

    return {
      protocol: resolved.protocol,
      label,
      signature,
      normalizedRequest: normalizedIncoming,
      closestMatches,
      hint:
        closestMatches.length > 0
          ? `Found ${closestMatches.length} similar fixture(s) — check differences above or record in 'auto'/'record' mode.`
          : `No similar fixtures found for ${label}. Run in 'record' or 'auto' mode to capture it.`
    };
  }

  return {
    config: protocolsCfg,
    register,
    listProtocols,
    detect,
    computeSignature,
    formatLabel,
    getMetadata,
    explainMiss
  };
}

export { createRestProtocolMatcher } from "./rest.js";
export {
  adaptJsonRpcResponse,
  createJsonRpcProtocolMatcher,
  detectJsonRpcRequest,
  isJsonRpcRequestObject
} from "./jsonrpc.js";
export {
  canonicalizeGraphQLQuery,
  createGraphQLProtocolMatcher,
  detectGraphQLRequest,
  parseGraphQLDocument
} from "./graphql.js";
