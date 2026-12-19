# Mock & Replay Harness v2.1.0 Release Notes

**Mock & Replay Harness v2.1.0** (`mock-replay-harness`) adds contract-first fixture seeding, OpenAPI import, named scenarios, and Next.js App Router server-side replay support.

## What's New in v2.1.0

1. **Contract-First Seeding & OpenAPI Import (`seed` & `import-openapi`)**:
   - Seed fixtures from sample JSON files or inline JSON before the backend endpoint exists:
     `npx mock-replay-harness seed GET /api/users --body ./samples/users.json`
   - Import OpenAPI 3.x / Swagger 2.0 JSON specs with `npx mock-replay-harness import-openapi ./openapi.json` (zero external dependencies, `$ref` resolution, and schema synthesis).
   - Seeded fixtures (`seeded: true`) are automatically replaced by real responses once you run in `record` mode.
2. **Named Scenarios (`default`, `empty`, `error`, ...)**:
   - Store multiple named scenarios for the same endpoint and switch at runtime via `setScenario()`, `stateful.scenario`, or `stateful.scenarioHeader`.
3. **Next.js App Router Server-Side Replay (`mock-replay-harness/server`)**:
   - Added `installServerHarness()` for intercepting server-side `fetch()` in Next.js Server Components, Server Actions, and Route Handlers via `instrumentation.js`, backed by `FixtureStore`.
   - Added a complete example in [`examples/nextjs-app-router/`](./examples/nextjs-app-router/README.md).

## Install

```bash
npm install -D mock-replay-harness@2.1.0
```
