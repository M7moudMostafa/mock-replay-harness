export type HarnessMode = "record" | "replay" | "auto" | "passthrough" | "strict";

export type UrlPattern = string | RegExp;

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface RecordedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: unknown;
  contentType?: string;
}

export interface FixtureEntry {
  signature: string;
  recordedAt: string;
  durationMs?: number;
  request: RecordedRequest;
  response: RecordedResponse;
}

export interface FixtureFileSchema {
  schemaVersion: 1;
  updatedAt: string;
  fixtures: FixtureEntry[];
}

export interface MatchRequestInput {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface MatchOptions {
  ignoreFields?: string[];
  ignoreQueryParams?: string[];
  matchHeaders?: string[];
  baseUrl?: string;
}

export type CustomMatchFn = (input: MatchRequestInput) => string;

export interface HarnessStats {
  hits: number;
  misses: number;
  recorded: number;
  passthrough: number;
}

export interface HarnessOptions {
  /**
   * Execution mode:
   * - "record": Sends real requests to the backend and persists responses as fixtures.
   * - "replay" (or "strict"): Serves responses exclusively from recorded fixtures; never hits the real backend.
   * - "auto": Replays if a matching fixture exists; otherwise sends a real request and records it.
   * - "passthrough": Disables interception and forwards all requests directly to the network.
   */
  mode?: HarnessMode;
  fixtures?: FixtureEntry[] | FixtureFileSchema;
  ignoreFields?: string[];
  ignoreQueryParams?: string[];
  matchHeaders?: string[];
  redactKeys?: string[];
  include?: UrlPattern[];
  exclude?: UrlPattern[];
  onRecord?: (entry: FixtureEntry) => void | Promise<void>;
  onReplay?: (entry: FixtureEntry) => void;
  onMiss?: (signature: string, request: MatchRequestInput) => void;
  matchFn?: CustomMatchFn;
  replayDelayMs?: number;
  baseUrl?: string;
  interceptFetch?: boolean;
  interceptXHR?: boolean;
}

export class MockReplayMissError extends Error {
  public readonly signature: string;
  public readonly method: string;
  public readonly url: string;

  constructor(signature: string, method: string, url: string) {
    super(
      `[Mock & Replay Harness] No recorded fixture found in replay mode for ${method} ${url} (signature: ${signature})`
    );
    this.name = "MockReplayMissError";
    this.signature = signature;
    this.method = method;
    this.url = url;
  }
}
