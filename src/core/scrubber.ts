import {
  DEFAULT_REDACT_KEYS,
  REDACTED_PLACEHOLDER,
  createSanitizer,
  normalizeHeaders
} from "./sanitizer.js";

export { DEFAULT_REDACT_KEYS, REDACTED_PLACEHOLDER, normalizeHeaders };

/**
 * Recursively redacts sensitive fields from objects and arrays using case-insensitive key matching.
 * Preserved for v1.x compatibility; for full sanitization options use `createSanitizer` or `sanitizeValue`.
 */
export function scrubObject<T = unknown>(
  input: T,
  redactKeys: readonly string[] = DEFAULT_REDACT_KEYS
): T {
  const sanitizer = createSanitizer({
    fields: [...redactKeys],
    headers: [...redactKeys],
    replaceDefaults: true,
    detectBuiltInPatterns: true,
    sanitizeJsonStrings: false
  });
  return sanitizer.sanitizeBody(input);
}
