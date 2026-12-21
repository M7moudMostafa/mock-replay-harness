import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { createSSEParser, formatSSEEvent } from "../../src/core/realtime/sse-parser.js";
import type { SSEFormatInput } from "../../src/core/types.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

interface DecodedWsFrame {
  opcode: number;
  payload: Buffer;
}

function encodeWsFrame(
  opcode: number,
  payloadBuf: Buffer | Uint8Array | number[],
  masked = false
): Buffer {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  const maskBit = masked ? 0x80 : 0x00;
  let header: Buffer;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = maskBit | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!masked) {
    return Buffer.concat([header, payload]);
  }

  const maskKey = crypto.randomBytes(4);
  const maskedPayload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    maskedPayload[i] = payload[i] ^ maskKey[i % 4];
  }
  return Buffer.concat([header, maskKey, maskedPayload]);
}

function decodeWsFrames(buffer: Buffer): { frames: DecodedWsFrame[]; remaining: Buffer } {
  const frames: DecodedWsFrame[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const opcode = firstByte & 0x0f;
    const masked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    const maskLen = masked ? 4 : 0;
    const totalLen = headerLen + maskLen + payloadLen;
    if (offset + totalLen > buffer.length) break;

    let payload = buffer.subarray(offset + headerLen + maskLen, offset + totalLen);
    if (masked) {
      const maskKey = buffer.subarray(offset + headerLen, offset + headerLen + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ maskKey[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset += totalLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

export interface LocalWsClient {
  url: string;
  protocol: string;
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array | number[]): void;
  close(code?: number, reason?: string): void;
  onMessage(fn: (payload: string | Uint8Array, isBinary: boolean) => void): void;
  onClose(fn: () => void): void;
}

export interface LocalWsServerHandle {
  port: number;
  url: string;
  close(): Promise<void>;
}

/**
 * Starts a zero-dependency RFC 6455 WebSocket server over local TCP for real integration testing.
 */
export function startLocalWebSocketServer(
  onConnection: (client: LocalWsClient, req: IncomingMessage) => void
): Promise<LocalWsServerHandle> {
  const sockets = new Set<Duplex>();
  const server = http.createServer((_req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain" });
    res.end("Upgrade Required");
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");

    const requestedProtocol = req.headers["sec-websocket-protocol"];
    const selectedProtocol = requestedProtocol
      ? String(requestedProtocol).split(",")[0].trim()
      : "";

    const headers = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      ...(selectedProtocol ? [`Sec-WebSocket-Protocol: ${selectedProtocol}`] : []),
      "\r\n"
    ];
    socket.write(headers.join("\r\n"));
    sockets.add(socket);

    let recvBuffer: Buffer = Buffer.alloc(0);
    const handlers = {
      message: [] as Array<(payload: string | Uint8Array, isBinary: boolean) => void>,
      close: [] as Array<() => void>
    };

    const client: LocalWsClient = {
      url: req.url || "/",
      protocol: selectedProtocol,
      sendText(text: string) {
        if (!socket.destroyed) {
          socket.write(encodeWsFrame(0x1, Buffer.from(String(text), "utf-8")));
        }
      },
      sendBinary(bytes: Uint8Array | number[]) {
        if (!socket.destroyed) {
          socket.write(encodeWsFrame(0x2, Buffer.from(bytes)));
        }
      },
      close(code = 1000, reason = "") {
        if (socket.destroyed) return;
        const reasonBuf = Buffer.from(reason, "utf-8");
        const payload = Buffer.alloc(2 + reasonBuf.length);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        socket.write(encodeWsFrame(0x8, payload));
        socket.end();
      },
      onMessage(fn) {
        handlers.message.push(fn);
      },
      onClose(fn) {
        handlers.close.push(fn);
      }
    };

    socket.on("data", (chunk: Buffer) => {
      recvBuffer = Buffer.concat([recvBuffer, chunk]);
      const { frames, remaining } = decodeWsFrames(recvBuffer);
      recvBuffer = remaining;

      for (const frame of frames) {
        if (frame.opcode === 0x1) {
          const text = frame.payload.toString("utf-8");
          for (const fn of handlers.message) fn(text, false);
        } else if (frame.opcode === 0x2) {
          for (const fn of handlers.message) fn(new Uint8Array(frame.payload), true);
        } else if (frame.opcode === 0x9) {
          socket.write(encodeWsFrame(0xa, frame.payload));
        } else if (frame.opcode === 0x8) {
          socket.write(encodeWsFrame(0x8, frame.payload));
          socket.end();
        }
      }
    });

    socket.on("close", () => {
      sockets.delete(socket);
      for (const fn of handlers.close) fn();
    });

    onConnection(client, req);
  });

  let closed = false;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        url: `ws://127.0.0.1:${port}`,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          return new Promise<void>((resClose) => {
            server.close(() => resClose());
            server.closeAllConnections?.();
            for (const s of sockets) s.destroy();
            sockets.clear();
          });
        }
      });
    });
  });
}

