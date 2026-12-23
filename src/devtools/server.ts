/**
 * Standalone DevTools Studio HTTP + SSE server (`mock-replay-harness/devtools`).
 * Uses only Node.js built-ins (`node:http`, `node:crypto`), enforces strict localhost
 * binding by default, timing-safe auth token validation, origin verification, and strict CSP.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DEVTOOLS_PROTOCOL_VERSION,
  createDevToolsController,
  type DevToolsController,
  type DevToolsEventMessage,
  type DevToolsStoreAdapter
} from "../core/devtools/protocol.js";
import type { MockReplayEngine } from "../core/engine.js";
import { MockReplayConfigError } from "../core/types.js";
import {
  renderDevToolsStudioCss,
  renderDevToolsStudioHtml,
  renderDevToolsStudioScript
} from "./ui.js";

const MAX_RPC_BODY_BYTES = 5 * 1024 * 1024;
const SSE_HEARTBEAT_MS = 25_000;

export interface DevToolsStudioServerOptions {
  engine: MockReplayEngine;
  store?: DevToolsStoreAdapter | null;
  host?: string;
  port?: number;
  /** Authorization token. Omit to auto-generate a cryptographic token; pass `false` to disable (local dev only). */
  authToken?: string | false;
  /** Whether permanent writes to recordings are allowed via Studio UI (default false). */
  allowPersistentSaves?: boolean;
  /** Additional browser origins allowed to call POST /api/rpc. Defaults to Studio origin only. */
  allowedOrigins?: string[];
  /** Optional SSE heartbeat interval in milliseconds (default 25000). */
  heartbeatMs?: number;
  title?: string;
  appInfo?: {
    name?: string;
    url?: string;
    runtime?: "browser" | "node";
  };
}

export interface DevToolsStudioHandle {
  readonly url: string;
  readonly authorizedUrl: string;
  readonly host: string;
  readonly port: number;
  readonly authToken: string | null;
  readonly controller: DevToolsController;
  readonly server: http.Server;
  close(): Promise<void>;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
}

function tokensEqual(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf-8");
  const b = Buffer.from(provided, "utf-8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readJsonBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_RPC_BODY_BYTES) {
        reject(new Error("Request payload exceeded maximum allowed size (5 MB)."));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });

    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setSecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

/**
 * Starts the standalone DevTools Studio server attached to a running `MockReplayEngine`.
 */
