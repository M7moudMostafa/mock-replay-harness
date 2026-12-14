export {
  DEFAULT_REDACT_KEYS,
  FixtureStore,
  MockReplayEngine,
  MockReplayMissError,
  REDACTED_PLACEHOLDER,
  buildRequestSignature,
  normalizeHeaders,
  normalizeUrl,
  scrubObject,
  shouldInterceptUrl
} from "./core/index.js";

export type {
  CustomMatchFn,
  FixtureEntry,
  FixtureFileSchema,
  HarnessMode,
  HarnessOptions,
  HarnessStats,
  MatchOptions,
  MatchRequestInput,
  RecordedRequest,
  RecordedResponse,
  UrlPattern
} from "./core/index.js";

export {
  installFetchHarness,
  installHarness,
  installXHRHarness
} from "./browser/index.js";
export type { HarnessController } from "./browser/index.js";

export { mockReplayHarness, mockReplayVitePlugin } from "./vite/index.js";
export type { MockReplayVitePluginOptions } from "./vite/index.js";
