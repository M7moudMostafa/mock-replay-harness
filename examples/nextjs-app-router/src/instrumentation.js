export async function register() {
  // Run only in the Node.js server runtime (skip Edge runtime)
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const mode = process.env.MOCK_REPLAY_MODE;
  if (!mode || mode === "passthrough") {
    return;
  }

  // Prevent duplicate installation during Next.js dev HMR reloads
  if (globalThis.__NEXT_MOCK_REPLAY_HARNESS__) {
    return;
  }

  const { installServerHarness } = await import("mock-replay-harness/server");

  globalThis.__NEXT_MOCK_REPLAY_HARNESS__ = installServerHarness({
    mode,
    scenario: process.env.MOCK_REPLAY_SCENARIO || "default",
    fixtureFile: "./fixtures/session.json",
    include: ["https://api.example.com"],
    matching: {
      ignoreQueryParams: ["_t", "timestamp"],
      ignoreHeaders: ["x-request-id"]
    }
  });
}
