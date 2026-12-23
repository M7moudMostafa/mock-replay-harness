/**
 * Structural JSON, header, request, and response comparator for DevTools Studio
 * and automated testing diff inspection.
 * Browser-safe: zero Node.js built-ins.
 */

import { isPlainObject, normalizeHeaders } from "../shared.js";
import type {
  DiffEntry,
  DiffReport,
  RecordedRequest,
  RecordedResponse,
  RequestInput
} from "../types.js";

function diffRecursive(before: unknown, after: unknown, path: string, out: DiffEntry[]): void {
  if (Object.is(before, after)) {
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const maxLen = Math.max(before.length, after.length);
    for (let i = 0; i < maxLen; i++) {
      const childPath = `${path}[${i}]`;
      if (i >= before.length) {
        out.push({ path: childPath, kind: "added", after: after[i] });
      } else if (i >= after.length) {
        out.push({ path: childPath, kind: "removed", before: before[i] });
      } else {
        diffRecursive(before[i], after[i], childPath, out);
      }
    }
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
    for (const key of keys) {
      const childPath = path === "$" ? `$.${key}` : `${path}.${key}`;
      const hasBefore = key in before;
      const hasAfter = key in after;
      if (!hasBefore && hasAfter) {
        out.push({ path: childPath, kind: "added", after: after[key] });
      } else if (hasBefore && !hasAfter) {
        out.push({ path: childPath, kind: "removed", before: before[key] });
      } else {
        diffRecursive(before[key], after[key], childPath, out);
      }
    }
    return;
  }

  out.push({ path, kind: "changed", before, after });
}

/**
 * Compares two arbitrary JSON-compatible values and produces a deterministic diff report.
 */
export function compareJsonValues(before: unknown, after: unknown, rootPath = "$"): DiffReport {
  const entries: DiffEntry[] = [];
  diffRecursive(before, after, rootPath, entries);
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const e of entries) {
    if (e.kind === "added") added += 1;
    else if (e.kind === "removed") removed += 1;
    else changed += 1;
  }
  return {
    equal: entries.length === 0,
    summary: {
      added,
      removed,
      changed,
      total: entries.length
    },
    entries
  };
}

/**
 * Compares two HTTP requests (method, URL, normalized headers, and body).
 */
export function compareRequests(
  original: RequestInput | RecordedRequest,
  actual: RequestInput | RecordedRequest
): DiffReport {
  const normOrig = {
    method: (original.method || "GET").toUpperCase(),
    url: original.url,
    headers: normalizeHeaders(original.headers),
    body: original.body ?? null
  };
  const normActual = {
    method: (actual.method || "GET").toUpperCase(),
    url: actual.url,
    headers: normalizeHeaders(actual.headers),
    body: actual.body ?? null
  };
  return compareJsonValues(normOrig, normActual);
}

/**
 * Compares two HTTP responses (status, statusText, normalized headers, and body).
 */
export function compareResponses(
  original: RecordedResponse,
  modified: RecordedResponse
): DiffReport {
  const normOrig = {
    status: original.status,
    statusText: original.statusText ?? "",
    headers: normalizeHeaders(original.headers),
    body: original.body ?? null
  };
  const normMod = {
    status: modified.status,
    statusText: modified.statusText ?? "",
    headers: normalizeHeaders(modified.headers),
    body: modified.body ?? null
  };
  return compareJsonValues(normOrig, normMod);
}
