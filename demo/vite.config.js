import { defineConfig } from "vite";
import { mockReplayVitePlugin } from "mock-replay-harness/vite";

export default defineConfig({
  plugins: [
    mockReplayVitePlugin({
      mode: process.env.MOCK_REPLAY_MODE || "replay",
      fixtureFile: "fixtures/demo-session.json",
      include: ["/api"],
      ignoreFields: ["timestamp", "_t"],
      ignoreQueryParams: ["_t", "timestamp"]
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
