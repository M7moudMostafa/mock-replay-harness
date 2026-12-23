/**
 * Popup controller for Mock & Replay Harness Chrome Extension.
 * Displays active tab detection, connection state, mode control, quick network profile
 * switching, chaos scenario toggles, and safe DevTools Studio launching.
 */

(function () {
  "use strict";

  const CHANNEL = "mock-replay-harness:devtools";
  const PROTOCOL_VERSION = 1;
  const STUDIO_URL_KEY = "mrh_studio_url";

  let activeTabId = null;
  let port = null;
  let reqSeq = 0;
  const pending = new Map();

  function $(id) {
    return document.getElementById(id);
  }

  function clearEl(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function showError(msg) {
    const box = $("popup-error");
    if (!box) return;
    if (!msg) {
      box.classList.add("hidden");
      box.textContent = "";
      return;
    }
    box.textContent = String(msg);
    box.classList.remove("hidden");
  }

  function setConnectionUi(connected, message) {
    const dot = $("status-dot");
    const badge = $("conn-badge");
    dot.classList.toggle("ok", connected);
    dot.classList.toggle("err", !connected);
    badge.textContent = connected ? "Connected" : "Not Connected";
    badge.className = "badge " + (connected ? "badge-ok" : "badge-err");
    $("connected-panel").classList.toggle("hidden", !connected);
    $("disconnected-panel").classList.toggle("hidden", connected);
    if (!connected && message) {
      $("disconnected-msg").textContent = message;
    }
  }

  function isAllowedStudioUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
      const isLocal =
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]";
      return isHttp && isLocal;
    } catch {
      return false;
    }
  }

  function ensurePort() {
    if (port) return port;
    port = chrome.runtime.connect({ name: "mrh-popup" });
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "rpc-response" && msg.response && typeof msg.response.id === "string") {
        const waiter = pending.get(msg.response.id);
        if (waiter) {
          pending.delete(msg.response.id);
          waiter.resolve(msg.response);
        }
      } else if (msg.type === "event" && msg.event && msg.event.event === "status") {
        renderStatus(msg.event.payload);
      } else if (msg.type === "tab-reloading") {
        setConnectionUi(false, "Tab is reloading... reconnecting automatically.");
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      for (const [, waiter] of pending) {
        waiter.resolve({
          ok: false,
          error: { code: "DISCONNECTED", message: "Extension service worker suspended; retry." }
        });
      }
      pending.clear();
    });
    if (typeof activeTabId === "number") {
      port.postMessage({ type: "init", tabId: activeTabId });
    }
    return port;
  }

  function sendRpc(action, payload) {
    return new Promise((resolve, reject) => {
      const id = "popup-" + ++reqSeq;
      const p = ensurePort();
      pending.set(id, {
        resolve: (res) => {
          if (res && res.ok) resolve(res.data);
          else reject(new Error((res && res.error && res.error.message) || "Request failed"));
        }
      });
      p.postMessage({
        type: "rpc",
        tabId: activeTabId,
        request: {
          channel: CHANNEL,
          protocolVersion: PROTOCOL_VERSION,
          type: "request",
          id,
          action,
          payload: payload || {}
        }
      });
    });
  }

  function renderStatus(status) {
    if (!status) return;
    setConnectionUi(true);
    $("app-name").textContent = (status.appInfo && status.appInfo.name) || "Mock Replay App";
    $("mode-select").value = status.mode || "replay";
    $("chaos-master").checked = Boolean(status.chaosStats && status.chaosStats.enabled);
    if (status.networkProfile && status.networkProfile.name) {
      const sel = $("network-select");
      if (Array.from(sel.options).some((opt) => opt.value === status.networkProfile.name)) {
        sel.value = status.networkProfile.name;
      }
    }
  }

  function renderScenarios(chaosState) {
    const list = $("scenario-list");
    clearEl(list);
    const scenarios = (chaosState && chaosState.scenarios) || [];
    $("chaos-count").textContent = String(scenarios.filter((s) => s.enabled).length);
    if (scenarios.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No chaos scenarios configured.";
      list.appendChild(empty);
      return;
    }

    scenarios.forEach((sc) => {
      const row = document.createElement("label");
      row.className = "scenario-item";
      const info = document.createElement("div");
      const nameEl = document.createElement("div");
      nameEl.textContent = sc.name;
      const metaEl = document.createElement("div");
      metaEl.className = "scenario-meta";
      metaEl.textContent = sc.type + " • p=" + sc.probability;
      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(sc.enabled);
      checkbox.addEventListener("change", () => {
        sendRpc("toggleChaosScenario", { id: sc.id, enabled: checkbox.checked })
          .then(() => refresh())
          .catch((err) => showError(err.message));
      });

      row.appendChild(info);
      row.appendChild(checkbox);
      list.appendChild(row);
    });
  }

  function refresh() {
    showError("");
    return sendRpc("getStatus")
      .then((status) => {
        renderStatus(status);
        return sendRpc("getChaosState");
      })
      .then((chaos) => {
        renderScenarios(chaos);
      })
      .catch((err) => {
        setConnectionUi(false, err.message);
      });
  }

  function init() {
    if (chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(STUDIO_URL_KEY, (data) => {
        if (data && typeof data[STUDIO_URL_KEY] === "string") {
          $("studio-url-input").value = data[STUDIO_URL_KEY];
        }
      });
    }

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== "number") {
        setConnectionUi(false, "Unable to identify active browser tab.");
        return;
      }
      activeTabId = tab.id;
      $("tab-url").textContent = tab.url || "Unknown URL";
      ensurePort();
      void refresh();
    });

    $("retry-btn").addEventListener("click", () => {
      port = null;
      ensurePort();
      void refresh();
    });

    $("mode-select").addEventListener("change", (e) => {
      sendRpc("setMode", { mode: e.target.value })
        .then((s) => renderStatus(s))
        .catch((err) => showError(err.message));
    });

    $("network-select").addEventListener("change", (e) => {
      sendRpc("setNetworkProfile", { profile: e.target.value })
        .then(() => refresh())
        .catch((err) => showError(err.message));
    });

    $("chaos-master").addEventListener("change", (e) => {
      sendRpc("setChaosEnabled", { enabled: e.target.checked })
        .then(() => refresh())
        .catch((err) => showError(err.message));
    });

    $("open-studio-btn").addEventListener("click", () => {
      const targetUrl = $("studio-url-input").value.trim() || "http://127.0.0.1:4310";
      if (!isAllowedStudioUrl(targetUrl)) {
        showError("For security, DevTools Studio URL must target localhost or 127.0.0.1.");
        return;
      }
      showError("");
      if (chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [STUDIO_URL_KEY]: targetUrl });
      }
      chrome.tabs.create({ url: targetUrl });
    });
  }

  if (typeof chrome !== "undefined" && chrome.tabs) {
    init();
  }
})();
