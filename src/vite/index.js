import path from "node:path";
import { fileURLToPath } from "node:url";
import { VALID_MODES, normalizeConfig } from "../core/config.js";
import { createSanitizer } from "../core/sanitizer.js";
import { FixtureStore } from "../core/store.js";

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

function resolveMode(optionMode) {
  const envMode = process.env.MOCK_REPLAY_MODE || process.env.VITE_MOCK_REPLAY_MODE;
  const candidate = optionMode ?? envMode ?? "replay";
  return VALID_MODES.includes(candidate) ? candidate : "replay";
}

function resolveBrowserEntryPath() {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../browser/index.js");
}

export function mockReplayVitePlugin(options = {}) {
  const enabled = options.enabled ?? true;
  const mode = resolveMode(options.mode);
  const fixtureFile = options.fixtureFile ?? "fixtures/mock-replay-session.json";
  const endpoint = (options.endpoint ?? "/__mock_replay").replace(/\/+$/, "");
  const autoInstall = options.autoInstall ?? true;
  const interceptFetch = options.interceptFetch ?? true;
  const interceptXHR = options.interceptXHR ?? true;

  const excludePatterns = Array.from(
    new Set([endpoint, ...DEFAULT_VITE_EXCLUDES, ...(options.exclude ?? [])])
  );

  // Validate and normalize full engine config
  const normalized = normalizeConfig({
    ...options,
    mode,
    exclude: excludePatterns
  });

  const serverSanitizer = createSanitizer({
    sanitization: normalized.sanitization
  });

  let store;
  let resolvedFixturePath = path.resolve(process.cwd(), fixtureFile);

  const clientConfig = serializeForClient({
    mode: normalized.mode,
    endpoint,
    include: normalized.include,
    exclude: normalized.exclude,
    replayDelayMs: normalized.replayDelayMs,
    matching: normalized.matching,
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
    interceptXHR
  });

  return {
    name: "vite-plugin-mock-replay-harness",
    apply: "serve",

    configResolved(config) {
      resolvedFixturePath = path.resolve(config.root, fixtureFile);
      store = new FixtureStore(resolvedFixturePath);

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

if (!window.__MOCK_REPLAY_HARNESS__) {
  const controller = installHarness({
    ...config,
    fixtures: initialFixtures,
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
    }
  });

  window.__MOCK_REPLAY_HARNESS__ = controller;
  console.info(
    "[Mock & Replay Harness] Active in '" +
      controller.getMode() +
      "' mode (" +
      controller.getFixtures().length +
      " fixtures loaded)."
  );
}
`;
    },

    configureServer(server) {
      if (!enabled) return;

      if (!store) {
        store = new FixtureStore(resolvedFixturePath);
      }

      server.middlewares.use(`${endpoint}/record`, (req, res, next) => {
        if (req.method !== "POST") return next();

        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString();
        });

        req.on("end", () => {
          try {
            const rawEntry = JSON.parse(body);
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
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: message }));
          }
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
          res.end(JSON.stringify({ ok: true, total: 0 }));
          return;
        }
        return next();
      });

      server.middlewares.use(`${endpoint}/clear`, (req, res, next) => {
        if (req.method !== "POST") return next();
        store.clear();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, total: 0 }));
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
            total: store.count(),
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
        store = new FixtureStore(resolvedFixturePath);
      } else {
        store.reload();
      }

      const tags = [
        {
          tag: "script",
          injectTo: "head-prepend",
          children: `window.__MOCK_REPLAY_CONFIG__ = ${escapeJsonForHtmlScript(
            clientConfig
          )};\nwindow.__MOCK_REPLAY_FIXTURES__ = ${escapeJsonForHtmlScript(store.entries)};`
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

export const mockReplayHarness = mockReplayVitePlugin;
export { FixtureStore } from "../core/store.js";
