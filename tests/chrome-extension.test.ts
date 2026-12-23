import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDevToolsBridge } from "../src/browser/devtools.js";
import { DEVTOOLS_CHANNEL, DEVTOOLS_PROTOCOL_VERSION } from "../src/core/devtools/protocol.js";
import { MockReplayEngine } from "../src/core/engine.js";
import type { FixtureEntry } from "../src/core/types.js";

const EXT_DIR = path.resolve(process.cwd(), "extensions/chrome");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeFixture(url: string, body: unknown): FixtureEntry {
  return {
    signature: `GET::${url}::null`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    request: { method: "GET", url, headers: { authorization: "Bearer ext-secret" }, body: null },
    response: {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body,
      contentType: "application/json"
    }
  };
}

interface MockPort {
  name: string;
  posted: unknown[];
  messageListeners: Array<(msg: unknown) => void>;
  disconnectListeners: Array<() => void>;
  onMessage: { addListener: (fn: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  postMessage: (msg: unknown) => void;
  disconnect: () => void;
}

function createPortPair(name: string): { client: MockPort; host: MockPort } {
  const makeSide = (): MockPort => {
    const side: MockPort = {
      name,
      posted: [],
      messageListeners: [],
      disconnectListeners: [],
      onMessage: { addListener: (fn) => side.messageListeners.push(fn) },
      onDisconnect: { addListener: (fn) => side.disconnectListeners.push(fn) },
      postMessage: () => {},
      disconnect: () => {}
    };
    return side;
  };
  const client = makeSide();
  const host = makeSide();
  client.postMessage = (msg) => {
    client.posted.push(msg);
    for (const fn of host.messageListeners) fn(msg);
  };
  host.postMessage = (msg) => {
    host.posted.push(msg);
    for (const fn of client.messageListeners) fn(msg);
  };
  client.disconnect = () => {
    for (const fn of host.disconnectListeners) fn();
  };
  host.disconnect = () => {
    for (const fn of client.disconnectListeners) fn();
  };
  return { client, host };
}

describe("Chrome Extension (Manifest V3) — Security, Service Worker, Content Bridge, Popup & DevTools Panel", () => {
  it("validates Manifest V3 structure, least-privilege permissions, icons, and XSS/eval safety", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf-8")
    ) as Record<string, unknown>;

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe("4.2.0");
    expect(manifest.permissions).toEqual(["activeTab", "storage"]);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.devtools_page).toBe("devtools.html");
    expect((manifest.background as { service_worker: string }).service_worker).toBe(
      "background.js"
    );

    const csp = (manifest.content_security_policy as { extension_pages: string }).extension_pages;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");

    // Content script matches strictly scoped to local dev hosts (never <all_urls>)
    const matches = (manifest.content_scripts as Array<{ matches: string[] }>)[0].matches;
    expect(matches.length).toBeGreaterThan(0);
    for (const pattern of matches) {
      expect(pattern).not.toBe("<all_urls>");
      expect(pattern).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)\/\*$/);
    }

    // Valid PNG icons
    for (const size of [16, 32, 48, 128]) {
      const buf = fs.readFileSync(path.join(EXT_DIR, "icons", `icon-${size}.png`));
      expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    }

