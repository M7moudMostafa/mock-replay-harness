import { installFetchHarness } from "../browser/fetch.js";
import { MockReplayEngine } from "../core/engine.js";
import { FixtureStore } from "../core/store.js";

/**
 * Installs a Node.js server-side fetch harness backed by FixtureStore.
 * Ideal for Next.js App Router (`instrumentation.js`), SSR, and Node integration tests.
 */
export function installServerHarness(options = {}) {
  const { fixtureFile, onRecord: userOnRecord, ...engineOptions } = options;
  const store = fixtureFile ? new FixtureStore(fixtureFile) : null;

  const initialFixtures =
    engineOptions.fixtures !== undefined
      ? engineOptions.fixtures
      : store
        ? store.entries
        : [];

  const engine = new MockReplayEngine({
    ...engineOptions,
    fixtures: initialFixtures,
    onRecord: async (entry) => {
      if (store) {
        store.save(entry);
      }
      if (userOnRecord) {
        await userOnRecord(entry);
      }
    }
  });

  const uninstallFetch = installFetchHarness(engine);
  let uninstalled = false;

  return {
    engine,
    store,
    uninstall() {
      if (uninstalled) return;
      uninstalled = true;
      uninstallFetch();
    },
    reloadFixtures() {
      if (!store) return [];
      const entries = store.reload();
      engine.clearFixtures();
      engine.loadFixtures(entries);
      return entries;
    },
    getMode: () => engine.getMode(),
    setMode: (mode) => engine.setMode(mode),
    getScenario: () => engine.getScenario(),
    setScenario: (scenario) => engine.setScenario(scenario),
    listScenarios: () => engine.listScenarios(),
    getFixtures: (opts) => engine.getFixtures(opts),
    getStats: () => engine.getStats(),
    resetStats: () => engine.resetStats(),
    createSession: (sessionId, opts) => engine.createSession(sessionId, opts),
    getSession: (sessionId) => engine.getSession(sessionId),
    getActiveSession: () => engine.getActiveSession(),
    getActiveSessionId: () => engine.getActiveSessionId(),
    setActiveSession: (sessionId) => engine.setActiveSession(sessionId),
    resetSession: (sessionId) => engine.resetSession(sessionId),
    resetSequence: (signature, sessionId) => engine.resetSequence(signature, sessionId),
    getSessionHistory: (sessionId) => engine.getSessionHistory(sessionId)
  };
}
