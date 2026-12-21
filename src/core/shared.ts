/**
 * Shared, browser-safe internal utilities for object inspection, deep cloning,
 * header normalization, JSONPath parsing, regex compilation, and body parsing.
 */

import type { CompiledRegexRule, HeadersInput, JsonPathToken } from "./types.js";

/**
 * Type guard checking whether a value is a non-null, non-array plain object.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Converts a non-nullish unknown value into a readable string without producing "[object Object]".
 */
export function formatUnknownValue(value: unknown): string {
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return `${value as string | number | boolean}`;
}

/**
 * Recursively clones plain objects and arrays while protecting against circular references.
 */
export function cloneDeep<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]" as unknown as T;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => cloneDeep(item, seen)) as unknown as T;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    copy[k] = cloneDeep(v, seen);
  }
  return copy as T;
}

/**
 * Normalizes various header representations (Headers, tuples, plain objects)
 * into a plain lowercase-keyed record without mutating the input.
 */
export function normalizeHeaders(headers?: HeadersInput): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) return result;

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value;
    });
    return result;
  }

  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        result[String(pair[0]).toLowerCase()] = String(pair[1]);
      }
    }
    return result;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }

  return result;
}

/**
 * Parses a simplified JSONPath expression (supporting dot keys, bracket keys/indices,
 * wildcards `*` / `[*]`, and recursive descent `..`) into structured tokens.
 */
export function parseJsonPath(pathExpr: string): JsonPathToken[] {
  let expr = String(pathExpr).trim();
  if (expr === "$") return [];
  if (expr.startsWith("$")) {
    expr = expr.slice(1);
  }

  const tokens: JsonPathToken[] = [];
  let i = 0;

  while (i < expr.length) {
    if (expr[i] === ".") {
      if (expr[i + 1] === ".") {
        tokens.push({ type: "descend" });
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (expr[i] === "[") {
      const closeIndex = expr.indexOf("]", i + 1);
      if (closeIndex === -1) break;
      const inside = expr.slice(i + 1, closeIndex).trim();
      if (inside === "*" || inside === "") {
        tokens.push({ type: "wildcard" });
      } else if (
        (inside.startsWith("'") && inside.endsWith("'")) ||
        (inside.startsWith('"') && inside.endsWith('"'))
      ) {
        tokens.push({ type: "key", value: inside.slice(1, -1) });
      } else if (/^\d+$/.test(inside)) {
        tokens.push({ type: "index", value: Number(inside) });
      } else {
        tokens.push({ type: "key", value: inside });
      }
      i = closeIndex + 1;
      continue;
    }

    let end = i;
    while (end < expr.length && expr[end] !== "." && expr[end] !== "[") {
      end += 1;
    }
    const segment = expr.slice(i, end);
    if (segment === "*") {
      tokens.push({ type: "wildcard" });
    } else {
      tokens.push({ type: "key", value: segment });
    }
    i = end;
  }

  return tokens;
}

/**
 * Compiles an array of RegExp or `{ pattern, replacement/placeholder }` rules
 * into global RegExp instances paired with their replacement string.
 */
export function compileRegexPatterns(
  patterns: ReadonlyArray<
    RegExp | { pattern: RegExp | string; replacement?: string; placeholder?: string }
  >,
  defaultValue: string,
  valueKey: "replacement" | "placeholder"
): CompiledRegexRule[] {
  if (patterns.length === 0) return [];
  return patterns.map((item) => {
    if (item instanceof RegExp) {
      const flags = item.flags.includes("g") ? item.flags : `${item.flags}g`;
      return {
        regex: new RegExp(item.source, flags),
        value: defaultValue
      };
    }
    const raw = item.pattern;
    const regex =
      raw instanceof RegExp
        ? new RegExp(raw.source, raw.flags.includes("g") ? raw.flags : `${raw.flags}g`)
        : new RegExp(raw, "g");
    return {
      regex,
      value: item[valueKey] ?? defaultValue
    };
  });
}

/**
 * Parses a raw Fetch or XMLHttpRequest request body into a JSON-friendly value.
 */
export function parseStructuredBody(raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (typeof URLSearchParams !== "undefined" && raw instanceof URLSearchParams) {
    return raw.toString();
  }
  return raw;
}
