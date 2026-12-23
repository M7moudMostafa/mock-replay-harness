# AI Agent Instructions (`AGENTS.md`)

This document provides repository-specific engineering rules, architectural boundaries, and verification workflows for AI coding agents working on **Mock & Replay Harness** (`mock-replay-harness`).

---

## 1. Project Overview & Architecture

**Mock & Replay Harness** is a deterministic, strict TypeScript, zero-runtime-dependency recording and replay library for offline frontend development and automated testing. It supports:

- **HTTP Protocols**: REST (`fetch` and `XMLHttpRequest`), JSON-RPC 2.0 (single, notifications, errors, batches), and GraphQL (queries, mutations, anonymous ops, batches, GET, `application/graphql`, persisted queries), plus custom protocol matchers.
- **Real-Time Streams**: `WebSocket` (text and base64-encoded binary frames, optional `syncOutgoing`) and Server-Sent Events (`EventSource` named/unnamed events, `lastEventId`, reconnect sequences) via a deterministic `RealtimeScheduler`.
- **Integrations**: Browser harness (`mock-replay-harness/browser`), Standalone DevTools Studio (`mock-replay-harness/devtools`), Manifest V3 Chrome Extension (`extensions/chrome/` -> `dist/chrome-extension/`), Vitest testing integration (`mock-replay-harness/vitest`), Playwright E2E integration (`mock-replay-harness/playwright`), Vite dev-server plugin (`mock-replay-harness/vite`), Node.js / Next.js SSR server harness (`mock-replay-harness/server`), standalone core engine (`mock-replay-harness/core`), and the `mock-replay-harness` CLI.

### Non-Negotiable Architectural Invariants

1. **Zero Runtime Dependencies**: `package.json` must have zero entries in `"dependencies"`. Every library capability must use standard ECMAScript, Web APIs, or (for Node-only entry points) `node:*` built-ins. Verified by `scripts/verify-package.mjs`.
2. **Strict Browser-Safe Boundary**: Every module under `src/` **except** `src/cli.ts`, `src/core/store.ts`, `src/devtools/server.ts`, `src/devtools/index.ts`, `src/server/index.ts`, `src/server/node-http.ts`, `src/server/node-realtime.ts`, `src/testing/isolation.ts`, `src/testing/index.ts`, `src/vitest/index.ts`, `src/playwright/index.ts`, `src/vite/index.ts`, `src/index.ts`, and `src/core/index.ts` must remain 100% browser-safe and must **never** import `node:*` built-in modules. Enforced by ESLint (`no-restricted-imports`) and verified by bundling `dist/esm/browser/index.js` with `esbuild --platform=browser`.
3. **100% Test Coverage Without Exceptions**: `vitest.config.ts` enforces **100% Statements, 100% Branches, 100% Functions, and 100% Lines** across all files in `src/**/*.ts`. Coverage-ignore pragmas (`v8 ignore`, `c8 ignore`, `istanbul ignore`) are forbidden by ESLint.
4. **Dual ESM & CommonJS Parity**: All 8 public entry points (`.`, `./core`, `./browser`, `./server`, `./vite`, `./vitest`, `./playwright`, `./devtools`) plus the CLI must emit matching ESM (`dist/esm/`) and CommonJS (`dist/cjs/`) builds with `.d.ts`, `.d.ts.map`, and `.js.map` files. Exported keys in ESM and CJS must remain identical (`tests/package-exports.test.ts`).
5. **No Global Mutable State Leaks**: Every interceptor (`installFetchHarness`, `installXHRHarness`, `installWebSocketHarness`, `installSSEHarness`, `installHarness`, `installServerHarness`) must cleanly restore native globals and cancel all active timers upon `uninstall()`.

---

## 2. Repository Structure

