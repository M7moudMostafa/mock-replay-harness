/**
 * Manifest V3 Service Worker for Mock & Replay Harness Chrome Extension.
 * Designed for suspension resilience: persists per-tab harness status in chrome.storage.session,
 * strictly validates all messages against the v1 DevTools protocol allowlist, and cleanly isolates
 * extension disconnection from the inspected application's core harness.
 */

const CHANNEL = "mock-replay-harness:devtools";
const PROTOCOL_VERSION = 1;
const TAB_STATE_PREFIX = "mrh_tab_";

const ALLOWED_ACTIONS = new Set([
  "ping",
  "getStatus",
  "setMode",
  "setScenario",
  "getRecordings",
  "getRecording",
  "importRecordings",
  "exportRecordings",
  "deleteRecording",
  "updateResponseOverride",
  "restoreResponseOverride",
  "restoreAllOverrides",
  "saveOverridePermanently",
  "getChaosState",
  "setChaosEnabled",
  "setChaosSeed",
  "resetChaos",
  "upsertChaosScenario",
  "deleteChaosScenario",
  "toggleChaosScenario",
  "getNetworkProfile",
  "setNetworkProfile",
  "compareResponses",
  "compareRequests",
  "getActivity",
  "clearActivity"
]);

/** @type {Map<number, Set<chrome.runtime.Port>>} */
const tabPorts = new Map();

function getSessionStorage() {
  if (typeof chrome !== "undefined" && chrome.storage) {
    return chrome.storage.session || chrome.storage.local;
  }
  return null;
}

function isValidRequest(msg) {
  return (
    Boolean(msg) &&
    typeof msg === "object" &&
    msg.channel === CHANNEL &&
    msg.protocolVersion === PROTOCOL_VERSION &&
    msg.type === "request" &&
    typeof msg.id === "string" &&
    msg.id.length > 0 &&
    typeof msg.action === "string" &&
    ALLOWED_ACTIONS.has(msg.action)
  );
}

function isValidEvent(msg) {
  return (
    Boolean(msg) &&
    typeof msg === "object" &&
    msg.channel === CHANNEL &&
    msg.protocolVersion === PROTOCOL_VERSION &&
    msg.type === "event" &&
    typeof msg.event === "string"
  );
}

async function saveTabStatus(tabId, status) {
  const storage = getSessionStorage();
  if (!storage || typeof tabId !== "number") return;
  try {
    await storage.set({
      [TAB_STATE_PREFIX + tabId]: {
        detected: true,
        status,
        updatedAt: Date.now()
      }
    });
  } catch {
    // Ignore storage quota or suspension errors
  }
  updateTabBadge(tabId, status);
}

async function getTabStatus(tabId) {
  const storage = getSessionStorage();
  if (!storage || typeof tabId !== "number") return null;
  try {
    const key = TAB_STATE_PREFIX + tabId;
    const data = await storage.get(key);
    return data && data[key] ? data[key] : null;
  } catch {
    return null;
  }
}

async function clearTabStatus(tabId) {
  const storage = getSessionStorage();
  if (!storage || typeof tabId !== "number") return;
  try {
    await storage.remove(TAB_STATE_PREFIX + tabId);
  } catch {
    // Ignore storage removal errors
  }
  updateTabBadge(tabId, null);
}

function updateTabBadge(tabId, status) {
  if (typeof chrome === "undefined" || !chrome.action || typeof tabId !== "number") return;
  try {
    if (!status) {
      chrome.action.setBadgeText({ tabId, text: "" });
      return;
    }
    const chaosOn = Boolean(status.chaosStats && status.chaosStats.enabled);
    chrome.action.setBadgeText({ tabId, text: chaosOn ? "CHS" : "MRH" });
    chrome.action.setBadgeBackgroundColor({
      tabId,
      color: chaosOn ? "#ef4444" : "#0ea5e9"
    });
  } catch {
    // Tab may already be closed
  }
}

function broadcastToTabPorts(tabId, message) {
  const ports = tabPorts.get(tabId);
  if (!ports) return;
  for (const port of Array.from(ports)) {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }
}