    // Static security audit across all extension JS files
    for (const jsFile of ["background.js", "content.js", "popup.js", "devtools.js", "panel.js"]) {
      const src = fs.readFileSync(path.join(EXT_DIR, jsFile), "utf-8");
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\.outerHTML\s*=/);
      expect(src).not.toMatch(/document\.write\s*\(/);
    }
  });

  it("registers the Chrome DevTools panel named 'Mock Replay Harness'", () => {
    const createSpy = vi.fn();
    const ctx = vm.createContext({
      chrome: {
        devtools: {
          panels: { create: createSpy }
        }
      }
    });
    vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "devtools.js"), "utf-8"), ctx);
    expect(createSpy).toHaveBeenCalledWith(
      "Mock Replay Harness",
      "icons/icon-32.png",
      "panel.html"
    );
  });

  it("runs MV3 service worker with message validation, chrome.storage.session suspension recovery & tab lifecycle", async () => {
    const sessionStore: Record<string, unknown> = {};
    const connectListeners: Array<(p: MockPort) => void> = [];
    const runtimeMessageListeners: Array<
      (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean
    > = [];
    const tabRemovedListeners: Array<(tabId: number) => void> = [];
    const tabUpdatedListeners: Array<(tabId: number, info: { status?: string }) => void> = [];
    const badgeTexts: Array<{ tabId: number; text: string }> = [];

    let tabMessageHandler = (
      _tabId: number,
      request: { id: string; action: string },
      cb: (res: unknown) => void
    ) => {
      cb({
        channel: DEVTOOLS_CHANNEL,
        protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
        type: "response",
        id: request.id,
        ok: true,
        data: {
          mode: "replay",
          chaosStats: { enabled: true },
          appInfo: { name: "Inspected App" }
        }
      });
    };

    const makeBgContext = () => {
      const ctx = vm.createContext({
        console,
        setTimeout,
        clearTimeout,
        chrome: {
          storage: {
            session: {
              async set(obj: Record<string, unknown>) {
                Object.assign(sessionStore, obj);
              },
              async get(key: string) {
                return { [key]: sessionStore[key] };
              },
              async remove(key: string) {
                delete sessionStore[key];
              }
            }
          },
          action: {
            setBadgeText: (o: { tabId: number; text: string }) => badgeTexts.push(o),
            setBadgeBackgroundColor: () => {}
          },
          runtime: {
            lastError: null as { message: string } | null,
            onConnect: { addListener: (fn: (p: MockPort) => void) => connectListeners.push(fn) },
            onMessage: {
              addListener: (
                fn: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean
              ) => runtimeMessageListeners.push(fn)
            }
          },
          tabs: {
            sendMessage: (
              tabId: number,
              req: { id: string; action: string },
              cb: (r: unknown) => void
            ) => tabMessageHandler(tabId, req, cb),
            onRemoved: {
              addListener: (fn: (tabId: number) => void) => tabRemovedListeners.push(fn)
            },
            onUpdated: {
              addListener: (fn: (tabId: number, info: { status?: string }) => void) =>
                tabUpdatedListeners.push(fn)
            }
          }
        }
      });
      vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf-8"), ctx);
      return ctx;
    };

    const bg1 = makeBgContext();
    const hooks1 = bg1.__MRH_BG_TEST_HOOKS__;

    // Reject disallowed action & bad version
    const rejected = await hooks1.forwardRequestToTab(7, {
      channel: DEVTOOLS_CHANNEL,
      protocolVersion: 1,
      type: "request",
      id: "r1",
      action: "execArbitraryJs"
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.error.code).toBe("INVALID_REQUEST");

    // Valid getStatus persists status to chrome.storage.session & updates badge
    const okRes = await hooks1.forwardRequestToTab(7, {
      channel: DEVTOOLS_CHANNEL,
      protocolVersion: 1,
      type: "request",
      id: "r2",
      action: "getStatus"
    });
    expect(okRes.ok).toBe(true);
    expect(badgeTexts.some((b) => b.tabId === 7 && b.text === "CHS")).toBe(true);

    // Simulate MV3 Service Worker suspension & cold restart -> state recovers from chrome.storage.session!
    connectListeners.length = 0;
    const bg2 = makeBgContext();
    const hooks2 = bg2.__MRH_BG_TEST_HOOKS__;
    const recovered = await hooks2.getTabStatus(7);
    expect(recovered.detected).toBe(true);
    expect(recovered.status.appInfo.name).toBe("Inspected App");

    // Port connection + RPC + tab reload + tab removal
    const pair = createPortPair("mrh-panel");
    connectListeners[0](pair.host);
    const portMessages: unknown[] = [];
    pair.client.onMessage.addListener((m) => portMessages.push(m));
    pair.client.postMessage({ type: "init", tabId: 7 });
    await new Promise((r) => setTimeout(r, 10));
    expect(portMessages.some((m) => (m as { type: string }).type === "init-ack")).toBe(true);

    pair.client.postMessage({
      type: "rpc",
      tabId: 7,
      request: {
        channel: DEVTOOLS_CHANNEL,
        protocolVersion: 1,
        type: "request",
        id: "r3",
        action: "getStatus"
      }
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(portMessages.some((m) => (m as { type: string }).type === "rpc-response")).toBe(true);

    // Unreachable tab fails gracefully
    tabMessageHandler = (_tabId, _req, cb) => {
      bg2.chrome.runtime.lastError = { message: "Receiving end does not exist" };
      cb(undefined);
      bg2.chrome.runtime.lastError = null;
    };
    const unreachable = await hooks2.forwardRequestToTab(99, {
      channel: DEVTOOLS_CHANNEL,
      protocolVersion: 1,
      type: "request",
      id: "r4",
      action: "ping"
    });
    expect(unreachable.ok).toBe(false);
    expect(unreachable.error.code).toBe("HARNESS_UNREACHABLE");

    tabUpdatedListeners[tabUpdatedListeners.length - 1](7, { status: "loading" });
    expect(portMessages.some((m) => (m as { type: string }).type === "tab-reloading")).toBe(true);
    tabRemovedListeners[tabRemovedListeners.length - 1](7);
    expect(portMessages.some((m) => (m as { type: string }).type === "tab-closed")).toBe(true);
  });

  it("wires content.js, popup.js, and panel.js to a live installDevToolsBridge() harness", async () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("/api/profile", { id: 1, name: "Ada" })]
    });

    // Set up page window + installDevToolsBridge
    const pageListeners = new Map<string, Set<(ev: unknown) => void>>();
    const dispatchPageMessage = (data: unknown, origin = "http://localhost:3000") => {
      const ev = { source: globalThis, origin, data };
      for (const fn of Array.from(pageListeners.get("message") ?? [])) fn(ev);
    };

    const origAdd = globalThis.addEventListener;
    const origRemove = globalThis.removeEventListener;
    const origPost = (globalThis as unknown as { postMessage?: unknown }).postMessage;
    const origLoc = (globalThis as unknown as { location?: unknown }).location;
    const origDoc = (globalThis as unknown as { document?: unknown }).document;

    (globalThis as unknown as Record<string, unknown>).location = {
      origin: "http://localhost:3000",
      href: "http://localhost:3000/dashboard"
    };
    (globalThis as unknown as Record<string, unknown>).document = {
      title: "App Under Test",
      readyState: "complete",
      addEventListener: () => {}
    };
    (globalThis as unknown as Record<string, unknown>).addEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      if (!pageListeners.has(type)) pageListeners.set(type, new Set());
      pageListeners.get(type)!.add(fn);
    };
    (globalThis as unknown as Record<string, unknown>).removeEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      pageListeners.get(type)?.delete(fn);
    };
    (globalThis as unknown as Record<string, unknown>).postMessage = (
      msg: unknown,
      origin: string
    ) => {
      setTimeout(
        () => dispatchPageMessage(msg, origin === "*" ? "http://localhost:3000" : origin),
        0
      );
    };

    cleanups.push(() => {
      globalThis.addEventListener = origAdd;
      globalThis.removeEventListener = origRemove;
      (globalThis as unknown as Record<string, unknown>).postMessage = origPost;
      (globalThis as unknown as Record<string, unknown>).location = origLoc;
      (globalThis as unknown as Record<string, unknown>).document = origDoc;
    });

    const bridge = installDevToolsBridge(engine);
    cleanups.push(() => bridge.uninstall());

    // Wire content.js inside the same isolated page message bus
    let contentOnMessage:
      ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean) | null =
      null;
    const runtimePushedEvents: unknown[] = [];
    const contentCtx = vm.createContext({
      window: globalThis,
      document: (globalThis as unknown as { document: unknown }).document,
      setTimeout,
      clearTimeout,
      chrome: {
        runtime: {
          lastError: null,
          sendMessage: (m: unknown, cb?: () => void) => {
            runtimePushedEvents.push(m);
            cb?.();
          },
          onMessage: {
            addListener: (
              fn: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean
            ) => {
              contentOnMessage = fn;
            }
          }
        }
      }
    });
    vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf-8"), contentCtx);

    const callContent = (req: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        contentOnMessage!(req, {}, (res) => resolve(res as Record<string, unknown>));
      });

    // Wire popup.html + popup.js in happy-dom connected to content.js!
    const popupWin = new Window({ url: "chrome-extension://mrh/popup.html" });
    cleanups.push(() => popupWin.happyDOM.close());
    popupWin.document.write(fs.readFileSync(path.join(EXT_DIR, "popup.html"), "utf-8"));
    popupWin.document.close();

    const createdTabs: Array<{ url: string }> = [];
    const localStore: Record<string, unknown> = {};
    const popupChrome = {
      storage: {
        local: {
          get: (_k: string, cb: (d: Record<string, unknown>) => void) => cb(localStore),
          set: (obj: Record<string, unknown>) => Object.assign(localStore, obj)
        }
      },
      tabs: {
        query: (_q: unknown, cb: (tabs: Array<{ id: number; url: string }>) => void) =>
          cb([{ id: 1, url: "http://localhost:3000/dashboard" }]),
        create: (opts: { url: string }) => createdTabs.push(opts)
      },
      runtime: {
        connect: () => {
          const pair = createPortPair("mrh-popup");
          pair.host.onMessage.addListener((msg) => {
            const m = msg as { type: string; request?: Record<string, unknown> };
            if (m.type === "rpc" && m.request) {
              void callContent(m.request).then((response) => {
                pair.host.postMessage({ type: "rpc-response", response });
              });
            }
          });
          return pair.client;
        }
      }
    };
    (popupWin as unknown as { chrome: unknown }).chrome = popupChrome;
    popupWin.eval(fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf-8"));
    await new Promise((r) => setTimeout(r, 40));

    expect(popupWin.document.getElementById("conn-badge")?.textContent).toBe("Connected");
    expect(popupWin.document.getElementById("app-name")?.textContent).toBe("App Under Test");

    // Reject non-localhost Studio URL in popup for security
    (popupWin.document.getElementById("studio-url-input") as unknown as HTMLInputElement).value =
      "https://evil.example/phish";
    popupWin.document.getElementById("open-studio-btn")?.dispatchEvent(new popupWin.Event("click"));
    expect(createdTabs.length).toBe(0);
    expect(popupWin.document.getElementById("popup-error")?.textContent).toContain("localhost");

    // Accept localhost Studio URL
    (popupWin.document.getElementById("studio-url-input") as unknown as HTMLInputElement).value =
      "http://127.0.0.1:4310";
    popupWin.document.getElementById("open-studio-btn")?.dispatchEvent(new popupWin.Event("click"));
    expect(createdTabs[0].url).toBe("http://127.0.0.1:4310");

    // Switch network profile to slow-3g from popup -> updates real engine!
    const netSel = popupWin.document.getElementById("network-select");
    (netSel as unknown as HTMLSelectElement).value = "slow-3g";
    netSel?.dispatchEvent(new popupWin.Event("change"));
    await new Promise((r) => setTimeout(r, 40));
    expect(engine.getNetworkProfile().name).toBe("slow-3g");
    expect(engine.isChaosEnabled()).toBe(true);

    // Wire panel.html + panel.js in happy-dom connected to content.js!
    const panelWin = new Window({ url: "chrome-extension://mrh/panel.html" });
    cleanups.push(() => panelWin.happyDOM.close());
    panelWin.document.write(fs.readFileSync(path.join(EXT_DIR, "panel.html"), "utf-8"));
    panelWin.document.close();

    let panelHostPort: MockPort | null = null;
    (panelWin as unknown as { chrome: unknown }).chrome = {
      devtools: { inspectedWindow: { tabId: 1 } },
      runtime: {
        connect: () => {
          const pair = createPortPair("mrh-panel");
          panelHostPort = pair.host;
          pair.host.onMessage.addListener((msg) => {
            const m = msg as { type: string; request?: Record<string, unknown> };
            if (m.type === "rpc" && m.request) {
              void callContent(m.request).then((response) => {
                pair.host.postMessage({ type: "rpc-response", response });
              });
            }
          });
          return pair.client;
        }
      }
    };
    panelWin.eval(fs.readFileSync(path.join(EXT_DIR, "panel.js"), "utf-8"));
    await new Promise((r) => setTimeout(r, 50));

    expect(panelWin.document.getElementById("mrh-conn-badge")?.textContent).toBe("Connected");
    expect(panelWin.document.getElementById("recordings-table")?.textContent).toContain(
      "/api/profile"
    );
    expect(panelWin.document.getElementById("mrh-profile-badge")?.textContent).toContain("slow-3g");

    // Disconnect port -> panel transitions cleanly without affecting core engine!
    panelHostPort!.disconnect();
    expect(panelWin.document.getElementById("mrh-conn-badge")?.textContent).toBe("Reconnecting...");
    expect(engine.getFixtures().length).toBe(1);
    expect(runtimePushedEvents.length).toBeGreaterThan(0);
  });
});