```text
.
├── .github/
│   ├── DISCUSSION_TEMPLATE/   # GitHub Discussions category forms
│   ├── ISSUE_TEMPLATE/        # Bug, feature, docs, task forms + config.yml
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── workflows/
│       ├── ci.yml                     # Quality gate, Node 18–24 matrix, Vite 4–6 matrix
│       └── publish-github-package.yml # Automated GitHub Packages publishing
├── .husky/                    # Git hooks (pre-commit, commit-msg, pre-push)
├── demo/                      # Standalone interactive Vite + Node demo app
├── docs/                      # Dedicated guides (Chaos Engine, DevTools Studio, Chrome Extension, Security)
├── examples/                  # Automated, test-verified usage examples & CI templates
│   ├── chaos-engineering/
│   ├── ci-cd/
│   ├── custom-matchers/
│   ├── devtools-studio/
│   ├── multi-protocol-and-realtime/
│   ├── nextjs-app-router/
│   ├── playwright-e2e/
│   ├── react-app/
│   └── vitest-testing/
├── extensions/
│   └── chrome/                # Manifest V3 Chrome Extension (copied to dist/chrome-extension/ on build)
├── scripts/
│   ├── build.mjs              # Dual ESM (tsc) + CJS (esbuild) + Chrome Extension build pipeline
│   ├── test-vite-compat.mjs   # Standalone Vite 4/5/6 compatibility smoke test
│   └── verify-package.mjs     # Exports, browser bundle, Chrome Extension, CLI, and tarball validator
├── src/
│   ├── index.ts               # Main package barrel
│   ├── cli.ts                 # Node CLI (`init`, `inspect`, `stats`, `validate`, `clear`, `seed`, `import-openapi`, `studio`)
│   ├── browser/               # Browser-safe interceptors (fetch, xhr, websocket, sse, events, devtools bridge)
│   ├── core/                  # Core engine, config, matcher, normalize, sanitizer, scrubber, seeder, session, shared, store, strict, logger, types
│   │   ├── chaos/             # SeededRandom, network profiles, malformed mutations, ChaosEngine
│   │   ├── devtools/          # Diff comparator, LiveOverrideStore, ActivityMonitor, v1 protocol controller
│   │   ├── protocols/         # REST, JSON-RPC 2.0, GraphQL matchers + protocol registry
│   │   └── realtime/          # Binary codec, RealtimeScheduler, RealtimeSessionManager, SSE parser
│   ├── devtools/              # Standalone DevTools Studio HTTP+SSE server & strict-CSP UI renderer
│   ├── playwright/            # Playwright E2E integration (`attachPlaywrightHarness`, `createPlaywrightFixture`)
│   ├── server/                # Node.js / Next.js SSR harness, `node:http`/`node:https` & pure-Node real-time
│   ├── testing/               # Reusable assertions, Vitest matchers, CI detection & parallel isolation
│   ├── vite/                  # Vite plugin (`mockReplay`, `mockReplayVitePlugin`, `mockReplayHarness`)
│   └── vitest/                # Vitest integration (`createVitestHarness`, `setupMockReplay`, `withMockReplay`, `createVitestFixture`)
├── tests/                     # Vitest unit, integration, E2E, CLI, and export tests
├── commitlint.config.js       # Conventional Commits enforcement
├── eslint.config.js           # ESLint v9 flat config (TypeScript-aware + Prettier)
├── package.json               # Package metadata, exports, scripts, lint-staged
├── tsconfig.json              # Strict TS config for type-checking src/ and tests/
├── tsconfig.build.json        # Production ESM + .d.ts compiler config
└── vitest.config.ts           # Vitest + V8 100% coverage threshold config
```

---

## 3. Technology Stack

