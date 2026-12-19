import { normalizeProtocolsConfig } from "./config.js";
import {
  normalizeRequest,
  normalizeUrl,
  resolveMatchingOptions,
  shouldInterceptUrl
} from "./normalize.js";
import { createProtocolRegistry } from "./protocols/index.js";

export { normalizeRequest, normalizeUrl, shouldInterceptUrl };

/**
 * Builds a deterministic signature string for a REST, JSON-RPC 2.0, GraphQL,
 * or custom-protocol request.
 */
export function buildRequestSignature(input, options = {}) {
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
export function createRequestMatcher(options = {}) {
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
    registerProtocol: (matcher) => registry.register(matcher),
    listProtocols: () => registry.listProtocols(),
    detectProtocol: (input) => registry.detect(input, cfg),
    formatLabel: (input) => registry.formatLabel(input, cfg),
    getMetadata: (input) => registry.getMetadata(input, cfg),
    normalizeUrl: (url) => normalizeUrl(url, cfg),
    normalizeRequest: (input) => normalizeRequest(input, cfg),
    computeSignature: (input) => registry.computeSignature(input, cfg),
    explainMiss: (input, candidates, context) =>
      registry.explainMiss(input, candidates, cfg, context)
  };
}
