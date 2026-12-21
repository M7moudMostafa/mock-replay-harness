import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FixtureStore } from "../src/core/store.js";

const cliPath = path.resolve(process.cwd(), "dist/esm/cli.js");
const pkgVersion = (
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf-8")) as {
    version: string;
  }
).version;
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Mock & Replay Harness CLI", () => {
  it("prints version and help with Mock & Replay Harness branding", () => {
    const versionOut = execFileSync(process.execPath, [cliPath, "--version"], {
      encoding: "utf-8"
    });
    expect(versionOut.trim()).toBe(`Mock & Replay Harness v${pkgVersion}`);

    const helpOut = execFileSync(process.execPath, [cliPath, "--help"], {
      encoding: "utf-8"
    });
    expect(helpOut).toContain(`Mock & Replay Harness v${pkgVersion}`);
    expect(helpOut).toContain("inspect");
    expect(helpOut).toContain("validate");
  });

  it("inspects, reports stats, validates, and clears a fixture file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-cli-test-"));
    tempDirs.push(dir);
    const fixtureFile = path.join(dir, "session.json");

    const store = new FixtureStore(fixtureFile);
    store.save({
      signature: "GET::/api/status::null",
      recordedAt: new Date().toISOString(),
      durationMs: 12,
      request: { method: "GET", url: "/api/status", headers: {}, body: null },
      response: { status: 200, statusText: "OK", headers: {}, body: { ok: true } }
    });

    const inspectOut = execFileSync(process.execPath, [cliPath, "inspect", fixtureFile], {
      encoding: "utf-8"
    });
    expect(inspectOut).toContain("Mock & Replay Harness");
    expect(inspectOut).toContain("GET /api/status");

    const statsOut = execFileSync(process.execPath, [cliPath, "stats", fixtureFile], {
      encoding: "utf-8"
    });
    expect(statsOut).toContain("Fixtures: 1");

    const validateOut = execFileSync(process.execPath, [cliPath, "validate", fixtureFile], {
      encoding: "utf-8"
    });
    expect(validateOut).toContain("Valid fixture file (1 entries)");

    const clearOut = execFileSync(process.execPath, [cliPath, "clear", fixtureFile], {
      encoding: "utf-8"
    });
    expect(clearOut).toContain("Cleared all fixtures");
    expect(new FixtureStore(fixtureFile).count()).toBe(0);
  });

  it("seeds fixtures from sample JSON and imports fixtures from an OpenAPI spec", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-cli-seed-"));
    tempDirs.push(dir);
    const fixtureFile = path.join(dir, "seeded.json");
    const sampleBodyFile = path.join(dir, "sample-users.json");
    const openApiFile = path.join(dir, "openapi.json");

    fs.writeFileSync(sampleBodyFile, JSON.stringify({ users: [{ id: 1, name: "Ada" }] }), "utf-8");

    const seedOut = execFileSync(
      process.execPath,
      [
        cliPath,
        "seed",
        "GET",
        "/api/users",
        "--file",
        fixtureFile,
        "--body",
        sampleBodyFile,
        "--status",
        "200"
      ],
      { encoding: "utf-8" }
    );
    expect(seedOut).toContain("Seeded [200] GET /api/users");

    execFileSync(
      process.execPath,
      [
        cliPath,
        "seed",
        "GET",
        "/api/users",
        "--file",
        fixtureFile,
        "--scenario",
        "empty",
        "--body",
        '{"users":[]}'
      ],
      { encoding: "utf-8" }
    );

    const storeAfterSeed = new FixtureStore(fixtureFile);
    expect(storeAfterSeed.count()).toBe(2);
    expect(storeAfterSeed.entries[0].seeded).toBe(true);
    expect(storeAfterSeed.entries[1].scenario).toBe("empty");

    fs.writeFileSync(
      openApiFile,
      JSON.stringify({
        openapi: "3.0.0",
        paths: {
          "/api/health": {
            get: {
              responses: {
                "200": {
                  description: "OK",
                  content: {
                    "application/json": {
                      example: { status: "healthy" }
                    }
                  }
                }
              }
            }
          }
        }
      }),
      "utf-8"
    );

    const importOut = execFileSync(
      process.execPath,
      [cliPath, "import-openapi", openApiFile, "--file", fixtureFile],
      { encoding: "utf-8" }
    );
    expect(importOut).toContain("Imported 1 fixture(s)");
    expect(new FixtureStore(fixtureFile).count()).toBe(3);

    const inspectOut = execFileSync(process.execPath, [cliPath, "inspect", fixtureFile], {
      encoding: "utf-8"
    });
    expect(inspectOut).toContain("[seeded]");
    expect(inspectOut).toContain("[scenario: empty]");
  });
});
