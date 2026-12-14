import { buildRequestSignature, shouldInterceptUrl } from "./matcher.js";
import { DEFAULT_REDACT_KEYS, normalizeHeaders, scrubObject } from "./scrubber.js";
import type {
  CustomMatchFn,
  FixtureEntry,
  FixtureFileSchema,
  HarnessMode,
  HarnessOptions,
  HarnessStats,
  MatchRequestInput,
  RecordedResponse,
  UrlPattern
} from "./types.js";

function extractFixtureList(fixtures?: FixtureEntry[] | FixtureFileSchema): FixtureEntry[] {
  if (!fixtures) return [];
  if (Array.isArray(fixtures)) return fixtures;
  if (Array.isArray(fixtures.fixtures)) return fixtures.fixtures;
  return [];
}

export class MockReplayEngine {
  private mode: HarnessMode;
  private fixtureMap: Map<string, FixtureEntry>;
  private readonly ignoreFields: string[];
  private readonly ignoreQueryParams: string[];
  private readonly matchHeaders: string[];
  private readonly redactKeys: readonly string[];
  private readonly include?: UrlPattern[];
  private readonly exclude?: UrlPattern[];
  private readonly onRecord?: (entry: FixtureEntry) => void | Promise<void>;
  private readonly onReplay?: (entry: FixtureEntry) => void;
  private readonly onMiss?: (signature: string, request: MatchRequestInput) => void;
  private readonly matchFn?: CustomMatchFn;
  public readonly replayDelayMs: number;
  private readonly baseUrl?: string;
  private stats: HarnessStats = {
    hits: 0,
    misses: 0,
    recorded: 0,
    passthrough: 0
  };

  constructor(options: HarnessOptions = {}) {
    this.mode = options.mode ?? "replay";
    this.ignoreFields = options.ignoreFields ?? ["timestamp", "_t"];
    this.ignoreQueryParams = options.ignoreQueryParams ?? ["_t", "timestamp"];
    this.matchHeaders = options.matchHeaders ?? [];
    this.redactKeys = options.redactKeys ?? DEFAULT_REDACT_KEYS;
    this.include = options.include;
    this.exclude = options.exclude;
    this.onRecord = options.onRecord;
    this.onReplay = options.onReplay;
    this.onMiss = options.onMiss;
    this.matchFn = options.matchFn;
    this.replayDelayMs = options.replayDelayMs ?? 0;
    this.baseUrl = options.baseUrl;

    this.fixtureMap = new Map<string, FixtureEntry>();
    this.loadFixtures(options.fixtures);
  }

  getMode(): HarnessMode {
    return this.mode;
  }

  setMode(mode: HarnessMode): void {
    this.mode = mode;
  }

  isReplayOnlyMode(): boolean {
    return this.mode === "replay" || this.mode === "strict";
  }

  isPassthroughMode(): boolean {
    return this.mode === "passthrough";
  }

  shouldIntercept(url: string): boolean {
    if (this.mode === "passthrough") {
      return false;
    }
    return shouldInterceptUrl(url, this.include, this.exclude, this.baseUrl);
  }

  computeSignature(input: MatchRequestInput): string {
    if (this.matchFn) {
      return this.matchFn(input);
    }
    return buildRequestSignature(input, {
      ignoreFields: this.ignoreFields,
      ignoreQueryParams: this.ignoreQueryParams,
      matchHeaders: this.matchHeaders,
      baseUrl: this.baseUrl
    });
  }

  findMatch(input: MatchRequestInput): { signature: string; entry: FixtureEntry | null } {
    const signature = this.computeSignature(input);
    const entry = this.fixtureMap.get(signature) ?? null;
    return { signature, entry };
  }

  notifyHit(entry: FixtureEntry): void {
    this.stats.hits += 1;
    if (this.onReplay) {
      this.onReplay(entry);
    }
  }

  notifyMiss(signature: string, request: MatchRequestInput): void {
    this.stats.misses += 1;
    if (this.onMiss) {
      this.onMiss(signature, request);
    }
  }

  notifyPassthrough(): void {
    this.stats.passthrough += 1;
  }

  async record(
    input: MatchRequestInput,
    response: RecordedResponse,
    durationMs?: number
  ): Promise<FixtureEntry> {
    const signature = this.computeSignature(input);
    const method = (input.method || "GET").toUpperCase();

    const entry: FixtureEntry = {
      signature,
      recordedAt: new Date().toISOString(),
      ...(typeof durationMs === "number" ? { durationMs } : {}),
      request: {
        method,
        url: input.url,
        headers: scrubObject(normalizeHeaders(input.headers), this.redactKeys),
        body: scrubObject(input.body ?? null, this.redactKeys)
      },
      response: {
        status: response.status,
        statusText: response.statusText || "",
        headers: scrubObject(normalizeHeaders(response.headers), this.redactKeys),
        body: scrubObject(response.body, this.redactKeys),
        ...(response.contentType ? { contentType: response.contentType } : {})
      }
    };

    this.fixtureMap.set(signature, entry);
    this.stats.recorded += 1;

    if (this.onRecord) {
      await this.onRecord(entry);
    }

    return entry;
  }

  loadFixtures(fixtures?: FixtureEntry[] | FixtureFileSchema): void {
    const list = extractFixtureList(fixtures);
    for (const entry of list) {
      if (entry && typeof entry.signature === "string") {
        this.fixtureMap.set(entry.signature, entry);
      }
    }
  }

  getFixtures(): FixtureEntry[] {
    return Array.from(this.fixtureMap.values());
  }

  clearFixtures(): void {
    this.fixtureMap.clear();
  }

  getStats(): HarnessStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = { hits: 0, misses: 0, recorded: 0, passthrough: 0 };
  }
}
