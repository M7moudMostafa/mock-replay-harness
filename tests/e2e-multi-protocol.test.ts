import fs from "node:fs";
import http, { type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FixtureStore, installServerHarness } from "../src/index.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => {
      data += c.toString();
    });
    req.on("end", () => resolve(data));
  });
}

function startMultiProtocolServer(): Promise<{
  url: string;
  getRequestCount(): number;
  close(): Promise<void>;
}> {
  let requests = 0;
  const sockets = new Set<Socket>();

  const server = http.createServer((req, res) => {
    void (async () => {
      requests += 1;
      const raw = await readBody(req);
      const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");

      if (req.method === "GET" && parsedUrl.pathname === "/api/users") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ users: [{ id: 1, name: "Ada" }] }));
        return;
      }

      if (req.method === "POST" && parsedUrl.pathname === "/rpc") {
        const payload = JSON.parse(raw);

        const handleCall = (call: {
          method: string;
          params?: { region?: string } | number[];
          id?: string | number;
        }) => {
          if (!("id" in call)) return null;
          if (call.method === "getDeviceInfo") {
            return {
              jsonrpc: "2.0",
              result: {
                model: "Pro-X",
                region: (call.params as { region?: string })?.region || "us"
              },
              id: call.id
            };
          }
          if (call.method === "sum") {
            const total = ((call.params as number[]) || []).reduce((a, b) => a + b, 0);
            return { jsonrpc: "2.0", result: total, id: call.id };
          }
          return {
            jsonrpc: "2.0",
            error: { code: -32601, message: `Method not found: ${call.method}` },
            id: call.id
          };
        };

        if (Array.isArray(payload)) {
          const out = payload.map(handleCall).filter((x) => x !== null);
          if (out.length === 0) {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
          return;
        }

        const reply = handleCall(payload);
        if (reply === null) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(reply));
        return;
      }

      if (req.method === "POST" && parsedUrl.pathname === "/graphql") {
        const payload = JSON.parse(raw);
        const executeGql = (op: { query: string; variables?: Record<string, unknown> }) => {
          if (op.query.includes("GetMovies")) {
            return {
              data: {
                movies: [{ id: "m1", title: "Dune", genre: op.variables?.genre || "sci-fi" }]
              }
            };
          }
          if (op.query.includes("RateMovie")) {
            return {
              data: { rateMovie: { id: op.variables?.id, score: op.variables?.score } }
            };
          }
          return { data: null, errors: [{ message: "Unknown GraphQL operation" }] };
        };

        res.writeHead(200, { "Content-Type": "application/json" });
        if (Array.isArray(payload)) {
          res.end(JSON.stringify(payload.map(executeGql)));
        } else {
          res.end(JSON.stringify(executeGql(payload)));
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
    })();
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  let closed = false;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        getRequestCount: () => requests,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          return new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
            for (const socket of sockets) socket.destroy();
            sockets.clear();
          });
        }
      });
    });
  });
}

describe("End-to-End Multi-Protocol Workflow (REST + JSON-RPC 2.0 + GraphQL)", () => {
  it("records against a real multi-protocol HTTP server, persists to fixturesDir, shuts down server, and replays equivalently offline", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-e2e-multi-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const server = await startMultiProtocolServer();
    cleanups.push(() => server.close());

    const recordHarness = installServerHarness({
      mode: "record",
      fixturesDir: tmpDir,
      baseUrl: server.url
    });
    cleanups.push(() => recordHarness.uninstall());

    async function executeClientSuite(idOffset = 0, formatVariant = false) {
      const restRes = await (await fetch(`${server.url}/api/users`)).json();

      const rpcInfo = await (
        await fetch(`${server.url}/rpc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "getDeviceInfo",
            params: { region: "eu" },
            id: 1 + idOffset
          })
        })
      ).json();

      const rpcErr = await (
        await fetch(`${server.url}/rpc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "doesNotExist",
            id: 2 + idOffset
          })
        })
      ).json();

      const rpcNotify = await fetch(`${server.url}/rpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "trackView", params: { page: "home" } })
      });

      const rpcBatch = await (
        await fetch(`${server.url}/rpc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([
            { jsonrpc: "2.0", method: "sum", params: [10, 20], id: 3 + idOffset },
            { jsonrpc: "2.0", method: "trackView" },
            { jsonrpc: "2.0", method: "getDeviceInfo", params: { region: "us" }, id: 4 + idOffset }
          ])
        })
      ).json();

      const gqlQuery = await (
        await fetch(`${server.url}/graphql`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: formatVariant
              ? "# formatted variant\nquery GetMovies($genre: String) {\n  movies(genre: $genre) { id, title, genre }\n}"
              : "query GetMovies($genre: String) { movies(genre: $genre) { id title genre } }",
            variables: { genre: "sci-fi" }
          })
        })
      ).json();

      const gqlMutation = await (
        await fetch(`${server.url}/graphql`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: formatVariant
              ? "mutation RateMovie($id:ID! $score:Int!){rateMovie(id:$id score:$score){id score}}"
              : "mutation RateMovie($id: ID!, $score: Int!) { rateMovie(id: $id, score: $score) { id score } }",
            variables: { score: 5, id: "m1" }
          })
        })
      ).json();

      return {
        restRes,
        rpcInfo,
        rpcErr,
        rpcNotifyStatus: rpcNotify.status,
        rpcBatch,
        gqlQuery,
        gqlMutation
      };
    }

    const liveOutput = await executeClientSuite(0, false);
    recordHarness.uninstall();

    expect(server.getRequestCount()).toBe(7);
    await server.close();

    const persistedPath = path.join(tmpDir, "mock-replay-session.json");
    expect(fs.existsSync(persistedPath)).toBe(true);
    expect(new FixtureStore(persistedPath).count()).toBe(7);

    const replayHarness = installServerHarness({
      mode: "replay",
      fixturesDir: tmpDir,
      baseUrl: server.url
    });
    cleanups.push(() => replayHarness.uninstall());

    const replayOutput = await executeClientSuite(500, true);
    expect(server.getRequestCount()).toBe(7);

    expect(replayOutput.restRes).toEqual(liveOutput.restRes);
    expect(replayOutput.rpcNotifyStatus).toBe(204);
    expect(replayOutput.rpcInfo).toEqual({ ...liveOutput.rpcInfo, id: 501 });
    expect(replayOutput.rpcErr).toEqual({ ...liveOutput.rpcErr, id: 502 });
    expect(replayOutput.rpcBatch).toEqual([
      { jsonrpc: "2.0", result: 30, id: 503 },
      { jsonrpc: "2.0", result: { model: "Pro-X", region: "us" }, id: 504 }
    ]);
    expect(replayOutput.gqlQuery).toEqual(liveOutput.gqlQuery);
    expect(replayOutput.gqlMutation).toEqual(liveOutput.gqlMutation);
  });
});