- **Runtime**: Node.js `>=18.0.0` (CI-verified on 18, 20, 22, 24); modern browsers for `mock-replay-harness/browser`.
- **Language**: TypeScript 5 (`target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, `strict: true`).
- **Build**: `tsc` (`dist/esm/` + `.d.ts` + maps) + `esbuild` (`dist/cjs/` + maps).
- **Testing**: Vitest 3, `@vitest/coverage-v8`, `happy-dom`, local Node `http`/`net` RFC 6455 WS & SSE test servers (`tests/helpers/realtime-servers.ts`).
- **Code Quality**: ESLint 9 (flat config + `typescript-eslint` + `eslint-config-prettier`), Prettier 3, EditorConfig, Husky 9, `lint-staged`, Commitlint.
- **Optional Peer Dependency**: `vite >=4.0.0` (CI-verified on Vite 4, 5, 6).

---

## 4. Development Setup

```bash
npm ci
npm run build
npm run validate
```

Useful day-to-day commands:

- `npm run dev` — Watch-compile ESM declarations and JavaScript (`tsc -p tsconfig.build.json --watch`).
- `npm run test:watch` — Run Vitest in interactive watch mode.
- `npm run test:unit` — Run fast unit tests (no local TCP servers).
- `npm run test:integration` — Run local HTTP/Vite/WebSocket/SSE integration and E2E tests.
- `npm run test:coverage` — Run full test suite with 100% coverage enforcement.
- `npm run test:vite-compat` — Run standalone Vite plugin smoke test against `dist/esm/`.
- `npm run format` / `npm run format:check` — Format or verify formatting with Prettier.
- `npm run lint` / `npm run lint:fix` — Lint or auto-fix with ESLint.
- `npm run typecheck` — Run strict `tsc --noEmit`.
- `npm run build:check` — Verify dual ESM/CJS exports, browser bundle (0 Node built-ins), CLI, and `npm pack` contents.
- `npm run validate` — Run the full quality gate (`format:check`, `lint`, `typecheck`, `build`, `build:check`, `test:coverage`).

---

## 5. Coding Conventions & TypeScript Standards

- **Strict Compiler Options**: Code must pass `tsc --noEmit` with `strict`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, and `isolatedModules`.
- **ESM Relative Imports**: Always include explicit `.js` extensions on relative imports in `.ts` files (e.g., `import { isPlainObject } from "./shared.js";`) to satisfy `NodeNext` resolution.
- **Type-Only Imports**: Use `import type` or inline `type` specifiers for type-only imports (`@typescript-eslint/consistent-type-imports`).
- **No Unsafe Type Bypasses**:
  - Never introduce `any` in `src/` (use `unknown` + narrowing or explicit interfaces/generics).
  - Never use `@ts-ignore` or `@ts-nocheck`.
  - Never add `v8 ignore`, `c8 ignore`, or `istanbul ignore` comments.
- **Custom Error Classes**: Every error class in `src/core/types.ts` must extend `Error`, call `Object.setPrototypeOf(this, new.target.prototype)`, set `this.name`, and expose a stable `readonly code` property.
- **Logging**: Do not call `console.log()` in library source files; use the structured `Logger` (`src/core/logger.ts`). Only `src/cli.ts` and `src/core/logger.ts` may write directly to `console.log`.
- **Shared Helpers**: Reuse `src/core/shared.ts` (`cloneDeep`, `isPlainObject`, `parseJsonPath`, `parseStructuredBody`, `compileRegexRules`) and `src/browser/events.ts` (`CompatEventRegistry`, `getGlobalTarget`) instead of reimplementing utilities.

---

## 6. Naming Conventions

- **Source & Test Files**: Lowercase `kebab-case` (e.g., `sse-parser.ts`, `fetch-interceptor.test.ts`).
- **Types, Interfaces & Classes**: `PascalCase` (`MockReplayEngine`, `FixtureEntry`, `RealtimeSessionRecord`).
- **Functions, Methods & Variables**: `camelCase` (`createRequestMatcher`, `installWebSocketHarness`).
- **Module Constants**: `UPPER_SNAKE_CASE` (`VALID_MODES`, `DEFAULT_SENSITIVE_HEADERS`, `REDACTED_PLACEHOLDER`).
- **Error Classes**: `MockReplay<Domain>Error` (`MockReplayConfigError`, `MockReplayMissError`, `MockReplaySequenceExhaustedError`, `MockReplayFixtureError`).
- **Type Guards**: `is<TypeName>` (`isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`).
- **Public Exports**: When adding a public symbol, export it consistently from its module, its layer barrel (`src/core/index.ts`, `src/browser/index.ts`, etc.), and `src/index.ts` (keeping browser-safe vs Node-only separation intact).

---

## 7. Formatting & Linting Requirements

- Formatting is owned by **Prettier** (`.prettierrc.json`, `.prettierignore`): 2-space indent, double quotes, semicolons, `trailingComma: "none"`, `printWidth: 100`, LF line endings.
- Editor defaults are defined in `.editorconfig` and aligned with Prettier.
- Linting is owned by **ESLint v9** (`eslint.config.js`) with TypeScript-aware rules (`typescript-eslint`) and `eslint-config-prettier` to prevent formatting conflicts.
- Do **not** disable ESLint rules globally to silence warnings or errors. Fix the root cause instead.

---

## 8. Testing Requirements

- Every source change in `src/` must include corresponding unit and/or integration tests in `tests/`.
- Global coverage thresholds are strictly **100%** for statements, branches, functions, and lines. Verify via `npm run test:coverage`.
- Always restore mocked globals (`globalThis.fetch`, `WebSocket`, `EventSource`, `XMLHttpRequest`), close local HTTP/TCP/Vite servers (including `server.httpServer?.closeAllConnections?.()`), cancel timers (`harness.uninstall()`), and delete temporary directories in `afterEach` / `finally` blocks.
- Keep `tests/package-exports.test.ts` and `tests/examples.test.ts` passing after building `dist/`.
- Remember that tests invoking `dist/esm/cli.js` or `dist/esm/index.js` require running `npm run build` first after modifying `src/`.

---

## 9. Build & Release Workflows

1. Run `npm run build` to compile `dist/esm/` (`tsc`) and `dist/cjs/` (`esbuild` + mirrored declarations + `package.json` format markers).
2. Run `npm run build:check` (`scripts/verify-package.mjs`) to verify zero runtime deps, dual ESM/CJS exports, `.d.ts`/`.map` files, browser bundle (`esbuild --platform=browser`), CLI binary version output, and `npm pack --dry-run` file allowlist.
3. For version updates, synchronize:
   - `package.json` and `package-lock.json`
   - `CHANGELOG.md` (Keep a Changelog format)
   - `RELEASE_NOTES.md`
   - `MIGRATION.md` (if applicable)
   - `README.md` (version references, badges, docs)
4. **Never** run `npm publish`, create release tags, or `git push` without explicit authorization from the user.

---

## 10. Documentation Standards

- Keep `README.md`, `CHANGELOG.md`, `RELEASE_NOTES.md`, `MIGRATION.md`, `CONTRIBUTING.md`, and `examples/*/README.md` formatted with Prettier.
- Document every new public API, configuration option, environment variable, error class, or CLI flag in `README.md` with accurate examples that match the real implementation.
- Never invent APIs, flags, or behavior in documentation that do not exist in `src/`.
- Verify all internal relative Markdown links before finishing a documentation change.

---

## 11. Backward Compatibility Rules

- Preserve full compatibility with existing `schemaVersion: 1` fixture files from v1.x, v2.x, v3.x, and v4.x.
- Preserve v1 top-level engine options (`ignoreFields`, `ignoreQueryParams`, `matchHeaders`, `redactKeys`) and legacy properties on `MockReplayEngine`.
- Preserve Vite plugin aliases (`mockReplayVitePlugin`, `mockReplayHarness`) and their default `"replay"` mode (while `mockReplay` defaults to `"auto"`).
- Avoid breaking changes in minor or patch releases; document any migration considerations in `MIGRATION.md`.

---

## 12. Security Requirements

- **Automatic Secret Sanitization**: `src/core/sanitizer.ts` must always redact sensitive headers, fields, query params, JWT/Bearer/Basic tokens, and custom patterns before saving fixtures or real-time sessions to disk — while never mutating live outgoing requests or live responses returned to application code.
- **HTML Injection Safety**: Keep `escapeJsonForHtmlScript` in `src/vite/index.ts` escaping `</` sequences inside injected `<script>` tags.
- **Atomic Persistence**: Preserve unique temporary-file write + atomic rename in `FixtureStore` so concurrent writes never corrupt fixture files.
- **No Leaked Secrets**: Never commit API keys, tokens, credentials, `.env` files, or unredacted real backend recordings.

---

## 13. Git & Commit Conventions

- Follow [Conventional Commits](https://www.conventionalcommits.org/): `<type>[optional scope]: <description>` (e.g., `feat(graphql): support persisted query extensions`, `fix(xhr): halt replay on synchronous abort`).
- Allowed commit types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- Automated Husky hooks enforce:
  - `pre-commit`: `lint-staged` (ESLint + Prettier on staged files only).
  - `commit-msg`: `commitlint` (Conventional Commits validation).
  - `pre-push`: typecheck, lint, format check, build, and test suite.

---

## 14. Strict Directives for AI Coding Agents

When working in this repository, you **must** follow these rules without exception:

1. **Always inspect existing implementations before modifying them.** Read the target module, its callers, its types (`src/core/types.ts`), and its tests before planning or applying edits.
2. **Never introduce unnecessary abstractions or dependencies.** Do not add runtime dependencies to `package.json`, and do not add devDependencies or helper layers unless they solve a concrete, verified requirement.
3. **Never leave incomplete implementations or placeholder code.** No `TODO` stubs, mocked-out production logic, skipped tests, or half-wired configuration files.
4. **Never claim tests, builds, or checks pass without executing them.** Always run the relevant commands after your final edit and report exact observed results.
5. **Always update tests when functionality changes.** Maintain 100% coverage across statements, branches, functions, and lines without coverage-ignore directives.
6. **Always update documentation when public APIs change.** Synchronize `README.md`, TypeScript types/JSDoc, `CHANGELOG.md`, and runnable examples when behavior or public contracts change.
7. **Respect existing architectural decisions.** Preserve zero runtime dependencies, browser-safe module boundaries, dual ESM/CJS output, atomic store writes, and v1–v4 backward compatibility.
8. **Keep changes focused, clean, and production-ready.** Avoid unrelated refactors, verify `git status` / `git diff`, and run `npm run validate` before concluding.
