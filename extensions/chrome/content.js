/**
 * Isolated-world Content Script bridge for Mock & Replay Harness Chrome Extension.
 * Strictly validates window.postMessage origin and protocol envelope before forwarding
 * messages between the page's installDevToolsBridge() and the MV3 service worker.
 * Never injects executable scripts or exposes tokens.
 */

(function () {
  "use strict";

  const CHANNEL = "mock-replay-harness:devtools";
  const PROTOCOL_VERSION = 1;
  const REQUEST_TIMEOUT_MS = 4000;

  /** @type {Map<string, { resolve: (res: unknown) => void, timer: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();

  function isSameOriginPageEvent(event) {
    if (!event || event.source !== window) return false;
    const expectedOrigin = window.location && window.location.origin;
    if (expectedOrigin && expectedOrigin !== "null" && event.origin !== expectedOrigin) {
      return false;
    }
    return true;
  }

  function isValidEnvelope(data) {
    return (
      Boolean(data) &&
      typeof data === "object" &&
      data.channel === CHANNEL &&
      data.protocolVersion === PROTOCOL_VERSION
    );
  }

  function postToPage(message) {
    const targetOrigin =
      window.location && window.location.origin && window.location.origin !== "null"
        ? window.location.origin
        : "*";
    window.postMessage(message, targetOrigin);
  }

  function sendRuntimeMessageSafe(message) {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
      return;
    }
    try {
      chrome.runtime.sendMessage(message, () => {
        // Consume lastError to avoid unhandled extension context warnings when SW wakes/suspends
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension reloaded or suspended — never impact the host page
    }
  }

  window.addEventListener("message", (event) => {
    if (!isSameOriginPageEvent(event)) return;
    const data = event.data;
    if (!isValidEnvelope(data)) return;

    if (data.type === "response" && typeof data.id === "string") {
      const waiter = pending.get(data.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(data.id);
        waiter.resolve(data);
      }
      return;
    }

    if (data.type === "event" && typeof data.event === "string") {
      sendRuntimeMessageSafe(data);
    }
  });

  function sendRequestToPage(request) {
    return new Promise((resolve) => {
      if (
        !isValidEnvelope(request) ||
        request.type !== "request" ||
        typeof request.id !== "string"
      ) {
        resolve({
          channel: CHANNEL,
          protocolVersion: PROTOCOL_VERSION,
          type: "response",
          id: request && typeof request.id === "string" ? request.id : "unknown",
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid DevTools request sent to content bridge."
          }
        });
        return;
      }

      const timer = setTimeout(() => {
        pending.delete(request.id);
        resolve({
          channel: CHANNEL,
          protocolVersion: PROTOCOL_VERSION,
          type: "response",
          id: request.id,
          ok: false,
          error: {
            code: "NO_HARNESS",
            message:
              "Timed out waiting for Mock & Replay Harness on this page. Ensure installHarness({ devtools: true }) or installDevToolsBridge(engine) is active."
          }
        });
      }, REQUEST_TIMEOUT_MS);

      pending.set(request.id, { resolve, timer });
      postToPage(request);
    });
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!isValidEnvelope(message) || message.type !== "request") {
        return false;
      }
      void sendRequestToPage(message).then((response) => {
        try {
          sendResponse(response);
        } catch {
          // Sender closed before response
        }
      });
      return true;
    });
  }

  function probeHarnessPresence() {
    void sendRequestToPage({
      channel: CHANNEL,
      protocolVersion: PROTOCOL_VERSION,
      type: "request",
      id: "mrh-probe-" + Date.now(),
      action: "getStatus",
      payload: {}
    }).then((response) => {
      if (response && response.ok && response.data) {
        sendRuntimeMessageSafe({
          channel: CHANNEL,
          protocolVersion: PROTOCOL_VERSION,
          type: "event",
          event: "status",
          payload: response.data,
          timestamp: new Date().toISOString()
        });
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", probeHarnessPresence, { once: true });
  } else {
    probeHarnessPresence();
  }
})();
