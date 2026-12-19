import {
  appendMatchedHeadersToSignature,
  normalizeRequest,
  normalizeUrl
} from "../normalize.js";

/**
 * Creates the built-in REST/HTTP protocol matcher.
 * Preserves 100% byte-for-byte signature compatibility with v1.x and v2.x fixtures.
 */
export function createRestProtocolMatcher() {
  return {
    name: "rest",

    detect() {
      return { matched: true };
    },

    normalize(input, matchingCfg) {
      return normalizeRequest(input, matchingCfg);
    },

    buildSignature(input, matchingCfg) {
      const normalized = normalizeRequest(input, matchingCfg);
      const baseSignature = `${normalized.method}::${normalized.url}::${JSON.stringify(normalized.body)}`;
      return appendMatchedHeadersToSignature(baseSignature, normalized.headers, matchingCfg);
    },

    formatLabel(input, matchingCfg) {
      const method = (input.method || "GET").toUpperCase();
      let url = input.url || "/";
      try {
        url = normalizeUrl(url, matchingCfg);
      } catch {
        // Keep raw URL if unparseable
      }
      return `${method} ${url}`;
    },

    getMetadata(input, matchingCfg) {
      const normalized = normalizeRequest(input, matchingCfg);
      return {
        protocol: "rest",
        method: normalized.method,
        url: normalized.url
      };
    },

    explainDiff(incomingInput, candidateEntry, matchingCfg) {
      const reasons = [];
      const incoming = normalizeRequest(incomingInput, matchingCfg);
      const recorded = normalizeRequest(candidateEntry.request || {}, matchingCfg);

      if (incoming.url !== recorded.url) {
        const incPath = incoming.url.split("?")[0];
        const recPath = recorded.url.split("?")[0];
        if (incPath === recPath) {
          reasons.push(`same path "${incPath}", different query params (${recorded.url} vs ${incoming.url})`);
        } else {
          reasons.push(`different URL (recorded "${recorded.url}" vs received "${incoming.url}")`);
        }
      }
      if (incoming.method !== recorded.method) {
        reasons.push(`different HTTP method (recorded ${recorded.method} vs received ${incoming.method})`);
      }
      if (JSON.stringify(incoming.body) !== JSON.stringify(recorded.body)) {
        reasons.push("different request body");
      }
      if (reasons.length === 0) {
        reasons.push("different matched headers or scenario/session");
      }
      return reasons;
    }
  };
}
