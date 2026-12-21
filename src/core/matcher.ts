import { normalizeProtocolsConfig } from "./config.js";
import {
  normalizeRequest,
  normalizeUrl,
  resolveMatchingOptions,
  shouldInterceptUrl,
  type MatchingConfigInput
} from "./normalize.js";
import { createProtocolRegistry } from "./protocols/index.js";
import type {
  CustomProtocolMatcher,
  FixtureEntry,
  MockReplayEngineOptions,
  RequestInput,
  RequestMatcher
} from "./types.js";

export { normalizeRequest, normalizeUrl, shouldInterceptUrl };

export type MatcherOptionsInput = MatchingConfigInput & MockReplayEngineOptions;

/**
 * Builds a deterministic signature string for a REST, JSON-RPC 2.0, GraphQL,
 * or custom-protocol request.
 */
export function buildRequestSignature(
  input: RequestInput,
  options: MatcherOptionsInput = {}
): string {
  const cfg = resolveMatchingOptions(options);
  const protocols = normalizeProtocolsConfig(options);
  const registry = createProtocolRegistry({
    ...protocols,
    customMatchers: cfg.customMatchers
  });
  return registry.computeSignature(input, cfg);
}

/**
 * Creates a reusable, modular, deterministic request matcher bound to validated
 * matching and protocol rules.
 */
export function createRequestMatcher(options: MatcherOptionsInput = {}): RequestMatcher {
  const cfg = resolveMatchingOptions(options);
  const protocols = normalizeProtocolsConfig(options);
  const registry = createProtocolRegistry({
    ...protocols,
    customMatchers: cfg.customMatchers
  });

  return {
    config: {
      exact: cfg.exact,
      ignoreQueryParams: [...cfg.ignoreQueryParams],
      ignoreBodyFields: [...cfg.ignoreBodyFields],
      ignoreHeaders: [...cfg.ignoreHeaders],
      matchHeaders: cfg.matchHeaders === "all" ? "all" : [...cfg.matchHeaders],
      ignorePaths: [...cfg.ignorePaths],
      ignoreUuids: cfg.ignoreUuids,
      ignoreTimestamps: cfg.ignoreTimestamps,
      ignoreNonces: cfg.ignoreNonces,
      normalizeTrailingSlash: cfg.normalizeTrailingSlash,
      ignorePatterns: [...cfg.ignorePatterns],
      customMatchers: [...cfg.customMatchers],
      rules: [...cfg.rules],
      baseUrl: cfg.baseUrl
    },
    protocols: registry.config,
    registry,
    registerProtocol: (matcher: CustomProtocolMatcher) => registry.register(matcher),
    listProtocols: () => registry.listProtocols(),
    detectProtocol: (input: RequestInput) => registry.detect(input, cfg),
    formatLabel: (input: RequestInput) => registry.formatLabel(input, cfg),
    getMetadata: (input: RequestInput) => registry.getMetadata(input, cfg),
    normalizeUrl: (url: string) => normalizeUrl(url, cfg),
    normalizeRequest: (input: RequestInput) => normalizeRequest(input, cfg),
    computeSignature: (input: RequestInput) => registry.computeSignature(input, cfg),
    explainMiss: (
      input: RequestInput,
      candidates?: FixtureEntry[],
      context?: { sessionId?: string; scenario?: string }
    ) => registry.explainMiss(input, candidates, cfg, context)
  };
}
