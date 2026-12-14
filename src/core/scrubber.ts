export const DEFAULT_REDACT_KEYS: readonly string[] = [
  "authorization",
  "cookie",
  "set-cookie",
  "token",
  "access_token",
  "refresh_token",
  "password",
  "secret",
  "apikey",
  "api_key",
  "x-api-key"
];

export const REDACTED_PLACEHOLDER = "[REDACTED]";

function scrubInternal(
  input: unknown,
  normalizedSet: Set<string>,
  seen: WeakSet<object>
): unknown {
  if (input === null || input === undefined || typeof input !== "object") {
    return input;
  }

  if (seen.has(input)) {
    return "[Circular]";
  }
  seen.add(input);

  if (Array.isArray(input)) {
    return input.map((item) => scrubInternal(item, normalizedSet, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (normalizedSet.has(key.toLowerCase())) {
      output[key] = REDACTED_PLACEHOLDER;
    } else {
      output[key] = scrubInternal(value, normalizedSet, seen);
    }
  }

  return output;
}

/**
 * Recursively redacts sensitive fields from objects and arrays using case-insensitive key matching.
 */
export function scrubObject<T>(
  input: T,
  redactKeys: readonly string[] = DEFAULT_REDACT_KEYS
): T {
  const normalizedSet = new Set(redactKeys.map((k) => k.toLowerCase()));
  return scrubInternal(input, normalizedSet, new WeakSet<object>()) as T;
}

/**
 * Normalizes various header representations (Headers, tuples, plain objects) into a plain lowercase-keyed record.
 */
export function normalizeHeaders(
  headers?: HeadersInit | Record<string, string | string[] | undefined> | null
): Record<string, string> {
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
