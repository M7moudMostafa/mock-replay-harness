/**
 * Origin-scoped browser DevTools communication bridge (`window.postMessage`).
 * Connects a running in-browser Mock & Replay Harness instance to the Chrome Extension
 * content script or an authorized same-origin DevTools panel without exposing raw secrets
 * or unrestricted command execution.
 * Browser-safe: zero Node.js built-ins.
 */

import {
  DEVTOOLS_CHANNEL,
  DEVTOOLS_PROTOCOL_VERSION,
  createDevToolsController,
  isDevToolsMessage,
  type DevToolsController,
  type DevToolsEventMessage,
  type DevToolsStatusSnapshot,
  type DevToolsStoreAdapter
} from "../core/devtools/protocol.js";
import type { MockReplayEngine } from "../core/engine.js";
import { getGlobalTarget } from "./events.js";

export interface BrowserDevToolsBridgeOptions {
  /** Additional allowed postMessage origins. Defaults to current window origin only. */
  allowedOrigins?: string[];
  /** Explicit authorization token required on incoming messages (optional in same-origin browser bridge). */
  authToken?: string;
  /** Whether permanent writes to a store adapter are allowed (default false). */
  allowPersistentSaves?: boolean;
  /** Optional custom persistence adapter. */
  store?: DevToolsStoreAdapter | null;
  /** Optional application metadata reported to Chrome Extension & DevTools Studio. */
  appInfo?: {
    name?: string;
    url?: string;
  };
}

export interface BrowserDevToolsBridgeHandle {
  readonly controller: DevToolsController;
  readonly active: boolean;
  getStatus(): DevToolsStatusSnapshot;
  uninstall(): void;
}

interface MessageEventLike {
  source?: unknown;
  origin?: string;
  data?: unknown;
}

interface BrowserWindowLike {
  location?: { origin?: string; href?: string };
  document?: { title?: string };
  addEventListener?(type: string, listener: (event: MessageEventLike) => void): void;
  removeEventListener?(type: string, listener: (event: MessageEventLike) => void): void;
  postMessage?(message: unknown, targetOrigin: string): void;
}

function resolveWindowOrigin(win: BrowserWindowLike): string {
  const origin = win.location?.origin;
  if (origin && origin !== "null") {
    return origin;
  }
  return "*";
}

function isOriginAllowed(
  eventOrigin: string | undefined,
  winOrigin: string,
  allowedOrigins?: string[]
): boolean {
  if (allowedOrigins && allowedOrigins.length > 0) {
    if (allowedOrigins.includes("*")) return true;
    return typeof eventOrigin === "string" && allowedOrigins.includes(eventOrigin);
  }
  if (winOrigin === "*") {
    return !eventOrigin || eventOrigin === "null";
  }
  return eventOrigin === winOrigin;
}

/**
 * Installs an origin-validated `window.postMessage` DevTools bridge on the browser global,
 * enabling the Mock & Replay Harness Chrome Extension and DevTools panel to inspect
 * recordings, edit responses live, manage chaos scenarios, and monitor live activity.
 */
export function installDevToolsBridge(
  engineOrHolder: MockReplayEngine | { engine: MockReplayEngine },
  options: BrowserDevToolsBridgeOptions = {}
): BrowserDevToolsBridgeHandle {
  const engine = "engine" in engineOrHolder ? engineOrHolder.engine : engineOrHolder;
  const target = getGlobalTarget() as unknown as BrowserWindowLike;
  const winOrigin = resolveWindowOrigin(target);

  const controller = createDevToolsController(engine, {
    store: options.store ?? null,
    allowPersistentSaves:
      options.allowPersistentSaves ?? engine.devtoolsConfig.allowPersistentSaves,
    authToken: options.authToken,
    appInfo: {
      name: options.appInfo?.name || target.document?.title || "Mock & Replay Harness App",
      url: options.appInfo?.url || target.location?.href || "",
      runtime: "browser"
    }
  });

  const postToWindow = (message: unknown): void => {
    if (typeof target.postMessage === "function") {
      try {
        target.postMessage(message, winOrigin);
      } catch {
        // Ignore postMessage failures when page is navigating or closing
      }
    }
  };

  let active = true;

  const unsubscribe = controller.subscribe((event: DevToolsEventMessage) => {
    postToWindow(event);
  });

  const onMessage = (event: MessageEventLike): void => {
    if (event.source && event.source !== target) {
      return;
    }
    if (!isOriginAllowed(event.origin, winOrigin, options.allowedOrigins)) {
      return;
    }
    const data = event.data;
    if (!isDevToolsMessage(data)) {
      return;
    }
    if ((data as { type?: unknown }).type !== "request") {
      return;
    }
    const response = controller.handleMessage(data);
    postToWindow(response);
  };

  if (typeof target.addEventListener === "function") {
    target.addEventListener("message", onMessage);
  }

  // Announce presence so an already-open Chrome Extension immediately detects the harness
  postToWindow({
    channel: DEVTOOLS_CHANNEL,
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    type: "event",
    event: "status",
    payload: controller.getStatus(),
    timestamp: new Date().toISOString()
  });

  return {
    controller,
    get active(): boolean {
      return active;
    },
    getStatus: () => controller.getStatus(),
    uninstall(): void {
      if (!active) return;
      active = false;
      unsubscribe();
      controller.destroy();
      if (typeof target.removeEventListener === "function") {
        target.removeEventListener("message", onMessage);
      }
    }
  };
}
