import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeConfig, resolveMode } from "../core/config.js";
import { createDevToolsController } from "../core/devtools/protocol.js";
import { MockReplayEngine } from "../core/engine.js";
import { createLogger, formatRequestLabel } from "../core/logger.js";
import { createSanitizer } from "../core/sanitizer.js";
import { isPlainObject } from "../core/shared.js";
import { FixtureStore, resolveFixtureFilePath } from "../core/store.js";
import type {
  FixtureEntry,
  MockReplayMode,
  RealtimeOptions,
  RealtimeSessionRecord,
  VitePluginOptions
} from "../core/types.js";
import {
  renderDevToolsStudioCss,
  renderDevToolsStudioHtml,
  renderDevToolsStudioScript
} from "../devtools/ui.js";

const VIRTUAL_CLIENT_ID = "virtual:mock-replay-harness/client";
const RESOLVED_VIRTUAL_CLIENT_ID = "\0virtual:mock-replay-harness/client";
const VIRTUAL_CLIENT_BROWSER_URL = "/@id/__x00__virtual:mock-replay-harness/client";
const VIRTUAL_BROWSER_ID = "virtual:mock-replay-harness/browser";

const DEFAULT_VITE_EXCLUDES = [
  "/@vite",
  "/@fs",
  "/@id",
  "/@react-refresh",
  "/__vite_ping",
  "/node_modules"
];

export interface ViteHtmlTagDescriptor {
  tag: string;
  attrs?: Record<string, string | boolean | undefined>;
  children?: string;
  injectTo?: "head" | "body" | "head-prepend" | "body-prepend";
}

export interface ViteResolvedConfigLike {
  root: string;
  logLevel?: string;
  server: {
    fs: {
      allow: string[];
    };
  };
}

export interface ViteMiddlewareServerLike {
  httpServer: { once(event: string, listener: () => void): unknown } | null;
  middlewares: {
    use(
      route: string,
      fn: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void
    ): unknown;
  };
}

export interface MockReplayVitePlugin {
  name: string;
  apply: "serve";
  configResolved(config: ViteResolvedConfigLike): void;
  resolveId(id: string): string | null;
  load(id: string): string | null;
  configureServer(server: ViteMiddlewareServerLike): void;
  transformIndexHtml(): ViteHtmlTagDescriptor[];
}

function serializeForClient(value: unknown): unknown {
  if (value instanceof RegExp) {
    return { __mrhRegex: true, source: value.source, flags: value.flags };
  }
  if (Array.isArray(value)) {
    return value.map(serializeForClient);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined && typeof v !== "function") {
        out[k] = serializeForClient(v);
      }
    }
    return out;
  }
  return value;
}

function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

function resolveModuleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

function resolveBrowserEntryPath(): string {
  const currentDir = resolveModuleDir();
  // When running from CJS dist (`dist/cjs/vite`), point Vite to the ESM browser entry
  const esmSibling = path.resolve(currentDir, "../../esm/browser/index.js");
  if (fs.existsSync(esmSibling)) {
    return esmSibling;
  }
  // When running from ESM dist (`dist/esm/vite`)
  const compiledBrowser = path.resolve(currentDir, "../browser/index.js");
  if (fs.existsSync(compiledBrowser)) {
    return compiledBrowser;
  }
  // When running directly against TypeScript sources in dev/Vitest (`src/vite`)
  return path.resolve(currentDir, "../browser/index.ts");
}

