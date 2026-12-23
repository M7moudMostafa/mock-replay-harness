# Chrome Extension Guide (Manifest V3)

The **Mock & Replay Harness DevTools** Chrome Extension provides native browser integration and a dedicated **`Mock Replay Harness`** panel inside Chrome Developer Tools.

It acts strictly as a lightweight visual integration layer — the core `mock-replay-harness` library inside your app remains responsible for interception, recording, replay, sanitization, and Chaos simulation.

---

## Installation (Unpacked Developer Build)

1. Build the repository (or use the packaged extension in `node_modules/mock-replay-harness/dist/chrome-extension`):
   ```bash
   npm run build
   ```
2. Open `chrome://extensions/` in Google Chrome.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select `dist/chrome-extension/` (or `extensions/chrome/`).

---

## Connecting Your Application

Enable the origin-scoped browser DevTools bridge in your app:

```ts
// Browser harness
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures,
  devtools: true
});
```

Or attach directly to an existing `MockReplayEngine`:

```ts
import { installDevToolsBridge } from "mock-replay-harness/browser";

const bridge = installDevToolsBridge(engine);
// Clean up on teardown:
bridge.uninstall();
```

If you use the Vite plugin, pass `devtools: true` to `mockReplay({ devtools: true })` and the browser client automatically installs the bridge.

---

## Capabilities

### Extension Popup

- Automatically detects apps running `mock-replay-harness` on the active localhost tab.
- Displays connection status, application name, active tab URL, operating mode switcher, quick network profile selector (`online`, `fast-4g`, `regular-4g`, `3g`, `slow-3g`, `offline`), Chaos Engine master switch, and one-click scenario enable/disable toggles.
- Includes **Open DevTools Studio** (restricted to `localhost` / `127.0.0.1` URLs for security) and automatic connection recovery.

### Chrome DevTools Panel (`Mock Replay Harness`)

Open Chrome DevTools (`F12` / `Cmd+Opt+I`) and select the **`Mock Replay Harness`** tab to access all 8 synchronized visual views directly alongside the inspected page:

- **Dashboard**, **Recordings Explorer**, **Request / Response Inspector**, **Live Response Editor**, **Chaos Scenario Manager**, **Network Simulator**, **Request Comparator**, and **Activity Monitor**.

---

## Lifecycle & Resilience

- **MV3 Service Worker Suspension**: Per-tab detected status is persisted in `chrome.storage.session` so cold service-worker restarts recover seamlessly.
- **Disconnection Isolation**: Closing DevTools, reloading the extension, or navigating tabs never interrupts or mutates the core harness running inside your application.
