# CI/CD Integration Examples

Production-ready CI/CD templates for running deterministic, offline Vitest and Playwright test suites powered by **Mock & Replay Harness v4.1.2**.

## Why Mock & Replay Harness in CI/CD?

- **Zero Live Backend Dependencies**: Run full unit, integration, and E2E suites without staging databases, third-party APIs, or flaky staging environments.
- **Automatic CI Strict Mode**: When `CI=true` (or `GITHUB_ACTIONS`, `GITLAB_CI`, `CIRCLECI`, `TF_BUILD`, etc.), `mock-replay-harness/vitest` and `mock-replay-harness/playwright` automatically upgrade to `"strict"` mode, disallow accidental `"record"` runs, and open fixture stores read-only.
- **Parallel Worker Safety**: Per-test fixture path isolation (`resolveTestFixturePath`) and unique isolated session IDs (`createIsolatedSessionId`) prevent shared-state races across parallel Vitest threads and sharded Playwright workers.
- **Instant Real-Time Playback**: WebSocket and SSE recordings default to `timing: "instant"` in test harnesses, eliminating timing flakiness on constrained CI runners.

## Included Templates

| Platform       | Template File                                  | Highlights                                                     |
| -------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| GitHub Actions | [`github-actions.yml`](./github-actions.yml)   | Matrix Vitest unit/integration + sharded Playwright E2E jobs   |
| GitLab CI      | [`gitlab-ci.yml`](./gitlab-ci.yml)             | Parallel Vitest + Playwright offline stages with artifact logs |
| CircleCI       | [`circleci-config.yml`](./circleci-config.yml) | Parallel test containers with `MOCK_REPLAY_MODE=strict`        |
| Azure DevOps   | [`azure-pipelines.yml`](./azure-pipelines.yml) | Strict offline Vitest + Playwright pipeline                    |

## Recommended Environment Variables for CI

```bash
CI=true
MOCK_REPLAY_MODE=strict
MOCK_REPLAY_SPEED=instant
```

## Validating Fixtures Before Running Tests

Add a fast fixture validation step in CI to catch malformed JSON or schema drift immediately:

```bash
npx mock-replay-harness validate fixtures/mock-replay-session.json
```
