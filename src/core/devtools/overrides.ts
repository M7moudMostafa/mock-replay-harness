/**
 * Non-destructive live response override manager.
 * Allows editing status codes, headers, and response bodies at runtime in DevTools Studio
 * without mutating original recorded fixtures unless the user explicitly commits changes.
 * Browser-safe: zero Node.js built-ins.
 */

import { cloneDeep, normalizeHeaders } from "../shared.js";
import { getFixtureIdentityKey } from "../strict.js";
import type { FixtureEntry, HeadersInput, LiveResponseOverride } from "../types.js";

export interface ResponseOverridePatch {
  status?: number;
  statusText?: string;
  headers?: HeadersInput;
  body?: unknown;
  contentType?: string;
}

export class LiveOverrideStore {
  private readonly _overrides = new Map<string, LiveResponseOverride>();

  setOverride(key: string, signature: string, patch: ResponseOverridePatch): LiveResponseOverride {
    const existing = this._overrides.get(key);
    const next: LiveResponseOverride = {
      key,
      signature,
      ...(patch.status !== undefined
        ? { status: patch.status }
        : existing?.status !== undefined
          ? { status: existing.status }
          : {}),
      ...(patch.statusText !== undefined
        ? { statusText: patch.statusText }
        : existing?.statusText !== undefined
          ? { statusText: existing.statusText }
          : {}),
      ...(patch.headers !== undefined
        ? { headers: normalizeHeaders(patch.headers) }
        : existing?.headers !== undefined
          ? { headers: { ...existing.headers } }
          : {}),
      ...(patch.body !== undefined
        ? { body: cloneDeep(patch.body) }
        : existing?.body !== undefined
          ? { body: cloneDeep(existing.body) }
          : {}),
      ...(patch.contentType !== undefined
        ? { contentType: patch.contentType }
        : existing?.contentType !== undefined
          ? { contentType: existing.contentType }
          : {}),
      updatedAt: new Date().toISOString()
    };
    this._overrides.set(key, next);
    return this._cloneOverride(next);
  }

  getOverride(key: string): LiveResponseOverride | null {
    const found = this._overrides.get(key);
    return found ? this._cloneOverride(found) : null;
  }

  hasOverride(key: string): boolean {
    return this._overrides.has(key);
  }

  listOverrides(): LiveResponseOverride[] {
    return Array.from(this._overrides.values()).map((o) => this._cloneOverride(o));
  }

  restoreOverride(key: string): boolean {
    return this._overrides.delete(key);
  }

  restoreAll(): void {
    this._overrides.clear();
  }

  /**
   * Returns a cloned FixtureEntry with any active live override applied,
   * never mutating the original stored entry.
   */
  applyOverride(entry: FixtureEntry): { entry: FixtureEntry; overridden: boolean } {
    const key = getFixtureIdentityKey(entry);
    const override = this._overrides.get(key);
    if (!override) {
      return { entry, overridden: false };
    }

    const mergedHeaders: Record<string, string> = {
      ...(override.headers !== undefined ? override.headers : entry.response.headers),
      "x-mock-replay-override": "true"
    };

    const patchedEntry: FixtureEntry = {
      ...entry,
      response: {
        ...entry.response,
        status: override.status !== undefined ? override.status : entry.response.status,
        statusText:
          override.statusText !== undefined
            ? override.statusText
            : (entry.response.statusText ?? ""),
        headers: mergedHeaders,
        body:
          override.body !== undefined ? cloneDeep(override.body) : cloneDeep(entry.response.body),
        ...(override.contentType !== undefined
          ? { contentType: override.contentType }
          : entry.response.contentType
            ? { contentType: entry.response.contentType }
            : {})
      }
    };

    return { entry: patchedEntry, overridden: true };
  }

  private _cloneOverride(o: LiveResponseOverride): LiveResponseOverride {
    return {
      ...o,
      ...(o.headers ? { headers: { ...o.headers } } : {}),
      ...(o.body !== undefined ? { body: cloneDeep(o.body) } : {})
    };
  }
}