function resolveSpeedFromEnv(
  optionsRealtime: boolean | RealtimeOptions | undefined
): boolean | RealtimeOptions | undefined {
  const rawEnv = process.env.MOCK_REPLAY_SPEED || process.env.VITE_MOCK_REPLAY_SPEED;
  if (
    !rawEnv ||
    (isPlainObject(optionsRealtime) &&
      (optionsRealtime.speed !== undefined || optionsRealtime.timing !== undefined))
  ) {
    return optionsRealtime;
  }
  const base: RealtimeOptions =
    typeof optionsRealtime === "boolean"
      ? { enabled: optionsRealtime }
      : { ...(optionsRealtime || {}) };
  if (rawEnv.toLowerCase() === "instant") {
    return { ...base, timing: "instant" };
  }
  const parsed = Number(rawEnv);
  if (!Number.isNaN(parsed) && parsed > 0) {
    return { ...base, speed: parsed };
  }
  return optionsRealtime;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject: (reason: Error) => void) => {
    let body = "";
    req.on("data", (chunk: Buffer | string) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        resolve(body ? (JSON.parse(body) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err as Error);
      }
    });
    req.on("error", reject);
  });
}

function createVitePlugin(
  options: VitePluginOptions = {},
  defaultMode: MockReplayMode = "replay"
): MockReplayVitePlugin {
  const enabled = options.enabled ?? true;
  const mode = resolveMode(options.mode, defaultMode);
  const scenarioFromEnv = process.env.MOCK_REPLAY_SCENARIO || process.env.VITE_MOCK_REPLAY_SCENARIO;
  const fixturesDir =
    options.fixturesDir ??
    (!options.fixtureFile ? process.env.MOCK_REPLAY_FIXTURES_DIR : undefined);
  const fixtureFile = options.fixtureFile;
  const endpoint = (options.endpoint ?? "/__mock_replay").replace(/\/+$/, "");
  const autoInstall = options.autoInstall ?? true;
  const interceptFetch = options.interceptFetch ?? true;
  const interceptXHR = options.interceptXHR ?? true;

  const excludePatterns = Array.from(
    new Set([endpoint, ...DEFAULT_VITE_EXCLUDES, ...(options.exclude ?? [])])
  );

  const realtimeWithEnv = resolveSpeedFromEnv(options.realtime);
  const realtimeOption: boolean | RealtimeOptions =
    typeof realtimeWithEnv === "boolean"
      ? realtimeWithEnv
      : {
          ...(realtimeWithEnv || {}),
          websocket:
            typeof realtimeWithEnv?.websocket === "boolean"
              ? { enabled: realtimeWithEnv.websocket, excludeProtocols: ["vite-hmr"] }
              : {
                  ...(realtimeWithEnv?.websocket || {}),
                  excludeProtocols: Array.from(
                    new Set(["vite-hmr", ...(realtimeWithEnv?.websocket?.excludeProtocols || [])])
                  )
                }
        };

  // Validate and normalize full engine config eagerly
  const normalized = normalizeConfig({
    ...options,
    mode,
    ...(fixturesDir ? { fixturesDir } : {}),
    ...(fixtureFile ? { fixtureFile } : {}),
    ...(scenarioFromEnv && !options.scenario && !options.stateful?.scenario
      ? { scenario: scenarioFromEnv }
      : {}),
    realtime: realtimeOption,
    exclude: excludePatterns
  });

  const interceptWebSocket = options.interceptWebSocket ?? normalized.realtime.websocket.enabled;
  const interceptSSE = options.interceptSSE ?? normalized.realtime.sse.enabled;

  const serverSanitizer = createSanitizer({
    sanitization: normalized.sanitization
  });

  const displayFixturesLocation = fixturesDir || fixtureFile || "fixtures/mock-replay-session.json";
  const explicitLoggingEnabled =
    typeof options.logging === "boolean" ? options.logging : options.logging?.enabled;
  let logger = createLogger({
    enabled: options.silent === true ? false : (explicitLoggingEnabled ?? true),
    level: normalized.logging.level,
    writer: normalized.logging.writer
  });

  let store: FixtureStore | null = null;
  let resolvedFixturePath = resolveFixtureFilePath({ fixtureFile, fixturesDir }, process.cwd());
  let resolvedFixturesDir = fixturesDir ? path.resolve(process.cwd(), fixturesDir) : null;

  const clientConfig = serializeForClient({
    mode: normalized.mode,
    endpoint,
    include: normalized.include,
    exclude: normalized.exclude,
    replayDelayMs: normalized.replayDelayMs,
    matching: normalized.matching,
    protocols: normalized.protocols,
    realtime: {
      enabled: normalized.realtime.enabled,
      timing: normalized.realtime.timing,
      speed: Number.isFinite(normalized.realtime.speed) ? normalized.realtime.speed : 0,
      maxDelayMs: normalized.realtime.maxDelayMs,
      websocket: normalized.realtime.websocket,
      sse: normalized.realtime.sse
    },
    sequencing: {
      enabled: normalized.sequencing.enabled,
      onExhausted: normalized.sequencing.onExhausted,
      ...(typeof normalized.sequencing.fallbackResponse === "object"
        ? { fallbackResponse: normalized.sequencing.fallbackResponse }
        : {})
    },
    stateful: normalized.stateful,
    sanitization: normalized.sanitization,
    chaos: normalized.chaos,
    devtools: normalized.devtools,
    interceptFetch,
    interceptXHR,
    interceptWebSocket,
    interceptSSE
  });

  function initStore(): FixtureStore {
    store = new FixtureStore(resolvedFixturePath, {
      fixturesDir: resolvedFixturesDir,
      onCorrupted: "warn",
      onWarning: (msg) => logger.warn(msg)
    });
    return store;
  }

  function ensureStore(): FixtureStore {
    return store ?? initStore();
  }

  return {
    name: "vite-plugin-mock-replay-harness",
    apply: "serve",

    configResolved(config: ViteResolvedConfigLike): void {
      resolvedFixturePath = resolveFixtureFilePath({ fixtureFile, fixturesDir }, config.root);
      resolvedFixturesDir = fixturesDir ? path.resolve(config.root, fixturesDir) : null;

      if (config.logLevel === "silent" && options.logging === undefined) {
        logger = createLogger({ enabled: false });
      }

      initStore();

      if (enabled) {
        const browserEntryDir = path.dirname(path.dirname(resolveBrowserEntryPath()));
        if (!config.server.fs.allow.includes(browserEntryDir)) {
          config.server.fs.allow.push(browserEntryDir);
        }
      }
    },

    resolveId(id: string): string | null {
      if (!enabled) return null;
      if (id === VIRTUAL_CLIENT_ID) {
        return RESOLVED_VIRTUAL_CLIENT_ID;
      }
      if (id === VIRTUAL_BROWSER_ID) {
        return resolveBrowserEntryPath();
      }
      return null;
    },

    load(id: string): string | null {
      if (!enabled || id !== RESOLVED_VIRTUAL_CLIENT_ID) {
        return null;
      }

      return `
import { installHarness } from "${VIRTUAL_BROWSER_ID}";

function reviveConfig(value) {
  if (Array.isArray(value)) return value.map(reviveConfig);
  if (value && typeof value === "object") {
    if (value.__mrhRegex === true && typeof value.source === "string") {
      return new RegExp(value.source, value.flags || "");
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = reviveConfig(v);
    }
    return out;
  }
  return value;
}

const nativeFetch = window.fetch.bind(window);
const rawConfig = window.__MOCK_REPLAY_CONFIG__ || ${JSON.stringify(clientConfig)};
const config = reviveConfig(rawConfig);
const initialFixtures = window.__MOCK_REPLAY_FIXTURES__ || [];
const initialRealtimeSessions = window.__MOCK_REPLAY_REALTIME_SESSIONS__ || [];

if (!window.__MOCK_REPLAY_HARNESS__) {
  const controller = installHarness({
    ...config,
    fixtures: initialFixtures,
    realtimeSessions: initialRealtimeSessions,
    baseUrl: window.location.origin,
    onRecord: async (entry) => {
      try {
        await nativeFetch(config.endpoint + "/record", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry)
        });
      } catch (err) {
        console.warn("[Mock & Replay Harness] Failed to persist recorded fixture:", err);
      }
    },
    onReplay: (entry, meta) => {
      void nativeFetch(config.endpoint + "/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "replay",
          label: meta?.label || (entry?.request?.method + " " + entry?.request?.url)
        })
      }).catch(() => {});
    },
    onMiss: (_sig, req, meta) => {
      void nativeFetch(config.endpoint + "/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "miss",
          label: meta?.label || ((req?.method || "GET") + " " + (req?.url || "/")),
          hint: meta?.diagnostics?.hint
        })
      }).catch(() => {});
    },
    realtime: {
      ...(config.realtime || {}),
      onRecord: async (session) => {
        try {
          await nativeFetch(config.endpoint + "/realtime/record", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(session)
          });
        } catch (err) {
          console.warn("[Mock & Replay Harness] Failed to persist real-time session:", err);
        }
      }
    }
  });

  window.__MOCK_REPLAY_HARNESS__ = controller;
  console.info(
    "[Mock & Replay Harness] Active in '" +
      controller.getMode() +
      "' mode (" +
      controller.getFixtures().length +
      " HTTP fixtures, " +
      controller.getRealtimeSessions().length +
      " real-time sessions loaded)."
  );
}
`;
    },

    configureServer(server: ViteMiddlewareServerLike): void {
      if (!enabled) return;

      const activeStore = ensureStore();

      const activeProtocols: string[] = [];
      if (normalized.protocols.rest.enabled) activeProtocols.push("REST");
      if (normalized.protocols.jsonRpc.enabled) activeProtocols.push("JSON-RPC 2.0");
      if (normalized.protocols.graphql.enabled) activeProtocols.push("GraphQL");
      if (normalized.realtime.websocket.enabled) activeProtocols.push("WebSocket");
      if (normalized.realtime.sse.enabled) activeProtocols.push("SSE");

      const printStartup = (): void => {
        logger.banner({
          mode: normalized.mode,
          fixturesLocation: displayFixturesLocation,
          fixtureCount: activeStore.count(),
          realtimeCount: activeStore.countRealtime(),
          protocols: activeProtocols
        });
      };

      if (server.httpServer) {
        server.httpServer.once("listening", printStartup);
      }

      server.middlewares.use(`${endpoint}/record`, (req, res, next) => {
        if (req.method !== "POST") return next();

        readJsonBody(req)
          .then((rawEntry) => {
            if (typeof rawEntry.signature !== "string") {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({ ok: false, error: "Invalid fixture entry: missing signature." })
              );
              return;
            }
            const safeEntry = serverSanitizer.sanitizeFixture(rawEntry as unknown as FixtureEntry);
            activeStore.save(safeEntry);
            logger.record(
              formatRequestLabel({
                protocol: safeEntry.protocol || "rest",
                method: safeEntry.request?.method,
                url: safeEntry.request?.url,
                rpcMethod: safeEntry.protocolMeta?.rpcMethod,
                operationName: safeEntry.protocolMeta?.operationName
              })
            );
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                ok: true,
                total: activeStore.count(),
                signature: safeEntry.signature,
                ...(typeof safeEntry.sequenceIndex === "number"
                  ? { sequenceIndex: safeEntry.sequenceIndex }
                  : {})
              })
            );
          })
          .catch((err: unknown) => {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: (err as Error).message }));
          });
      });

      server.middlewares.use(`${endpoint}/realtime/record`, (req, res, next) => {
        if (req.method !== "POST") return next();

        readJsonBody(req)
          .then((rawSession) => {
            if (typeof rawSession.signature !== "string") {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({
                  ok: false,
                  error: "Invalid real-time session: missing signature."
                })
              );
              return;
            }
            const safeSession = serverSanitizer.sanitizeRealtimeSession(
              rawSession as unknown as RealtimeSessionRecord
            );
            activeStore.saveRealtimeSession(safeSession);
            logger.record(
              formatRequestLabel({
                protocol: safeSession.kind || "websocket",
                url: safeSession.url
              })
            );
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                ok: true,
                totalRealtime: activeStore.countRealtime(),
                id: safeSession.id,
                signature: safeSession.signature
              })
            );
          })
          .catch((err: unknown) => {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: (err as Error).message }));
          });
      });

      server.middlewares.use(`${endpoint}/realtime/sessions`, (req, res, next) => {
        if (req.method !== "GET") return next();
        activeStore.reload();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ realtimeSessions: activeStore.realtimeSessions }));
      });

      server.middlewares.use(`${endpoint}/log`, (req, res, next) => {
        if (req.method !== "POST") return next();
        readJsonBody(req)
          .then((payload) => {
            if (payload.type === "replay" && typeof payload.label === "string") {
              logger.replay(payload.label);
            } else if (payload.type === "miss" && typeof payload.label === "string") {
              logger.miss(
                payload.label,
                typeof payload.hint === "string" ? payload.hint : undefined
              );
            }
            res.statusCode = 204;
            res.end();
          })
          .catch(() => {
            res.statusCode = 204;
            res.end();
          });
      });

      server.middlewares.use(`${endpoint}/fixtures`, (req, res, next) => {
        if (req.method === "GET") {
          activeStore.reload();
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(activeStore.toSchema()));
          return;
        }
        if (req.method === "DELETE") {
          activeStore.clear();
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ ok: true, total: 0, realtimeTotal: 0 }));
          return;
        }
        return next();
      });

      server.middlewares.use(`${endpoint}/clear`, (req, res, next) => {
        if (req.method !== "POST") return next();
        activeStore.clear();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, total: 0, realtimeTotal: 0 }));
      });

      server.middlewares.use(`${endpoint}/status`, (req, res, next) => {
        if (req.method !== "GET") return next();
        activeStore.reload();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            name: "Mock & Replay Harness",
            mode,
            fixtureFile: activeStore.filePath,
            ...(resolvedFixturesDir ? { fixturesDir: resolvedFixturesDir } : {}),
            total: activeStore.count(),
            realtimeTotal: activeStore.countRealtime(),
            protocols: {
              rest: normalized.protocols.rest.enabled,
              jsonRpc: normalized.protocols.jsonRpc.enabled,
              graphql: normalized.protocols.graphql.enabled
            },
            realtime: {
              enabled: normalized.realtime.enabled,
              websocket: normalized.realtime.websocket.enabled,
              sse: normalized.realtime.sse.enabled,
              timing: normalized.realtime.timing,
              speed: Number.isFinite(normalized.realtime.speed)
                ? normalized.realtime.speed
                : "instant"
            },
            sequencing: normalized.sequencing.enabled,
            stateful: normalized.stateful.enabled,
            sanitization: normalized.sanitization.enabled,
            chaos: normalized.chaos.enabled,
            devtools: normalized.devtools.enabled
          })
        );
      });

      if (normalized.devtools.enabled) {
        const dtBase = `${endpoint}/devtools`;
        const dtEngine = new MockReplayEngine({
          mode: normalized.mode,
          fixtures: activeStore.entries,
          realtimeSessions: activeStore.realtimeSessions,
          chaos: normalized.chaos,
          devtools: normalized.devtools
        });
        const dtController = createDevToolsController(dtEngine, {
          store: activeStore,
          allowPersistentSaves: normalized.devtools.allowPersistentSaves,
          authToken: normalized.devtools.authToken,
          appInfo: {
            name: "Vite Dev Server (Mock & Replay Harness)",
            url: dtBase,
            runtime: "node"
          }
        });

        const dtHtml = renderDevToolsStudioHtml({
          title: "Mock & Replay Harness — Vite DevTools Studio",
          rpcEndpoint: `${dtBase}/rpc`,
          eventsEndpoint: `${dtBase}/events`,
          cssHref: `${dtBase}/studio.css`,
          scriptSrc: `${dtBase}/studio.js`
        });
        const dtCss = renderDevToolsStudioCss();
        const dtJs = renderDevToolsStudioScript();

        server.middlewares.use(`${dtBase}/studio.css`, (req, res, next) => {
          if (req.method !== "GET") return next();
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/css; charset=utf-8");
          res.end(dtCss);
        });

        server.middlewares.use(`${dtBase}/studio.js`, (req, res, next) => {
          if (req.method !== "GET") return next();
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.end(dtJs);
        });

        server.middlewares.use(`${dtBase}/rpc`, (req, res, next) => {
          if (req.method !== "POST") return next();
          readJsonBody(req)
            .then((body) => {
              const headerToken = req.headers["x-mrh-token"];
              const msg =
                typeof headerToken === "string" && headerToken.length > 0
                  ? { ...body, token: headerToken }
                  : body;
              const reply = dtController.handleMessage(msg);
              res.statusCode = reply.ok ? 200 : reply.error?.code === "UNAUTHORIZED" ? 401 : 400;
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(JSON.stringify(reply));
            })
            .catch((err: unknown) => {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(
                JSON.stringify({
                  ok: false,
                  error: { code: "INVALID_JSON", message: (err as Error).message }
                })
              );
            });
        });

        server.middlewares.use(`${dtBase}/events`, (req, res, next) => {
          if (req.method !== "GET") return next();
          if (normalized.devtools.authToken) {
            const parsed = new URL(String(req.url), "http://127.0.0.1");
            const provided =
              (typeof req.headers["x-mrh-token"] === "string" ? req.headers["x-mrh-token"] : "") ||
              parsed.searchParams.get("token") ||
              "";
            if (provided !== normalized.devtools.authToken) {
              res.statusCode = 401;
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(
                JSON.stringify({
                  ok: false,
                  error: { code: "UNAUTHORIZED", message: "Invalid or missing DevTools token." }
                })
              );
              return;
            }
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive"
          });
          res.write(`event: status\ndata: ${JSON.stringify(dtController.getStatus())}\n\n`);
          const unsub = dtController.subscribe((ev) => {
            if (!res.writableEnded) {
              res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.payload)}\n\n`);
            }
          });
          req.on("close", () => {
            unsub();
          });
        });

        server.middlewares.use(dtBase, (req, res, next) => {
          if (req.method !== "GET" || (req.url && req.url !== "/" && !req.url.startsWith("/?"))) {
            return next();
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'"
          );
          res.end(dtHtml);
        });
      }
    },

    transformIndexHtml(): ViteHtmlTagDescriptor[] {
      if (!enabled) return [];

      const activeStore = store ? (store.reload(), store) : initStore();

      const tags: ViteHtmlTagDescriptor[] = [
        {
          tag: "script",
          injectTo: "head-prepend",
          children:
            `window.__MOCK_REPLAY_CONFIG__ = ${escapeJsonForHtmlScript(clientConfig)};\n` +
            `window.__MOCK_REPLAY_FIXTURES__ = ${escapeJsonForHtmlScript(activeStore.entries)};\n` +
            `window.__MOCK_REPLAY_REALTIME_SESSIONS__ = ${escapeJsonForHtmlScript(
              activeStore.realtimeSessions
            )};`
        }
      ];

      if (autoInstall) {
        tags.push({
          tag: "script",
          attrs: { type: "module", src: VIRTUAL_CLIENT_BROWSER_URL },
          injectTo: "head-prepend"
        });
      }

      return tags;
    }
  };
}

/**
 * Simple, zero-friction Vite plugin entry point for Mock & Replay Harness.
 * Automatically enables REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE support
 * with sensible defaults (`mode: 'auto'`, `fixturesDir: './fixtures'`).
 */
export function mockReplay(options: VitePluginOptions = {}): MockReplayVitePlugin {
  return createVitePlugin(options, "auto");
}

/**
 * Vite plugin factory (v1/v2 backward-compatible alias, defaults to `mode: "replay"`).
 */
export function mockReplayVitePlugin(options: VitePluginOptions = {}): MockReplayVitePlugin {
  return createVitePlugin(options, "replay");
}

export const mockReplayHarness = mockReplayVitePlugin;
export { FixtureStore, resolveFixtureFilePath } from "../core/store.js";