export async function startDevToolsStudio(
  options: DevToolsStudioServerOptions
): Promise<DevToolsStudioHandle> {
  if (!options || !options.engine) {
    throw new MockReplayConfigError(
      "startDevToolsStudio() requires an { engine } MockReplayEngine instance.",
      "engine"
    );
  }

  const host = options.host || "127.0.0.1";
  const requestedPort = options.port ?? 4310;
  const authToken: string | null =
    options.authToken === false
      ? null
      : typeof options.authToken === "string" && options.authToken.trim() !== ""
        ? options.authToken
        : randomBytes(24).toString("hex");

  const controller = createDevToolsController(options.engine, {
    store: options.store ?? null,
    allowPersistentSaves: options.allowPersistentSaves ?? false,
    authToken: authToken ?? undefined,
    appInfo: options.appInfo ?? {
      name: "Mock & Replay Harness",
      url: "",
      runtime: "node"
    }
  });

  const htmlDoc = renderDevToolsStudioHtml({ title: options.title });
  const cssDoc = renderDevToolsStudioCss();
  const jsDoc = renderDevToolsStudioScript();

  const sseClients = new Set<ServerResponse>();
  let studioOrigin = `http://${host}:${requestedPort}`;

  const isOriginAllowed = (originHeader: string | undefined): boolean => {
    if (!originHeader) return true;
    const allowed = new Set([studioOrigin, ...(options.allowedOrigins ?? [])]);
    return allowed.has(originHeader);
  };

  const extractProvidedToken = (req: IncomingMessage, parsedUrl: URL): string => {
    const headerVal = req.headers["x-mrh-token"];
    if (typeof headerVal === "string" && headerVal.length > 0) {
      return headerVal;
    }
    const queryVal = parsedUrl.searchParams.get("token");
    return queryVal ?? "";
  };

  const server = http.createServer((req, res) => {
    const method = String(req.method).toUpperCase();
    const parsedUrl = new URL(String(req.url), studioOrigin);
    const pathname = parsedUrl.pathname;

    if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      setSecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(htmlDoc);
      return;
    }

    if (method === "GET" && pathname === "/studio.css") {
      setSecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/css; charset=utf-8");
      res.end(cssDoc);
      return;
    }

    if (method === "GET" && pathname === "/studio.js") {
      setSecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.end(jsDoc);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
        authRequired: authToken !== null
      });
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      if (!isOriginAllowed(origin)) {
        sendJson(res, 403, {
          ok: false,
          error: { code: "FORBIDDEN_ORIGIN", message: "Origin not allowed." }
        });
        return;
      }
      if (authToken !== null) {
        const provided = extractProvidedToken(req, parsedUrl);
        if (!tokensEqual(authToken, provided)) {
          sendJson(res, 401, {
            ok: false,
            error: {
              code: "UNAUTHORIZED",
              message: "Invalid or missing DevTools authorization token."
            }
          });
          return;
        }
      }

      setSecurityHeaders(res);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store",
        Connection: "keep-alive"
      });
      res.write(`: connected\n\n`);
      res.write(`event: status\ndata: ${JSON.stringify(controller.getStatus())}\n\n`);

      sseClients.add(res);
      const unsub = controller.subscribe((ev: DevToolsEventMessage) => {
        if (!res.writableEnded) {
          res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.payload)}\n\n`);
        }
      });

      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(": ping\n\n");
        }
      }, options.heartbeatMs ?? SSE_HEARTBEAT_MS);
      heartbeat.unref?.();

      req.on("close", () => {
        clearInterval(heartbeat);
        unsub();
        sseClients.delete(res);
      });
      return;
    }

    if (method === "POST" && pathname === "/api/rpc") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      if (!isOriginAllowed(origin)) {
        sendJson(res, 403, {
          ok: false,
          error: { code: "FORBIDDEN_ORIGIN", message: "Origin not allowed." }
        });
        return;
      }

      void readJsonBody(req)
        .then((raw) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            sendJson(res, 400, {
              ok: false,
              error: { code: "INVALID_JSON", message: "Request body must be valid JSON." }
            });
            return;
          }

          const providedToken = extractProvidedToken(req, parsedUrl);
          if (authToken !== null) {
            const rawBodyToken =
              parsed && typeof parsed === "object" && "token" in parsed
                ? (parsed as { token?: unknown }).token
                : undefined;
            const bodyToken = typeof rawBodyToken === "string" ? rawBodyToken : "";
            const effectiveToken = providedToken || bodyToken;
            if (!tokensEqual(authToken, effectiveToken)) {
              sendJson(res, 401, {
                ok: false,
                error: {
                  code: "UNAUTHORIZED",
                  message: "Invalid or missing DevTools authorization token."
                }
              });
              return;
            }
          }

          const messageWithToken =
            parsed && typeof parsed === "object" && !Array.isArray(parsed) && authToken !== null
              ? { ...(parsed as Record<string, unknown>), token: authToken }
              : parsed;

          const response = controller.handleMessage(messageWithToken);
          const status = response.ok ? 200 : 400;
          sendJson(res, status, response);
        })
        .catch((err: Error) => {
          sendJson(res, 413, {
            ok: false,
            error: {
              code: "PAYLOAD_ERROR",
              message: err.message
            }
          });
        });
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: { code: "NOT_FOUND", message: `Unknown route: ${method} ${pathname}` }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  studioOrigin = `http://${host}:${boundPort}`;
  const url = studioOrigin;
  const authorizedUrl = authToken ? `${url}/?token=${encodeURIComponent(authToken)}` : url;

  let closed = false;

  return {
    url,
    authorizedUrl,
    host,
    port: boundPort,
    authToken,
    controller,
    server,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      controller.destroy();
      for (const client of sseClients) {
        client.end();
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  };
}
