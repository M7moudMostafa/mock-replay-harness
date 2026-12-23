import { installHarness } from "mock-replay-harness/browser";

/**
 * Optional explicit browser setup for React apps not using the Vite plugin.
 * Automatically exposes the origin-validated DevTools bridge for the Chrome Extension.
 */
export function startBrowserMockHarness(recordedFixtures = []) {
  return installHarness({
    mode: "replay",
    include: ["/api"],
    fixtures: recordedFixtures,
    chaos: {
      enabled: false,
      seed: "react-local-dev"
    },
    devtools: {
      enabled: true,
      allowPersistentSaves: false
    }
  });
}
