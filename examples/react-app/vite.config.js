import { mockReplay } from "mock-replay-harness/vite";

export default {
  plugins: [
    mockReplay({
      mode: process.env.MOCK_REPLAY_MODE || "auto",
      fixturesDir: "./fixtures",
      include: ["/api"],
      devtools: {
        enabled: true,
        allowPersistentSaves: false
      }
    })
  ]
};