export interface LocalSSEStream {
  url: string;
  connectionNumber: number;
  lastEventId: string;
  send(evt: SSEFormatInput): void;
  end(): void;
}

export interface LocalSSEServerHandle {
  port: number;
  url: string;
  getConnectionCount(): number;
  close(): Promise<void>;
}

/**
 * Starts a real local HTTP Server-Sent Events (text/event-stream) server for integration testing.
 */
export function startLocalSSEServer(
  onStream: (stream: LocalSSEStream, req: IncomingMessage) => void
): Promise<LocalSSEServerHandle> {
  const activeResponses = new Set<ServerResponse>();
  let connectionCount = 0;

  const server = http.createServer((req, res) => {
    connectionCount += 1;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    res.flushHeaders?.();
    activeResponses.add(res);

    const lastEventIdHeader = req.headers["last-event-id"];
    const stream: LocalSSEStream = {
      url: req.url || "/",
      connectionNumber: connectionCount,
      lastEventId: Array.isArray(lastEventIdHeader)
        ? lastEventIdHeader[0] || ""
        : lastEventIdHeader || "",
      send(evt: SSEFormatInput) {
        if (!res.writableEnded) {
          res.write(formatSSEEvent(evt));
        }
      },
      end() {
        if (!res.writableEnded) {
          res.end();
        }
        activeResponses.delete(res);
      }
    };

    req.on("close", () => {
      activeResponses.delete(res);
    });

    onStream(stream, req);
  });

  let closed = false;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        getConnectionCount: () => connectionCount,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          return new Promise<void>((resClose) => {
            for (const r of activeResponses) r.end();
            activeResponses.clear();
            server.close(() => resClose());
            server.closeAllConnections?.();
          });
        }
      });
    });
  });
}

/**
 * Lightweight spec-compliant RFC 6455 WebSocket client built on Node's `node:http`
 * for real TCP WebSocket integration tests on Node.js 18/20 (where global WebSocket is absent).
 */
export function createNodeWebSocketClientClass(): typeof WebSocket {
  class NodeRFC6455WebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    url: string;
    readyState: number;
    protocol = "";
    extensions = "";
    bufferedAmount = 0;
    binaryType: BinaryType = "blob";
    private _socket: Duplex | null = null;
    private _closeEmitted = false;
    private _pendingClose = { code: 1000, reason: "", wasClean: true };

    constructor(url: string | URL, protocols?: string | string[]) {
      super();
      this.url = String(url);
      this.readyState = NodeRFC6455WebSocket.CONNECTING;

      const parsed = new URL(this.url);
      const protocolList =
        protocols === undefined
          ? []
          : Array.isArray(protocols)
            ? protocols.map(String)
            : [String(protocols)];

      const wsKey = crypto.randomBytes(16).toString("base64");
      const req = http.request({
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "wss:" ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": wsKey,
          "Sec-WebSocket-Version": "13",
          ...(protocolList.length > 0 ? { "Sec-WebSocket-Protocol": protocolList.join(", ") } : {})
        }
      });

      req.on("upgrade", (res, socket, head) => {
        this._socket = socket;
        const protoHeader = res.headers["sec-websocket-protocol"];
        this.protocol = Array.isArray(protoHeader) ? protoHeader[0] || "" : protoHeader || "";
        this.readyState = NodeRFC6455WebSocket.OPEN;
        this.dispatchEvent(new Event("open"));

        let recvBuffer: Buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

        const processBuffer = () => {
          const { frames, remaining } = decodeWsFrames(recvBuffer);
          recvBuffer = remaining;

          for (const frame of frames) {
            if (frame.opcode === 0x1) {
              const text = frame.payload.toString("utf-8");
              this.dispatchEvent(
                new MessageEvent("message", { data: text, origin: parsed.origin })
              );
            } else if (frame.opcode === 0x2) {
              const copy = new Uint8Array(frame.payload);
              const data =
                this.binaryType === "blob" && typeof Blob !== "undefined"
                  ? new Blob([copy])
                  : copy.buffer;
              this.dispatchEvent(new MessageEvent("message", { data, origin: parsed.origin }));
            } else if (frame.opcode === 0x9) {
              if (!socket.destroyed) {
                socket.write(encodeWsFrame(0xa, frame.payload, true));
              }
            } else if (frame.opcode === 0x8) {
              const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000;
              const reason =
                frame.payload.length > 2 ? frame.payload.subarray(2).toString("utf-8") : "";
              this._pendingClose = { code, reason, wasClean: true };
              if (!socket.destroyed) socket.end();
            }
          }
        };

        if (recvBuffer.length > 0) {
          processBuffer();
        }

        socket.on("data", (chunk: Buffer) => {
          recvBuffer = Buffer.concat([recvBuffer, chunk]);
          processBuffer();
        });

        socket.on("close", () => {
          this._emitClose(
            this._pendingClose.code,
            this._pendingClose.reason,
            this._pendingClose.wasClean
          );
        });

        socket.on("error", () => {
          this.dispatchEvent(new Event("error"));
          this._emitClose(1006, "", false);
        });
      });

      req.on("error", () => {
        this.dispatchEvent(new Event("error"));
        this._emitClose(1006, "", false);
      });

      req.end();
    }

    private _emitClose(code: number, reason: string, wasClean: boolean) {
      if (this._closeEmitted) return;
      this._closeEmitted = true;
      this.readyState = NodeRFC6455WebSocket.CLOSED;
      const ev = new Event("close");
      Object.defineProperties(ev, {
        code: { value: code, enumerable: true, configurable: true },
        reason: { value: reason, enumerable: true, configurable: true },
        wasClean: { value: wasClean, enumerable: true, configurable: true }
      });
      this.dispatchEvent(ev);
    }

    send(data: string | ArrayBufferLike | ArrayBufferView) {
      if (!this._socket || this._socket.destroyed) return;
      if (typeof data === "string") {
        this._socket.write(encodeWsFrame(0x1, Buffer.from(data, "utf-8"), true));
      } else if (data instanceof ArrayBuffer) {
        this._socket.write(encodeWsFrame(0x2, Buffer.from(new Uint8Array(data)), true));
      } else if (ArrayBuffer.isView(data)) {
        this._socket.write(
          encodeWsFrame(0x2, Buffer.from(data.buffer, data.byteOffset, data.byteLength), true)
        );
      } else {
        this._socket.write(encodeWsFrame(0x2, Buffer.from(new Uint8Array(data)), true));
      }
    }

    close(code = 1000, reason = "") {
      if (this.readyState === NodeRFC6455WebSocket.CLOSED) return;
      this.readyState = NodeRFC6455WebSocket.CLOSING;
      this._pendingClose = { code, reason, wasClean: true };
      if (this._socket && !this._socket.destroyed) {
        const reasonBuf = Buffer.from(reason, "utf-8");
        const payload = Buffer.alloc(2 + reasonBuf.length);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        this._socket.write(encodeWsFrame(0x8, payload, true));
        this._socket.end();
      } else {
        this._emitClose(code, reason, true);
      }
    }
  }

  return NodeRFC6455WebSocket as unknown as typeof WebSocket;
}

