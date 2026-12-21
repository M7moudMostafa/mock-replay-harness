import { normalizeProtocolsConfig } from "../config.js";
import { normalizeRequest, normalizeUrl } from "../normalize.js";
import { isPlainObject } from "../shared.js";
import type {
  CustomProtocolMatcher,
  DetectedProtocolMatch,
  FixtureEntry,
  MatchingRule,
  MissCandidate,
  MissDiagnostics,
  MockReplayEngineOptions,
  NormalizedMatchingConfig,
  NormalizedProtocolsConfig,
  ProtocolDetectionResult,
  ProtocolMatcher,
  ProtocolMetadata,
  ProtocolName,
  ProtocolRegistry,
  RequestInput
} from "../types.js";
import { createGraphQLProtocolMatcher } from "./graphql.js";
import { createJsonRpcProtocolMatcher } from "./jsonrpc.js";
import { createRestProtocolMatcher } from "./rest.js";

function wrapCustomMatcher(rawMatcher: CustomProtocolMatcher, index: number): ProtocolMatcher {
  if (typeof rawMatcher === "function") {
    const customName = `custom-${index + 1}`;
    return {
      name: customName,
      detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolDetectionResult {
        const result = rawMatcher(input, matchingCfg as NormalizedMatchingConfig);
        if (typeof result === "string" && result.length > 0) {
          return { matched: true, signature: result };
        }
        return { matched: false };
      },
      normalize(input: RequestInput, matchingCfg?: NormalizedMatchingConfig) {
        return normalizeRequest(input, matchingCfg);
      },
      buildSignature(
        input: RequestInput,
        matchingCfg?: NormalizedMatchingConfig,
        detection?: ProtocolDetectionResult
      ): string {
        if (detection && typeof detection.signature === "string") {
          return detection.signature;
        }
        return String(rawMatcher(input, matchingCfg as NormalizedMatchingConfig) || "");
      },
      formatLabel(input: RequestInput): string {
        return `Custom: ${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
      },
      getMetadata(): ProtocolMetadata {
        return { protocol: customName };
      },
      explainDiff(): string[] {
        return [`did not match custom matcher "${customName}"`];
      }
    };
  }

  const name = rawMatcher.name;
  const detectFn = (rawMatcher.detect || rawMatcher.test)!;

  return {
    name,
    detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolDetectionResult {
      const result = detectFn(input, matchingCfg as NormalizedMatchingConfig);
      if (isPlainObject(result)) {
        return { ...result, matched: Boolean(result.matched ?? true) };
      }
      return { matched: Boolean(result) };
    },
    normalize(input: RequestInput, matchingCfg?: NormalizedMatchingConfig) {
      if (typeof rawMatcher.normalize === "function") {
        return rawMatcher.normalize(input, matchingCfg as NormalizedMatchingConfig);
      }
      return normalizeRequest(input, matchingCfg);
    },
    buildSignature(
      input: RequestInput,
      matchingCfg?: NormalizedMatchingConfig,
      detection?: ProtocolDetectionResult
    ): string {
      if (typeof rawMatcher.buildSignature === "function") {
        return rawMatcher.buildSignature(input, matchingCfg as NormalizedMatchingConfig, detection);
      }
      if (typeof rawMatcher.computeSignature === "function") {
        return rawMatcher.computeSignature(
          input,
          matchingCfg as NormalizedMatchingConfig,
          detection
        );
      }
      const norm = this.normalize(input, matchingCfg);
      return `${name.toUpperCase()}::${JSON.stringify(norm)}`;
    },
    adaptResponse:
      typeof rawMatcher.adaptResponse === "function"
        ? (entry, rawInput, meta) => rawMatcher.adaptResponse!(entry, rawInput, meta)
        : undefined,
    resolveBatchFallback:
      typeof rawMatcher.resolveBatchFallback === "function"
        ? (rawInput, resolveSingle) => rawMatcher.resolveBatchFallback!(rawInput, resolveSingle)
        : undefined,
    formatLabel(
      input: RequestInput,
      matchingCfg?: NormalizedMatchingConfig,
      detection?: ProtocolDetectionResult
    ): string {
      if (typeof rawMatcher.formatLabel === "function") {
        return rawMatcher.formatLabel(input, matchingCfg as NormalizedMatchingConfig, detection);
      }
      return `${name}: ${(input.method || "GET").toUpperCase()} ${input.url || "/"}`;
    },
    getMetadata(
      input: RequestInput,
      matchingCfg?: NormalizedMatchingConfig,
      detection?: ProtocolDetectionResult
    ): ProtocolMetadata {
      if (typeof rawMatcher.getMetadata === "function") {
        return {
          protocol: name,
          ...rawMatcher.getMetadata(input, matchingCfg as NormalizedMatchingConfig, detection)
        };
      }
      return { protocol: name };
    },
    explainDiff(
      incomingInput: RequestInput,
      candidateEntry: FixtureEntry,
      matchingCfg?: NormalizedMatchingConfig
    ): string[] {
      if (typeof rawMatcher.explainDiff === "function") {
        return rawMatcher.explainDiff(
          incomingInput,
          candidateEntry,
          matchingCfg as NormalizedMatchingConfig
        );
      }
      return [`did not match custom matcher "${name}"`];
    }
  };
}

/**
 * Applies optional custom matching rules (pre-normalization transforms or custom signature overrides)
 * without mutating the original input.
 */
function applyCustomRules(
  input: RequestInput,
  rules: readonly MatchingRule[],
  matchingCfg?: NormalizedMatchingConfig
): { request: RequestInput; signatureOverride: string | null } {
  if (rules.length === 0) {
    return { request: input, signatureOverride: null };
  }

  let current = input;
  for (const rule of rules) {
    if (typeof rule === "function") {
      const result = rule(current, matchingCfg as NormalizedMatchingConfig);
      if (typeof result === "string" && result.length > 0) {
        return { request: current, signatureOverride: result };
      }
      if (isPlainObject(result)) {
        current = result as unknown as RequestInput;
      }
      continue;
    }

    if (
      typeof rule.match === "function" &&
      !rule.match(current, matchingCfg as NormalizedMatchingConfig)
    ) {
      continue;
    }

    if (typeof rule.transform === "function") {
      const transformed = rule.transform(current, matchingCfg as NormalizedMatchingConfig);
      if (isPlainObject(transformed)) {
        current = transformed;
      }
    }

    if (typeof rule.signature === "function") {
      const sig = rule.signature(current, matchingCfg as NormalizedMatchingConfig);
      if (typeof sig === "string" && sig.length > 0) {
        return { request: current, signatureOverride: sig };
      }
    }
  }

  return { request: current, signatureOverride: null };
}

export type CreateProtocolRegistryOptions =
  | (NormalizedProtocolsConfig & { customMatchers?: CustomProtocolMatcher[] })
  | (MockReplayEngineOptions & { customMatchers?: CustomProtocolMatcher[] });

function isNormalizedProtocolsConfig(value: unknown): value is NormalizedProtocolsConfig {
  return (
    isPlainObject(value) &&
    isPlainObject(value.rest) &&
    isPlainObject(value.jsonRpc) &&
    isPlainObject(value.graphql) &&
    Array.isArray(value.custom)
  );
}

/**
 * Creates a modular ProtocolRegistry that routes requests through custom matchers,
 * JSON-RPC 2.0, GraphQL, and REST matchers in deterministic priority order.
 */
export function createProtocolRegistry(
  options: CreateProtocolRegistryOptions = {}
): ProtocolRegistry {
  const protocolsCfg = isNormalizedProtocolsConfig(options)
    ? options
    : normalizeProtocolsConfig(options);

  const customFromMatching = Array.isArray(options.customMatchers) ? options.customMatchers : [];
  const customFromProtocols = protocolsCfg.custom;
  const allCustom = [...customFromMatching, ...customFromProtocols].map((m, idx) =>
    wrapCustomMatcher(m, idx)
  );

  const jsonRpcMatcher = createJsonRpcProtocolMatcher(protocolsCfg.jsonRpc);
  const graphqlMatcher = createGraphQLProtocolMatcher(protocolsCfg.graphql);
  const restMatcher = createRestProtocolMatcher();

  const orderedMatchers: ProtocolMatcher[] = [...allCustom];
  if (protocolsCfg.jsonRpc.enabled) {
    orderedMatchers.push(jsonRpcMatcher);
  }
  if (protocolsCfg.graphql.enabled) {
    orderedMatchers.push(graphqlMatcher);
  }
  if (protocolsCfg.rest.enabled) {
    orderedMatchers.push(restMatcher);
  }

  function register(matcher: CustomProtocolMatcher): ProtocolMatcher {
    const wrapped = wrapCustomMatcher(matcher, orderedMatchers.length);
    orderedMatchers.unshift(wrapped);
    return wrapped;
  }

  function listProtocols(): ProtocolName[] {
    return orderedMatchers.map((m) => m.name);
  }

  function detect(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig
  ): DetectedProtocolMatch {
    const rules = matchingCfg?.rules ?? [];
    const { request, signatureOverride } = applyCustomRules(input, rules, matchingCfg);

    for (const matcher of orderedMatchers) {
      const detection = matcher.detect(request, matchingCfg);
      if (detection.matched) {
        return {
          matcher,
          protocol: matcher.name,
          detection,
          request,
          signatureOverride
        };
      }
    }

    return {
      matcher: restMatcher,
      protocol: restMatcher.name,
      detection: { matched: true },
      request,
      signatureOverride
    };
  }

  function computeSignature(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string {
    const resolved = detect(input, matchingCfg);
    if (resolved.signatureOverride) {
      return resolved.signatureOverride;
    }
    return resolved.matcher.buildSignature(resolved.request, matchingCfg, resolved.detection);
  }

  function formatLabel(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string {
    const resolved = detect(input, matchingCfg);
    return resolved.matcher.formatLabel(resolved.request, matchingCfg, resolved.detection);
  }

  function getMetadata(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig
  ): ProtocolMetadata {
    const resolved = detect(input, matchingCfg);
    return resolved.matcher.getMetadata(resolved.request, matchingCfg, resolved.detection);
  }

  /**
   * Produces rich diagnostic info explaining why an incoming request did not match any fixture.
   */
  function explainMiss(
    input: RequestInput,
    candidates: FixtureEntry[] = [],
    matchingCfg?: NormalizedMatchingConfig,
    context: { sessionId?: string; scenario?: string } = {}
  ): MissDiagnostics {
    const resolved = detect(input, matchingCfg);
    const signature = resolved.signatureOverride
      ? resolved.signatureOverride
      : resolved.matcher.buildSignature(resolved.request, matchingCfg, resolved.detection);
    const label = resolved.matcher.formatLabel(resolved.request, matchingCfg, resolved.detection);
    const normalizedIncoming = resolved.matcher.normalize(resolved.request, matchingCfg);

    if (candidates.length === 0) {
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
            ? `${entry.protocol} ${entry.request.url}`
            : `${entry.request.method} ${entry.request.url}`,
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
      incomingPath = String(resolved.request.url).split("?")[0];
    }

    const scored: Array<MissCandidate & { score: number }> = [];
    const seenSignatures = new Set<string>();

    for (const entry of candidates) {
      if (seenSignatures.has(entry.signature)) continue;
      seenSignatures.add(entry.signature);

      let score = 0;
      let hasRelevantOverlap = false;
      let recPath = "";
      try {
        recPath = normalizeUrl(entry.request.url || "/", matchingCfg).split("?")[0];
      } catch {
        recPath = String(entry.request.url).split("?")[0];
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
        const reasons = resolved.matcher.explainDiff(resolved.request, entry, matchingCfg);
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
    const closestMatches: MissCandidate[] = scored
      .slice(0, 3)
      .map(({ score: _s, ...rest }) => rest);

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
  isJsonRpcRequestObject,
  type JsonRpcDetectionResult,
  type JsonRpcRequestObject
} from "./jsonrpc.js";
export {
  canonicalizeGraphQLQuery,
  createGraphQLProtocolMatcher,
  detectGraphQLRequest,
  parseGraphQLDocument,
  type GraphQLDetectionResult,
  type GraphQLOperationDef,
  type GraphQLToken,
  type ParsedGraphQLDocument,
  type ParsedGraphQLOperation
} from "./graphql.js";
