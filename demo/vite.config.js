import { defineConfig } from "vite";
import { mockReplayVitePlugin } from "mock-replay-harness/vite";

export default defineConfig({
  plugins: [
    mockReplayVitePlugin({
      mode: process.env.MOCK_REPLAY_MODE || "replay",
      fixtureFile: "fixtures/demo-session.json",
      include: ["/api"],
      matching: {
        ignoreQueryParams: ["_t", "timestamp", "nonce"],
        ignoreHeaders: ["x-request-id"],
        ignoreBodyFields: ["timestamp", "requestId"],
        ignorePaths: ["$.metadata.generatedAt"],
        ignoreUuids: true,
        ignoreNonces: true
      },
      sequencing: {
        enabled: true,
        onExhausted: "repeat-last"
      },
      stateful: {
        enabled: true,
        isolateSessions: true,
        recordHistory: true
      },
      sanitization: {
        enabled: true,
        fields: ["ssn"],
        replacement: "[REDACTED]"
      }
    })
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4100",
        changeOrigin: true
      }
    }
  }
});