/**
 * Lightweight spec-compliant EventSource built on native Node `fetch` + `createSSEParser`
 * for real end-to-end local SSE integration tests in Node.js (including Last-Event-ID reconnect).
 */
export function createNodeFetchEventSourceClass(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): typeof EventSource {
  class NodeFetchEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;

    url: string;
    withCredentials: boolean;
    readyState: number;
    private _lastEventId = "";
    private _retryMs = 25;
    private _abortController: AbortController | null = null;
    private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(url: string | URL, init: EventSourceInit = {}) {
      super();
      this.url = String(url);
      this.withCredentials = Boolean(init.withCredentials);
      this.readyState = NodeFetchEventSource.CONNECTING;
      this._connect();
    }

    private _connect() {
      if (this.readyState === NodeFetchEventSource.CLOSED) return;
      this._abortController = new AbortController();
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (this._lastEventId) {
        headers["Last-Event-ID"] = this._lastEventId;
      }

      fetchImpl(this.url, { headers, signal: this._abortController.signal })
        .then(async (res) => {
          if (this.readyState === NodeFetchEventSource.CLOSED) return;
          if (!res.ok || !res.body) {
            this._handleDisconnect();
            return;
          }

          this.readyState = NodeFetchEventSource.OPEN;
          this.dispatchEvent(new Event("open"));

          const parser = createSSEParser((evt) => {
            if (this.readyState === NodeFetchEventSource.CLOSED) return;
            if (evt.lastEventId) this._lastEventId = evt.lastEventId;
            if (typeof evt.retry === "number") this._retryMs = evt.retry;
            this.dispatchEvent(
              new MessageEvent(evt.type, {
                data: evt.data,
                lastEventId: evt.lastEventId,
                origin: new URL(this.url).origin
              })
            );
          });

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          while (this.readyState !== NodeFetchEventSource.CLOSED) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.feed(decoder.decode(value, { stream: true }));
          }

          if (this.readyState !== NodeFetchEventSource.CLOSED) {
            this._handleDisconnect();
          }
        })
        .catch(() => {
          if (this.readyState !== NodeFetchEventSource.CLOSED) {
            this._handleDisconnect();
          }
        });
    }

    private _handleDisconnect() {
      if (this.readyState === NodeFetchEventSource.CLOSED) return;
      this.readyState = NodeFetchEventSource.CONNECTING;
      this.dispatchEvent(new Event("error"));
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (this.readyState !== NodeFetchEventSource.CLOSED) {
          this._connect();
        }
      }, this._retryMs);
    }

    close() {
      this.readyState = NodeFetchEventSource.CLOSED;
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
      if (this._abortController) {
        this._abortController.abort();
        this._abortController = null;
      }
    }
  }

  return NodeFetchEventSource as unknown as typeof EventSource;
}
