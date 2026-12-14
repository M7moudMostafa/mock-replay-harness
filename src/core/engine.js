import { buildRequestSignature, shouldInterceptUrl } from "./matcher.js";
import { DEFAULT_REDACT_KEYS, normalizeHeaders, scrubObject } from "./scrubber.js";

function extractFixtureList(fixtures) {
  if (!fixtures) return [];
  if (Array.isArray(fixtures)) return fixtures;
  if (Array.isArray(fixtures.fixtures)) return fixtures.fixtures;
  return [];
}

export class MockReplayEngine {
  constructor(options = {}) {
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
    this.stats = {
      hits: 0,
      misses: 0,
      recorded: 0,
      passthrough: 0
    };

    this.fixtureMap = new Map();
    this.loadFixtures(options.fixtures);
  }

  getMode() {
    return this.mode;
  }

  setMode(mode) {
    this.mode = mode;
  }

  isReplayOnlyMode() {
    return this.mode === "replay" || this.mode === "strict";
  }

  isPassthroughMode() {
    return this.mode === "passthrough";
  }

  shouldIntercept(url) {
    if (this.mode === "passthrough") {
      return false;
    }
    return shouldInterceptUrl(url, this.include, this.exclude, this.baseUrl);
  }

  computeSignature(input) {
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

  findMatch(input) {
    const signature = this.computeSignature(input);
    const entry = this.fixtureMap.get(signature) ?? null;
    return { signature, entry };
  }

  notifyHit(entry) {
    this.stats.hits += 1;
    if (this.onReplay) {
      this.onReplay(entry);
    }
  }

  notifyMiss(signature, request) {
    this.stats.misses += 1;
    if (this.onMiss) {
      this.onMiss(signature, request);
    }
  }

  notifyPassthrough() {
    this.stats.passthrough += 1;
  }

  async record(input, response, durationMs) {
    const signature = this.computeSignature(input);
    const method = (input.method || "GET").toUpperCase();

    const entry = {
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

  loadFixtures(fixtures) {
    const list = extractFixtureList(fixtures);
    for (const entry of list) {
      if (entry && typeof entry.signature === "string") {
        this.fixtureMap.set(entry.signature, entry);
      }
    }
  }

  getFixtures() {
    return Array.from(this.fixtureMap.values());
  }

  clearFixtures() {
    this.fixtureMap.clear();
  }

  getStats() {
    return { ...this.stats };
  }

  resetStats() {
    this.stats = { hits: 0, misses: 0, recorded: 0, passthrough: 0 };
  }
}
