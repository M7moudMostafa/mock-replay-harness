/**
 * Cross-environment (browser & Node.js) binary serialization helpers for WebSocket messages.
 * Uses pure TypeScript/JavaScript without Node.js built-in imports so it bundles cleanly for browsers.
 */

import { formatUnknownValue } from "../shared.js";
import type { RealtimeEvent, SerializedWebSocketPayload } from "../types.js";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = new Uint8Array(256);
BASE64_LOOKUP.fill(255);
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
}

/**
 * Encodes a Uint8Array into standard RFC 4648 base64.
 */
export function encodeBytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? BASE64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += has2 ? BASE64_CHARS[b2 & 63] : "=";
  }
  return out;
}

/**
 * Decodes a base64 string into a Uint8Array backed by an exact-length ArrayBuffer.
 */
export function decodeBase64ToBytes(base64: string): Uint8Array {
  const clean = String(base64 || "")
    .replace(/[\s=]+$/g, "")
    .replace(/\s+/g, "");
  if (clean.length === 0) {
    return new Uint8Array(0);
  }

  const outLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_LOOKUP[clean.charCodeAt(i)];
    const c1 = i + 1 < clean.length ? BASE64_LOOKUP[clean.charCodeAt(i + 1)] : 0;
    const c2 = i + 2 < clean.length ? BASE64_LOOKUP[clean.charCodeAt(i + 2)] : 0;
    const c3 = i + 3 < clean.length ? BASE64_LOOKUP[clean.charCodeAt(i + 3)] : 0;

    if (outIdx < outLen) out[outIdx++] = (c0 << 2) | (c1 >> 4);
    if (outIdx < outLen) out[outIdx++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (outIdx < outLen) out[outIdx++] = ((c2 & 3) << 6) | c3;
  }

  return out;
}

/**
 * Type guard checking whether a WebSocket payload is binary (ArrayBuffer, TypedArray/DataView, or Blob).
 */
export function isBinaryPayload(data: unknown): data is ArrayBuffer | ArrayBufferView | Blob {
  if (data instanceof ArrayBuffer) return true;
  if (ArrayBuffer.isView(data)) return true;
  if (typeof Blob !== "undefined" && data instanceof Blob) return true;
  return false;
}

/**
 * Serializes a WebSocket message payload (string, ArrayBuffer, TypedArray, DataView, Blob)
 * into a JSON-storable fixture representation.
 */
export async function serializeWebSocketPayload(
  data: unknown
): Promise<SerializedWebSocketPayload> {
  if (typeof data === "string") {
    return { dataType: "text", data };
  }

  if (data instanceof ArrayBuffer) {
    const bytes = new Uint8Array(data);
    return {
      dataType: "binary",
      encoding: "base64",
      byteLength: bytes.byteLength,
      data: encodeBytesToBase64(bytes)
    };
  }

  if (ArrayBuffer.isView(data)) {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return {
      dataType: "binary",
      encoding: "base64",
      byteLength: bytes.byteLength,
      data: encodeBytesToBase64(bytes)
    };
  }

  if (typeof Blob !== "undefined" && data instanceof Blob) {
    const buffer = await data.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    return {
      dataType: "binary",
      encoding: "base64",
      byteLength: bytes.byteLength,
      ...(data.type ? { mimeType: data.type } : {}),
      data: encodeBytesToBase64(bytes)
    };
  }

  if (data === null || data === undefined) {
    return { dataType: "text", data: "" };
  }

  return { dataType: "text", data: formatUnknownValue(data) };
}

/**
 * Reconstructs a WebSocket message payload from its serialized fixture format,
 * respecting the target WebSocket's `binaryType` ("arraybuffer" or "blob").
 */
export function deserializeWebSocketPayload(
  event: Pick<RealtimeEvent, "dataType" | "data" | "mimeType"> | null | undefined,
  binaryType: "arraybuffer" | "blob" = "arraybuffer"
): string | ArrayBuffer | Blob {
  if (!event || event.dataType !== "binary") {
    return event?.data ?? "";
  }

  const bytes = decodeBase64ToBytes(event.data || "");
  if (binaryType === "blob" && typeof Blob !== "undefined") {
    return new Blob(
      [bytes.buffer as ArrayBuffer],
      event.mimeType ? { type: event.mimeType } : undefined
    );
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
