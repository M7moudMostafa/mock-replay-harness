import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeConfig, resolveMode } from "../core/config.js";
import { createLogger, formatRequestLabel } from "../core/logger.js";
import { createSanitizer } from "../core/sanitizer.js";
import { FixtureStore, resolveFixtureFilePath } from "../core/store.js";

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

function serializeForClient(value) {
  if (value instanceof RegExp) {
    return { __mrhRegex: true, source: value.source, flags: value.flags };
  }
  if (Array.isArray(value)) {
    return value.map(serializeForClient);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined && typeof v !== "function") {
        out[k] = serializeForClient(v);
      }
    }
    return out;
  }
  return value;
}

function escapeJsonForHtmlScript(value) {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

function resolveBrowserEntryPath() {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../browser/index.js");
}

function resolveSpeedFromEnv(optionsRealtime) {
  const rawEnv = process.env.MOCK_REPLAY_SPEED || process.env.VITE_MOCK_REPLAY_SPEED;
  if (!rawEnv || (optionsRealtime && typeof optionsRealtime === "object" && (optionsRealtime.speed !== undefined || optionsRealtime.timing !== undefined))) {
    return optionsRealtime;
  }
  const base =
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function createVitePlugin(options = {}, defaultMode = "replay") {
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
  const realtimeOption =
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

  const interceptWebSocket =
    options.interceptWebSocket ?? normalized.realtime.websocket.enabled;
  const interceptSSE = options.interceptSSE ?? normalized.realtime.sse.enabled;

  const serverSanitizer = createSanitizer({
    sanitization: normalized.sanitization
  });

  const displayFixturesLocation = fixturesDir || fixtureFile || "fixtures/mock-replay-session.json";
  let logger = createLogger({
    enabled: options.silent === true ? false : (options.logging?.enabled ?? true),
    level: normalized.logging.level,
    writer: normalized.logging.writer
  });

  let store;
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
    interceptFetch,
    interceptXHR,
    interceptWebSocket,
    interceptSSE
  });

  function initStore() {
    store = new FixtureStore(resolvedFixturePath, {
      fixturesDir: resolvedFixturesDir,
      onCorrupted: "warn",
      onWarning: (msg) => logger.warn(msg)
    });
  }

  return {
    name: "vite-plugin-mock-replay-harness",
    apply: "serve",

    configResolved(config) {
      resolvedFixturePath = resolveFixtureFilePath({ fixtureFile, fixturesDir }, config.root);
      resolvedFixturesDir = fixturesDir ? path.resolve(config.root, fixturesDir) : null;

      if (config.logLevel === "silent" && options.logging === undefined) {
        logger = createLogger({ enabled: false });
      }

      initStore();

      if (enabled) {
        const packageSrcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
        if (!config.server.fs.allow.includes(packageSrcDir)) {
          config.server.fs.allow.push(packageSrcDir);
        }
      }
    },

    resolveId(id) {
      if (!enabled) return null;
      if (id === VIRTUAL_CLIENT_ID) {
        return RESOLVED_VIRTUAL_CLIENT_ID;
      }
      if (id === VIRTUAL_BROWSER_ID) {
        return resolveBrowserEntryPath();
      }
      return null;
    },

    load(id) {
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

    configureServer(server) {
      if (!enabled) return;

      if (!store) {
        initStore();
      }

      const activeProtocols = [];
      if (normalized.protocols.rest.enabled) activeProtocols.push("REST");
      if (normalized.protocols.jsonRpc.enabled) activeProtocols.push("JSON-RPC 2.0");
      if (normalized.protocols.graphql.enabled) activeProtocols.push("GraphQL");
      if (normalized.realtime.websocket.enabled) activeProtocols.push("WebSocket");
      if (normalized.realtime.sse.enabled) activeProtocols.push("SSE");

      const printStartup = () => {
        logger.banner({
          mode: normalized.mode,
          fixturesLocation: displayFixturesLocation,
          fixtureCount: store.count(),
          realtimeCount: store.countRealtime(),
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
            if (!rawEntry || typeof rawEntry.signature !== "string") {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({ ok: false, error: "Invalid fixture entry: missing signature." })
              );
              return;
            }
            const safeEntry = serverSanitizer.sanitizeFixture(rawEntry);
            store.save(safeEntry);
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
                total: store.count(),
                signature: safeEntry.signature,
                ...(typeof safeEntry.sequenceIndex === "number"
                  ? { sequenceIndex: safeEntry.sequenceIndex }
                  : {})
              })
            );
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: message }));
          });
      });

      server.middlewares.use(`${endpoint}/realtime/record`, (req, res, next) => {
        if (req.method !== "POST") return next();

        readJsonBody(req)
          .then((rawSession) => {
            if (!rawSession || typeof rawSession.signature !== "string") {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({ ok: false, error: "Invalid real-time session: missing signature." })
              );
              return;
            }
            const safeSession = serverSanitizer.sanitizeRealtimeSession(rawSession);
            store.saveRealtimeSession(safeSession);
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
                totalRealtime: store.countRealtime(),
                id: safeSession.id,
                signature: safeSession.signature
              })
            );
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: message }));
          });
      });

      server.middlewares.use(`${endpoint}/realtime/sessions`, (req, res, next) => {
        if (req.method !== "GET") return next();
        store.reload();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ realtimeSessions: store.realtimeSessions }));
      });

      server.middlewares.use(`${endpoint}/log`, (req, res, next) => {
        if (req.method !== "POST") return next();
        readJsonBody(req)
          .then((payload) => {
            if (payload.type === "replay" && payload.label) {
              logger.replay(payload.label);
            } else if (payload.type === "miss" && payload.label) {
              logger.miss(payload.label, payload.hint);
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
          store.reload();
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(store.toSchema()));
          return;
        }
        if (req.method === "DELETE") {
          store.clear();
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ ok: true, total: 0, realtimeTotal: 0 }));
          return;
        }
        return next();
      });

      server.middlewares.use(`${endpoint}/clear`, (req, res, next) => {
        if (req.method !== "POST") return next();
        store.clear();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, total: 0, realtimeTotal: 0 }));
      });

      server.middlewares.use(`${endpoint}/status`, (req, res, next) => {
        if (req.method !== "GET") return next();
        store.reload();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            name: "Mock & Replay Harness",
            mode,
            fixtureFile: store.filePath,
            ...(resolvedFixturesDir ? { fixturesDir: resolvedFixturesDir } : {}),
            total: store.count(),
            realtimeTotal: store.countRealtime(),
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
              speed: Number.isFinite(normalized.realtime.speed) ? normalized.realtime.speed : "instant"
            },
            sequencing: normalized.sequencing.enabled,
            stateful: normalized.stateful.enabled,
            sanitization: normalized.sanitization.enabled
          })
        );
      });
    },

    transformIndexHtml() {
      if (!enabled) return [];

      if (!store) {
        initStore();
      } else {
        store.reload();
      }

      const tags = [
        {
          tag: "script",
          injectTo: "head-prepend",
          children:
            `window.__MOCK_REPLAY_CONFIG__ = ${escapeJsonForHtmlScript(clientConfig)};\n` +
            `window.__MOCK_REPLAY_FIXTURES__ = ${escapeJsonForHtmlScript(store.entries)};\n` +
            `window.__MOCK_REPLAY_REALTIME_SESSIONS__ = ${escapeJsonForHtmlScript(
              store.realtimeSessions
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
 *
 * @example
 * ```js
 * import { defineConfig } from 'vite';
 * import { mockReplay } from 'mock-replay-harness';
 *
 * export default defineConfig({
 *   plugins: [mockReplay({ mode: 'auto', fixturesDir: './fixtures' })]
 * });
 * ```
 */
export function mockReplay(options = {}) {
  return createVitePlugin(options, "auto");
}

/**
 * Vite plugin factory (v1/v2 backward-compatible alias, defaults to `mode: "replay"`).
 */
export function mockReplayVitePlugin(options = {}) {
  return createVitePlugin(options, "replay");
}

export const mockReplayHarness = mockReplayVitePlugin;
export { FixtureStore, resolveFixtureFilePath } from "../core/store.js";
