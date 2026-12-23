# React + Vite + Chaos & DevTools Studio Example

Practical React + Vite integration showing how frontend teams combine `mockReplay()`, the browser DevTools bridge (`devtools: true`), the **Mock & Replay Harness** Chrome Extension, and **DevTools Studio** to test error states, Slow 3G loading spinners, and live API response overrides without modifying backend code or recording files.

## Files

- [`vite.config.js`](./vite.config.js) — Enables `mockReplay({ mode: "auto", fixturesDir: "./fixtures", devtools: true })`
- [`src/main.js`](./src/main.js) — Optional standalone browser harness setup (`installHarness({ devtools: true, chaos: ... })`)
- [`src/App.jsx`](./src/App.jsx) — React Checkout UI handling loading, HTTP 503 retry banners, malformed payload fallbacks, and live overridden prices

## Workflow

1. Start your Vite app (`npm run dev`).
2. Load the unpacked Chrome Extension from `dist/chrome-extension/` (or `extensions/chrome/`).
3. Open Chrome DevTools -> **Mock Replay Harness** panel (or visit `/__mock_replay/devtools` in your Vite dev server, or launch standalone Studio with `npx mock-replay-harness studio`).
4. Edit `/api/checkout` response live in **Live Response Editor**, create a `503` outage in **Chaos Scenario Manager**, switch **Network Simulator** to **Slow 3G**, click **Load Order**, and observe resilient UI error recovery.
