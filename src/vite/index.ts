import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { FixtureStore } from "../core/store.js";
import type { FixtureEntry, HarnessMode } from "../core/types.js";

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

export interface MockReplayVitePluginOptions {
  /**
   * Execution mode: "record" | "replay" | "auto" | "passthrough" | "strict".
   * Can also be set via MOCK_REPLAY_MODE or VITE_MOCK_REPLAY_MODE environment variables.
   * Defaults to "replay".
   */
  mode?: HarnessMode;
  /**
   * Path to the local JSON fixture file (relative to Vite root or absolute).
   * Defaults to "fixtures/mock-replay-session.json".
   */
  fixtureFile?: string;
  /**
   * Base endpoint prefix mounted on the Vite dev server for recording/inspecting fixtures.
   * Defaults to "/__mock_replay".
   */
  endpoint?: string;
  /**
   * Optional list of URL prefixes/substrings to intercept (e.g. ["/api"]).
   */
  include?: string[];
  /**
   * Additional URL prefixes/substrings to exclude from interception.
   */
  exclude?: string[];
  /**
   * JSON body fields to ignore when computing deterministic request signatures.
   */
  ignoreFields?: string[];
  /**
   * Query parameters to ignore when computing deterministic request signatures.
   */
  ignoreQueryParams?: string[];
  /**
   * Request header names to include in deterministic request matching.
   */
  matchHeaders?: string[];
  /**
   * Keys to redact in recorded request/response headers and bodies.
   */
  redactKeys?: string[];
  /**
   * Optional artificial delay (in ms) when serving replayed responses.
   */
  replayDelayMs?: number;
  /**
   * Automatically install Fetch and XHR interceptors on page load.
   * Defaults to true.
   */
  autoInstall?: boolean;
  /**
   * Whether to intercept window.fetch. Defaults to true.
   */
  interceptFetch?: boolean;
  /**
   * Whether to intercept window.XMLHttpRequest. Defaults to true.
   */
  interceptXHR?: boolean;
  /**
   * Enable or disable the plugin completely. Defaults to true.
   */
  enabled?: boolean;
}

function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

function resolveMode(optionMode?: HarnessMode): HarnessMode {
  const envMode = (process.env.MOCK_REPLAY_MODE ||
    process.env.VITE_MOCK_REPLAY_MODE) as HarnessMode | undefined;
  const candidate = optionMode ?? envMode ?? "replay";
  const validModes: HarnessMode[] = ["record", "replay", "auto", "passthrough", "strict"];
  return validModes.includes(candidate) ? candidate : "replay";
}

function resolveBrowserEntryPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const jsCandidate = path.resolve(currentDir, "../browser/index.js");
  if (fs.existsSync(jsCandidate)) {
    return jsCandidate;
  }
  const tsCandidate = path.resolve(currentDir, "../browser/index.ts");
  if (fs.existsSync(tsCandidate)) {
    return tsCandidate;
  }
  return jsCandidate;
}

export function mockReplayVitePlugin(options: MockReplayVitePluginOptions = {}): Plugin {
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

  let store: FixtureStore;
  let resolvedFixturePath = path.resolve(process.cwd(), fixtureFile);

  const clientConfig = {
    mode,
    endpoint,
    include: options.include,
    exclude: excludePatterns,
    ignoreFields: options.ignoreFields,
    ignoreQueryParams: options.ignoreQueryParams,
    matchHeaders: options.matchHeaders,
    redactKeys: options.redactKeys,
    replayDelayMs: options.replayDelayMs ?? 0,
    interceptFetch,
    interceptXHR
  };

  return {
    name: "vite-plugin-mock-replay-harness",
    apply: "serve",

    configResolved(config: ResolvedConfig) {
      resolvedFixturePath = path.resolve(config.root, fixtureFile);
      store = new FixtureStore(resolvedFixturePath);

      if (enabled) {
        const packageDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
        if (!config.server.fs.allow.includes(packageDistDir)) {
          config.server.fs.allow.push(packageDistDir);
        }
      }
    },

    resolveId(id: string) {
      if (!enabled) return null;
      if (id === VIRTUAL_CLIENT_ID) {
        return RESOLVED_VIRTUAL_CLIENT_ID;
      }
      if (id === VIRTUAL_BROWSER_ID) {
        return resolveBrowserEntryPath();
      }
      return null;
    },

    load(id: string) {
      if (!enabled || id !== RESOLVED_VIRTUAL_CLIENT_ID) {
        return null;
      }

      return `
import { installHarness } from "${VIRTUAL_BROWSER_ID}";

const nativeFetch = window.fetch.bind(window);
const config = window.__MOCK_REPLAY_CONFIG__ || ${JSON.stringify(clientConfig)};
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

    configureServer(server: ViteDevServer) {
      if (!enabled) return;

      if (!store) {
        store = new FixtureStore(resolvedFixturePath);
      }

      server.middlewares.use(`${endpoint}/record`, (req, res, next) => {
        if (req.method !== "POST") return next();

        let body = "";
        req.on("data", (chunk: Buffer | string) => {
          body += chunk.toString();
        });

        req.on("end", () => {
          try {
            const entry = JSON.parse(body) as FixtureEntry;
            if (!entry || typeof entry.signature !== "string") {
              res.statusCode = 400;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ ok: false, error: "Invalid fixture entry: missing signature." }));
              return;
            }
            store.save(entry);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                ok: true,
                total: store.count(),
                signature: entry.signature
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
            total: store.count()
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

      const tags: Array<{
        tag: string;
        attrs?: Record<string, string | boolean>;
        children?: string;
        injectTo?: "head" | "body" | "head-prepend" | "body-prepend";
      }> = [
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
