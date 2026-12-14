export const DEFAULT_REDACT_KEYS = [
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

function scrubInternal(input, normalizedSet, seen) {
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

  const output = {};
  for (const [key, value] of Object.entries(input)) {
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
export function scrubObject(input, redactKeys = DEFAULT_REDACT_KEYS) {
  const normalizedSet = new Set(redactKeys.map((k) => k.toLowerCase()));
  return scrubInternal(input, normalizedSet, new WeakSet());
}

/**
 * Normalizes various header representations (Headers, tuples, plain objects) into a plain lowercase-keyed record.
 */
export function normalizeHeaders(headers) {
  const result = {};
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