function forwardRequestToTab(tabId, request) {
  return new Promise((resolve) => {
    if (!isValidRequest(request)) {
      resolve({
        channel: CHANNEL,
        protocolVersion: PROTOCOL_VERSION,
        type: "response",
        id: request && typeof request.id === "string" ? request.id : "unknown",
        ok: false,
        error: {
          code: "INVALID_REQUEST",
          message: "Rejected invalid or disallowed DevTools request."
        }
      });
      return;
    }

    if (typeof tabId !== "number" || tabId < 0) {
      resolve({
        channel: CHANNEL,
        protocolVersion: PROTOCOL_VERSION,
        type: "response",
        id: request.id,
        ok: false,
        error: {
          code: "NO_ACTIVE_TAB",
          message: "No valid browser tab is selected."
        }
      });
      return;
    }

    try {
      chrome.tabs.sendMessage(tabId, request, (response) => {
        const lastError = chrome.runtime && chrome.runtime.lastError;
        if (lastError || !response) {
          resolve({
            channel: CHANNEL,
            protocolVersion: PROTOCOL_VERSION,
            type: "response",
            id: request.id,
            ok: false,
            error: {
              code: "HARNESS_UNREACHABLE",
              message:
                (lastError && lastError.message) ||
                "No Mock & Replay Harness instance detected on this tab."
            }
          });
          return;
        }
        if (response.ok && request.action === "getStatus" && response.data) {
          void saveTabStatus(tabId, response.data);
        }
        resolve(response);
      });
    } catch (err) {
      resolve({
        channel: CHANNEL,
        protocolVersion: PROTOCOL_VERSION,
        type: "response",
        id: request.id,
        ok: false,
        error: {
          code: "TRANSPORT_ERROR",
          message: err instanceof Error ? err.message : String(err)
        }
      });
    }
  });
}

function registerPort(port) {
  let boundTabId = null;

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "init" && typeof msg.tabId === "number") {
      if (boundTabId !== null && tabPorts.has(boundTabId)) {
        tabPorts.get(boundTabId).delete(port);
      }
      boundTabId = msg.tabId;
      if (!tabPorts.has(boundTabId)) {
        tabPorts.set(boundTabId, new Set());
      }
      tabPorts.get(boundTabId).add(port);

      void getTabStatus(boundTabId).then((cached) => {
        try {
          port.postMessage({
            type: "init-ack",
            tabId: boundTabId,
            cached
          });
        } catch {
          // Port disconnected before ack
        }
      });
      return;
    }

    if (msg.type === "rpc" && isValidRequest(msg.request)) {
      const targetTabId = typeof msg.tabId === "number" ? msg.tabId : boundTabId;
      void forwardRequestToTab(targetTabId, msg.request).then((response) => {
        try {
          port.postMessage({
            type: "rpc-response",
            response
          });
        } catch {
          // Port disconnected before response
        }
      });
    }
  });

  port.onDisconnect.addListener(() => {
    if (boundTabId !== null && tabPorts.has(boundTabId)) {
      const set = tabPorts.get(boundTabId);
      set.delete(port);
      if (set.size === 0) {
        tabPorts.delete(boundTabId);
      }
    }
  });
}

if (typeof chrome !== "undefined" && chrome.runtime) {
  chrome.runtime.onConnect.addListener(registerPort);

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    // Live events pushed from content script
    if (isValidEvent(msg) && sender && sender.tab && typeof sender.tab.id === "number") {
      const tabId = sender.tab.id;
      if (msg.event === "status" && msg.payload) {
        void saveTabStatus(tabId, msg.payload);
      }
      broadcastToTabPorts(tabId, { type: "event", tabId, event: msg });
      sendResponse({ ack: true });
      return false;
    }

    // One-shot RPC from popup (fallback or simple status query)
    if (msg.type === "rpc" && typeof msg.tabId === "number" && isValidRequest(msg.request)) {
      void forwardRequestToTab(msg.tabId, msg.request).then((response) => {
        sendResponse(response);
      });
      return true;
    }

    if (msg.type === "get-cached-status" && typeof msg.tabId === "number") {
      void getTabStatus(msg.tabId).then((cached) => sendResponse({ cached }));
      return true;
    }

    return false;
  });

  if (chrome.tabs) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      void clearTabStatus(tabId);
      broadcastToTabPorts(tabId, { type: "tab-closed", tabId });
      tabPorts.delete(tabId);
    });

    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo && changeInfo.status === "loading") {
        void clearTabStatus(tabId);
        broadcastToTabPorts(tabId, { type: "tab-reloading", tabId });
      }
    });
  }
}

if (typeof globalThis !== "undefined") {
  globalThis.__MRH_BG_TEST_HOOKS__ = {
    isValidRequest,
    isValidEvent,
    forwardRequestToTab,
    saveTabStatus,
    getTabStatus,
    clearTabStatus,
    registerPort
  };
}
