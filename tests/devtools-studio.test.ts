import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import { runDevToolsStudioExample } from "../examples/devtools-studio/run-example.mjs";
import { runCli } from "../src/cli.js";
import { DEVTOOLS_CHANNEL, DEVTOOLS_PROTOCOL_VERSION } from "../src/core/devtools/protocol.js";
import { MockReplayEngine } from "../src/core/engine.js";
import { FixtureStore } from "../src/core/store.js";
import { MockReplayConfigError, type FixtureEntry } from "../src/core/types.js";
import {
  escapeHtml,
  escapeJsonForInlineScript,
  renderDevToolsStudioCss,
  renderDevToolsStudioHtml,
  renderDevToolsStudioScript,
  startDevToolsStudio
} from "../src/devtools/index.js";
import { mockReplay } from "../src/vite/index.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeFixture(url: string, body: unknown): FixtureEntry {
  return {
    signature: `GET::${url}::null`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    request: { method: "GET", url, headers: { authorization: "Bearer raw-secret" }, body: null },
    response: {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body,
      contentType: "application/json"
    }
  };
}

function makeRpcBody(
  action: string,
  payload: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) {
  return JSON.stringify({
    channel: DEVTOOLS_CHANNEL,
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    type: "request",
    id: `studio-test-${Math.random().toString(36).slice(2, 7)}`,
    action,
    payload,
    ...extra
  });
}

