# Mock & Replay Harness v4.1.0 Release Notes

**Mock & Replay Harness v4.1.0** (`mock-replay-harness`) migrates the entire library to strict **TypeScript**, ships **dual ESM + CommonJS** compiled outputs with bundled `.d.ts` declarations and source maps, improves internal architecture and matching performance, and enforces **100% test coverage** across every source file while preserving full backward compatibility.

## What's New in v4.1.0

1. **Complete Strict TypeScript Migration**:
   - All 32 source modules and 28 test suites migrated to strict TypeScript (`strict: true`, zero `@ts-ignore`, zero `@ts-nocheck`, zero runtime dependencies).
   - Generated `.d.ts` declaration files, `.d.ts.map` declaration maps, and `.js.map` source maps distributed for every entry point.
   - Generic APIs (`FixtureEntry<TReq, TRes>`, `MatchResult<TResBody>`, `engine.findMatch<TResBody>()`) and exported runtime type guards (`isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`).
2. **Dual ESM & CommonJS Package Distribution**:
   - Compiled `dist/esm/` (`"type": "module"`) and `dist/cjs/` (`"type": "commonjs"`) builds with conditional `package.json` `exports` across `.`, `./core`, `./browser`, `./vite`, and `./server`.
   - Zero TypeScript compiler requirement for end users and a verified browser-safe bundle (`mock-replay-harness/browser`) with zero Node.js built-ins.
3. **Architecture, Performance & Reliability Improvements**:
   - Consolidated shared utilities (`src/core/shared.ts`) and browser event handling (`src/browser/events.ts`) to eliminate duplication.
   - Pre-compiled regex and JSON-path matching rules once in `resolveMatchingOptions()` and eliminated duplicate request sanitization on the hot matching/recording path.
   - Added `hasFixture()`, `exportFixtures()`, `scenario` filtering in `getFixtures()` / `getFixtureSequence()` / `FixtureStore.remove()`, deterministic sorted `fixturesDir` loading, and reliable `Object.setPrototypeOf` error subclassing.
   - Tightened validation (`assertMatchingRules`, `FixtureStore` file path validation), fixed XHR synchronous abort in `loadstart`, and hardened JSON-RPC non-RPC fallback diagnostics.
4. **100% Test Coverage Across Every Source File**:
   - **28 test files / 145 tests** covering unit, integration, multi-protocol E2E, real local WebSocket/SSE servers, Vite plugin middleware, CLI workflows, dual ESM/CJS consumption, external strict TS `.d.ts` compilation, and v1–v4 backward compatibility.
   - Enforced **100% Statements, 100% Branches, 100% Functions, 100% Lines** via `@vitest/coverage-v8` with zero source file exclusions.

## Full Backward Compatibility

All v1.x, v2.x, v3.x, and v4.0.x fixture files (`schemaVersion: 1`), public APIs, CLI commands, and Vite plugin configurations remain backward compatible. See [`MIGRATION.md`](./MIGRATION.md) for details.

## Install

```bash
npm install -D mock-replay-harness@4.1.0
```
