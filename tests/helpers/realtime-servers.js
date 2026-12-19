import crypto from "node:crypto";
import http from "node:http";
import { createSSEParser, formatSSEEvent } from "../../src/core/realtime/sse-parser.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer) {
  const frames = [];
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

/**
 * Starts a zero-dependency RFC 6455 WebSocket server over local TCP for real integration testing.
 */
export function startLocalWebSocketServer(onConnection) {
  const sockets = new Set();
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

    let recvBuffer = Buffer.alloc(0);
    const handlers = { message: [], close: [] };

    const client = {
      url: req.url || "/",
      protocol: selectedProtocol,
      sendText(text) {
        if (!socket.destroyed) {
          socket.write(encodeWsFrame(0x1, Buffer.from(String(text), "utf-8")));
        }
      },
      sendBinary(bytes) {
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

    socket.on("data", (chunk) => {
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
          // Ping -> Pong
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

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        url: `ws://127.0.0.1:${port}`,
        close: () =>
          new Promise((resClose) => {
            for (const s of sockets) s.destroy();
            sockets.clear();
            server.close(() => resClose());
          })
      });
    });
  });
}

/**
 * Starts a real local HTTP Server-Sent Events (text/event-stream) server for integration testing.
 */
export function startLocalSSEServer(onStream) {
  const activeResponses = new Set();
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

    const stream = {
      url: req.url || "/",
      connectionNumber: connectionCount,
      lastEventId: req.headers["last-event-id"] || "",
      send(evt) {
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

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        getConnectionCount: () => connectionCount,
        close: () =>
          new Promise((resClose) => {
            for (const r of activeResponses) r.end();
            activeResponses.clear();
            server.close(() => resClose());
          })
      });
    });
  });
}

/**
 * Lightweight spec-compliant EventSource built on native Node `fetch` + `createSSEParser`
 * for real end-to-end local SSE integration tests in Node.js (including Last-Event-ID reconnect).
 */
export function createNodeFetchEventSourceClass(fetchImpl = globalThis.fetch) {
  return class NodeFetchEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    CONNECTING = 0;
    OPEN = 1;
    CLOSED = 2;

    constructor(url, init = {}) {
      super();
      this.url = String(url);
      this.withCredentials = Boolean(init?.withCredentials);
      this.readyState = NodeFetchEventSource.CONNECTING;
      this._lastEventId = "";
      this._retryMs = 25;
      this._abortController = null;
      this._reconnectTimer = null;
      this._connect();
    }

    _connect() {
      if (this.readyState === NodeFetchEventSource.CLOSED) return;
      this._abortController = new AbortController();
      const headers = { Accept: "text/event-stream" };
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

    _handleDisconnect() {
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
  };
}