describe("Standalone DevTools Studio Server, Security, UI, CLI & Vite Middleware", () => {
  it("renders strict-CSP Studio HTML/CSS/JS and escapes HTML & inline script JSON safely", () => {
    expect(escapeHtml(`<script>"&'</script>`)).toBe(
      "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;"
    );
    expect(escapeJsonForInlineScript({ a: "</script><!--x-->" })).toBe(
      '{"a":"<\\/script><\\!--x-->"}'
    );

    const html = renderDevToolsStudioHtml({
      title: `Studio <Test>`,
      rpcEndpoint: "/custom/rpc",
      eventsEndpoint: "/custom/events",
      cssHref: "/custom/studio.css",
      scriptSrc: "/custom/studio.js"
    });
    expect(html).toContain("Studio &lt;Test&gt;");
    expect(html).toContain('data-rpc-endpoint="/custom/rpc"');
    expect(html).toContain('data-events-endpoint="/custom/events"');
    expect(html).not.toContain("eval(");

    expect(renderDevToolsStudioCss()).toContain(".topbar");
    expect(renderDevToolsStudioScript()).toContain("mock-replay-harness:devtools");
  });

  it("enforces token auth, origin checks, security headers, RPC, SSE streaming, and clean shutdown", async () => {
    await expect(startDevToolsStudio({} as never)).rejects.toThrow(MockReplayConfigError);

    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [
        makeFixture("/api/orders", { id: 1, status: "paid" }),
        makeFixture("/api/xss/<img src=x onerror=alert(1)>", { note: "<script>evil()</script>" })
      ]
    });

    const studio = await startDevToolsStudio({
      engine,
      port: 0,
      allowPersistentSaves: false
    });
    cleanups.push(() => studio.close());

    expect(studio.authToken).toBeTruthy();
    expect(studio.authorizedUrl).toContain(`?token=${encodeURIComponent(studio.authToken!)}`);

    // Static assets & security headers
    const htmlRes = await fetch(`${studio.url}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(htmlRes.headers.get("x-frame-options")).toBe("DENY");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await htmlRes.text()).toContain("DevTools Studio");

    const cssRes = await fetch(`${studio.url}/studio.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("text/css");

    const jsRes = await fetch(`${studio.url}/studio.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");

    const healthRes = await fetch(`${studio.url}/api/health`);
    expect(await healthRes.json()).toEqual({
      ok: true,
      protocolVersion: 1,
      authRequired: true
    });

    const notFoundRes = await fetch(`${studio.url}/api/unknown`);
    expect(notFoundRes.status).toBe(404);

    // Reject cross-origin requests
    const badOriginRpc = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: makeRpcBody("ping")
    });
    expect(badOriginRpc.status).toBe(403);

    const badOriginEvents = await fetch(`${studio.url}/api/events`, {
      headers: { origin: "https://evil.example" }
    });
    expect(badOriginEvents.status).toBe(403);

    // Reject missing or wrong token
    const unauthRpc = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: makeRpcBody("getStatus")
    });
    expect(unauthRpc.status).toBe(401);

    const wrongLenTok = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": "short" },
      body: makeRpcBody("getStatus")
    });
    expect(wrongLenTok.status).toBe(401);

    const unauthEvents = await fetch(`${studio.url}/api/events`);
    expect(unauthEvents.status).toBe(401);

    // Invalid JSON & oversized body
    const badJson = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": studio.authToken! },
      body: "{broken"
    });
    expect(badJson.status).toBe(400);

    const hugePayload = "a".repeat(5 * 1024 * 1024 + 16);
    const tooLarge = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": studio.authToken! },
      body: hugePayload
    });
    expect(tooLarge.status).toBe(413);

    // Authorized RPC via header & body token
    const statusRes = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": studio.authToken! },
      body: makeRpcBody("getStatus")
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      data: { recordingsCount: number };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.data.recordingsCount).toBe(2);

    const bodyTokRes = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: makeRpcBody("ping", {}, { token: studio.authToken! })
    });
    expect(bodyTokRes.status).toBe(200);

    const disallowedRes = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": studio.authToken! },
      body: makeRpcBody("runShellCommand")
    });
    expect(disallowedRes.status).toBe(400);

    // Real SSE event stream receives initial status + live pushed activity event
    const sseChunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const req = http.get(
        `${studio.url}/api/events?token=${encodeURIComponent(studio.authToken!)}`,
        (res) => {
          expect(res.statusCode).toBe(200);
          res.on("data", (chunk: Buffer) => {
            sseChunks.push(chunk.toString("utf-8"));
            const combined = sseChunks.join("");
            if (combined.includes("event: activity")) {
              req.destroy();
              resolve();
            }
          });
          setTimeout(() => {
            engine.activity.record({
              kind: "replay",
              protocol: "rest",
              method: "GET",
              url: "/api/orders",
              status: 200
            });
          }, 20);
        }
      );
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code === "ECONNRESET") resolve();
        else reject(err);
      });
    });
    expect(sseChunks.join("")).toContain("event: status");
    expect(sseChunks.join("")).toContain("event: activity");

    // Execute real Studio UI script in happy-dom against live Studio server and verify XSS safety
    const win = new Window({ url: studio.authorizedUrl });
    cleanups.push(() => win.happyDOM.close());
    win.document.write(renderDevToolsStudioHtml());
    win.document.close();
    // Bind real Node fetch to happy-dom window for relative URL resolution
    (win as unknown as { fetch: typeof fetch }).fetch = (input, init) => {
      const target = typeof input === "string" ? new URL(input, studio.url).toString() : input;
      return fetch(target, init);
    };
    win.eval(renderDevToolsStudioScript());
    await new Promise((r) => setTimeout(r, 80));

    expect(win.document.getElementById("mrh-conn-badge")?.textContent).toBe("Connected");
    expect(win.document.getElementById("recordings-table")?.textContent).toContain("/api/orders");
    // XSS payload must be rendered as harmless text, never as an active <img> or <script> element
    expect(win.document.querySelectorAll("#recordings-table img").length).toBe(0);
    expect(win.document.querySelectorAll("#recordings-table script").length).toBe(0);

    // Auth-disabled mode + idempotent double close
    const openStudio = await startDevToolsStudio({ engine, port: 0, authToken: false });
    expect(openStudio.authToken).toBeNull();
    expect(openStudio.authorizedUrl).toBe(openStudio.url);
    const openPing = await fetch(`${openStudio.url}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: makeRpcBody("ping")
    });
    expect(openPing.status).toBe(200);
    await openStudio.close();
    await openStudio.close();
  });

  it("launches DevTools Studio via CLI `studio` command and validates invalid flags", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-cli-studio-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const fixturePath = path.join(tmpDir, "session.json");
    const store = new FixtureStore(fixturePath);
    store.save(makeFixture("/api/cli-studio", { cli: true }));

    const logs: string[] = [];
    const errors: string[] = [];

    expect(
      await runCli(["studio", "--port", "99999"], {
        cwd: tmpDir,
        log: (m) => logs.push(m),
        error: (m) => errors.push(m)
      })
    ).toBe(1);

    expect(
      await runCli(["studio", "--port", "0", "--mode", "nope"], {
        cwd: tmpDir,
        log: (m) => logs.push(m),
        error: (m) => errors.push(m)
      })
    ).toBe(1);

    let verifiedHealth = false;
    const code = await runCli(
      ["studio", "--file", fixturePath, "--port", "0", "--token", "cli-secret", "--allow-save"],
      {
        cwd: tmpDir,
        log: (m) => logs.push(m),
        error: (m) => errors.push(m),
        onStudioReady: async (handle) => {
          const res = await fetch(`${handle.url}/api/health`);
          const json = (await res.json()) as { ok: boolean };
          verifiedHealth = json.ok === true;
          expect(handle.authToken).toBe("cli-secret");
        }
      }
    );
    expect(code).toBe(0);
    expect(verifiedHealth).toBe(true);
    expect(logs.join("\n")).toContain("DevTools Studio");
  });

  it("mounts opt-in DevTools Studio middleware in the Vite plugin cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-vite-dt-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const fixturePath = path.join(tmpDir, "fixtures.json");
    const store = new FixtureStore(fixturePath);
    store.save(makeFixture("/api/vite-dt", { vite: true }));

    const plugin = mockReplay({
      mode: "replay",
      fixtureFile: fixturePath,
      devtools: { enabled: true, authToken: "vite-tok", allowPersistentSaves: true },
      silent: true
    });

    plugin.configResolved({
      root: tmpDir,
      logLevel: "info",
      server: { fs: { allow: [] } }
    });

    const routes: Array<{
      route: string;
      fn: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;
    }> = [];
    plugin.configureServer({
      httpServer: null,
      middlewares: {
        use(route, fn) {
          routes.push({ route, fn });
        }
      }
    });

    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const match = routes.find((r) => urlPath === r.route || urlPath.startsWith(`${r.route}/`));
      if (!match) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      req.url = (req.url || "/").slice(match.route.length) || "/";
      match.fn(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    });

    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/__mock_replay/devtools`;

    expect((await fetch(base)).status).toBe(200);
    expect((await fetch(`${base}/studio.css`)).status).toBe(200);
    expect((await fetch(`${base}/studio.js`)).status).toBe(200);
    expect((await fetch(`${base}/events`)).status).toBe(401);
    expect(
      (
        await fetch(`${base}/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: makeRpcBody("getStatus")
        })
      ).status
    ).toBe(401);

    const rpcOk = await fetch(`${base}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": "vite-tok" },
      body: makeRpcBody("getStatus")
    });
    expect(rpcOk.status).toBe(200);
    expect(((await rpcOk.json()) as { ok: boolean }).ok).toBe(true);

    const badJson = await fetch(`${base}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mrh-token": "vite-tok" },
      body: "{invalid"
    });
    expect(badJson.status).toBe(400);

    // Test SSE stream on Vite devtools endpoint + live pushed event + next() fallthroughs + no-auth mode
    let sseReceived = "";
    await new Promise<void>((resolve) => {
      const req = http.get(`${base}/events?token=vite-tok`, (res) => {
        res.on("data", (chunk: Buffer) => {
          sseReceived += chunk.toString("utf-8");
          if (sseReceived.includes("event: status") && sseReceived.includes('"mode":"auto"')) {
            req.destroy();
            resolve();
          }
        });
        setTimeout(() => {
          void fetch(`${base}/rpc`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-mrh-token": "vite-tok" },
            body: makeRpcBody("setMode", { mode: "auto" })
          });
        }, 15);
      });
      req.on("error", () => {});
    });
    expect(sseReceived).toContain("event: status");

    // Also verify Vite /events accepts x-mrh-token header
    const sseHeaderText = await new Promise<string>((resolve) => {
      const req = http.get(`${base}/events`, { headers: { "x-mrh-token": "vite-tok" } }, (res) => {
        res.once("data", (chunk: Buffer) => {
          req.destroy();
          resolve(chunk.toString("utf-8"));
        });
      });
      req.on("error", () => {});
    });
    expect(sseHeaderText).toContain("event: status");

    // Non-matching HTTP methods and subpaths fall through to next() (404)
    expect((await fetch(`${base}/studio.css`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${base}/studio.js`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${base}/rpc`, { method: "GET" })).status).toBe(404);
    expect((await fetch(`${base}/events`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${base}/unknown-sub`)).status).toBe(404);
    expect((await fetch(base, { method: "POST" })).status).toBe(404);
    expect(
      (
        await fetch(`${base}/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-mrh-token": "vite-tok" },
          body: makeRpcBody("unknownAction")
        })
      ).status
    ).toBe(400);

    // No-auth Vite devtools middleware
    const openPlugin = mockReplay({
      mode: "replay",
      fixtureFile: fixturePath,
      devtools: true,
      silent: true
    });
    openPlugin.configResolved({ root: tmpDir, logLevel: "info", server: { fs: { allow: [] } } });
    const openRoutes: Array<{
      route: string;
      fn: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;
    }> = [];
    openPlugin.configureServer({
      httpServer: null,
      middlewares: { use: (route, fn) => openRoutes.push({ route, fn }) }
    });
    const openSrv = http.createServer((req, res) => {
      const p = (req.url || "/").split("?")[0];
      const m = openRoutes.find((r) => p === r.route || p.startsWith(`${r.route}/`));
      if (!m) {
        res.statusCode = 404;
        res.end();
        return;
      }
      req.url = (req.url || "/").slice(m.route.length) || "/";
      m.fn(req, res, () => {
        res.statusCode = 404;
        res.end();
      });
    });
    await new Promise<void>((resolve) => openSrv.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      openSrv.closeAllConnections?.();
      await new Promise<void>((r) => openSrv.close(() => r()));
    });
    const openPort = (openSrv.address() as { port: number }).port;
    const openEvText = await new Promise<string>((resolve) => {
      const r = http.get(`http://127.0.0.1:${openPort}/__mock_replay/devtools/events`, (res) => {
        res.once("data", (c: Buffer) => {
          r.destroy();
          resolve(c.toString("utf-8"));
        });
      });
      r.on("error", () => {});
    });
    expect(openEvText).toContain("event: status");
  });

  it("covers Studio SSE heartbeat, active SSE socket cleanup on close, port-in-use error, CLI SIGINT shutdown, and Node HTTP live chaos", async () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("/api/hb", { ok: true })]
    });

    // 1. SSE heartbeat + closing Studio while SSE socket is open + EADDRINUSE error + default port branch
    const studio = await startDevToolsStudio({
      engine,
      port: 0,
      heartbeatMs: 15,
      authToken: false
    });
    cleanups.push(() => studio.close());

    // Default port (4310) when port omitted
    const defaultPortStudio = await startDevToolsStudio({ engine, authToken: false });
    expect(defaultPortStudio.port).toBe(4310);
    await defaultPortStudio.close();

    await expect(
      startDevToolsStudio({ engine, host: studio.host, port: studio.port, authToken: false })
    ).rejects.toThrow();

    let gotPing = false;
    await new Promise<void>((resolve) => {
      const req = http.get(`${studio.url}/api/events`, (res) => {
        res.on("data", (c: Buffer) => {
          if (c.toString("utf-8").includes(": ping")) {
            gotPing = true;
            // Close studio while SSE client is still open!
            void studio.close().then(resolve);
          }
        });
      });
      req.on("error", () => resolve());
    });
    expect(gotPing).toBe(true);

    // 2. CLI `studio` interactive SIGINT shutdown + default host & flags (--fixtures-dir, no --token, no --allow-save)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-cli-sigint-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const logs: string[] = [];
    const cliPromise = runCli(["studio", "--port", "0", "--fixtures-dir", tmpDir], {
      cwd: tmpDir,
      log: (m) => {
        logs.push(m);
        if (m.includes("Press Ctrl+C")) {
          setTimeout(() => process.emit("SIGINT"), 15);
        }
      },
      error: () => {}
    });
    expect(await cliPromise).toBe(0);
    expect(logs.join("\n")).toContain("disabled (live overrides only)");

    // Default port (4310) + explicit --host flag on CLI studio
    const defaultPortCliCode = await runCli(["studio", "--host", "127.0.0.1"], {
      cwd: tmpDir,
      log: () => {},
      error: () => {},
      onStudioReady: async (h) => {
        expect(h.port).toBe(4310);
      }
    });
    expect(defaultPortCliCode).toBe(0);

    // 3. Real local HTTP backend + installNodeHttpHarness live chaos (record malformed, record error, passthrough timeout, 204, backend error)
    let modeBehavior: "json" | "204" | "drop" = "json";
    const backend = http.createServer((_req, res) => {
      if (modeBehavior === "drop") {
        res.socket?.destroy();
        return;
      }
      if (modeBehavior === "204") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ payload: "0123456789abcdefghijklmnopqrstuvwxyz" }));
    });
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      backend.closeAllConnections?.();
      await new Promise<void>((r) => backend.close(() => r()));
    });
    const bPort = (backend.address() as { port: number }).port;
    const bUrl = `http://127.0.0.1:${bPort}/live-item`;

    const { installNodeHttpHarness } = await import("../src/server/node-http.js");
    const liveEngine = new MockReplayEngine({
      mode: "record",
      chaos: { enabled: true },
      onRecord: () => {
        if (failNextRecord) {
          failNextRecord = false;
          throw new Error("disk full");
        }
      }
    });
    let failNextRecord = false;
    const unNode = installNodeHttpHarness(liveEngine);
    cleanups.push(() => unNode());

    // Record mode + malformed chaos (records clean response, delivers empty to client)
    liveEngine.addChaosScenario({
      name: "live-mal",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const recMalBody = await new Promise<string>((resolve) => {
      http.get(bUrl, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => resolve(d));
      });
    });
    expect(recMalBody).toBe("");

    // Record error inside onRecord handled gracefully + 204 response
    failNextRecord = true;
    modeBehavior = "204";
    const rec204Status = await new Promise<number | undefined>((resolve) => {
      http.get(`${bUrl}?204=1`, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
    });
    expect(rec204Status).toBe(204);

    // Passthrough mode + bandwidth-induced timeout (responseLatencyMs: 0 exercises bandwidthBytesPerSec & timeoutMs branches)
    modeBehavior = "json";
    liveEngine.setMode("passthrough");
    liveEngine.chaos.clearScenarios();
    liveEngine.setNetworkProfile({
      requestLatencyMs: 0,
      responseLatencyMs: 0,
      timeoutMs: 10,
      bandwidthBytesPerSec: 100
    });
    const passTimeoutErr = await new Promise<Error>((resolve) => {
      const req = http.get(bUrl);
      req.on("error", resolve);
    });
    expect(passTimeoutErr.name).toBe("MockReplayChaosError");

    // Passthrough mode with timeoutMs only (no bandwidth cap, no latency)
    liveEngine.setNetworkProfile({
      requestLatencyMs: 0,
      responseLatencyMs: 0,
      timeoutMs: 5000,
      bandwidthBytesPerSec: null
    });
    const passOkStatus = await new Promise<number | undefined>((resolve) => {
      http.get(bUrl, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
    });
    expect(passOkStatus).toBe(200);

    // Backend drops socket mid-response under chaos
    modeBehavior = "drop";
    liveEngine.setNetworkProfile({ responseLatencyMs: 2 });
    const dropErr = await new Promise<Error>((resolve) => {
      const req = http.get(bUrl);
      req.on("error", resolve);
    });
    expect(dropErr).toBeInstanceOf(Error);
  });

  it("executes examples/devtools-studio/run-example.mjs cleanly", async () => {
    const result = await runDevToolsStudioExample({ port: 0 });
    expect(result.recordingsCount).toBe(1);
    expect(result.overriddenBody).toEqual({ user: "Ada", plan: "enterprise", beta: true });
    expect(result.diffSummary.added).toBeGreaterThanOrEqual(1);
    expect(result.networkProfile).toBe("slow-3g");
    expect(result.activityCount).toBeGreaterThanOrEqual(1);
  });
});
