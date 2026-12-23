/**
 * Chrome DevTools Panel ("Mock Replay Harness") controller.
 * Connects to the inspected tab via the MV3 service worker runtime port,
 * supports automatic recovery across service-worker suspension and page reloads,
 * and exposes all 8 visual views with XSS-safe DOM rendering.
 */

(function () {
  "use strict";

  const CHANNEL = "mock-replay-harness:devtools";
  const PROTOCOL_VERSION = 1;

  const state = {
    tabId:
      typeof chrome !== "undefined" &&
      chrome.devtools &&
      chrome.devtools.inspectedWindow &&
      typeof chrome.devtools.inspectedWindow.tabId === "number"
        ? chrome.devtools.inspectedWindow.tabId
        : -1,
    port: null,
    reqSeq: 0,
    pending: new Map(),
    status: null,
    recordings: [],
    realtimeSessions: [],
    selectedKey: null,
    chaos: null,
    activity: []
  };

  function $(id) {
    return document.getElementById(id);
  }

  function clearEl(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showToast(msg, isError) {
    const t = $("mrh-toast");
    if (!t) return;
    t.textContent = String(msg);
    t.classList.remove("hidden");
    t.style.borderColor = isError ? "#ef4444" : "#38bdf8";
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 3500);
  }

  function setConnected(ok, label) {
    const dot = $("mrh-conn-dot");
    const badge = $("mrh-conn-badge");
    if (dot) {
      dot.classList.toggle("connected", ok);
      dot.classList.toggle("disconnected", !ok);
    }
    if (badge) {
      badge.textContent = label || (ok ? "Connected" : "Disconnected");
      badge.className = "badge " + (ok ? "badge-ok" : "badge-err");
    }
  }

  function connectPort() {
    if (state.port) return state.port;
    const port = chrome.runtime.connect({ name: "mrh-panel" });
    state.port = port;

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "rpc-response" && msg.response && typeof msg.response.id === "string") {
        const waiter = state.pending.get(msg.response.id);
        if (waiter) {
          state.pending.delete(msg.response.id);
          waiter.resolve(msg.response);
        }
        return;
      }
      if (msg.type === "event" && msg.event) {
        const ev = msg.event;
        if (ev.event === "status" && ev.payload) {
          state.status = ev.payload;
          setConnected(true, "Connected");
          renderHeader();
          renderDashboard();
        } else if (ev.event === "activity" && ev.payload) {
          state.activity.push(ev.payload);
          if (state.activity.length > 500) state.activity.shift();
          renderActivityTable($("activity-table"), state.activity.slice().reverse());
          renderDashboard();
        } else if (ev.event === "chaos") {
          void rpc("getChaosState")
            .then((c) => {
              state.chaos = c;
              renderChaos();
            })
            .catch(() => {});
        } else if (ev.event === "recordings") {
          void loadRecordings().catch(() => {});
        }
        return;
      }
      if (msg.type === "tab-reloading") {
        setConnected(false, "Reloading...");
      } else if (msg.type === "tab-closed") {
        setConnected(false, "Tab Closed");
      }
    });

    port.onDisconnect.addListener(() => {
      state.port = null;
      setConnected(false, "Reconnecting...");
      for (const [, waiter] of state.pending) {
        waiter.resolve({
          ok: false,
          error: { code: "PORT_DISCONNECTED", message: "Service worker reconnecting." }
        });
      }
      state.pending.clear();
    });

    port.postMessage({ type: "init", tabId: state.tabId });
    return port;
  }

  function rpc(action, payload) {
    return new Promise((resolve, reject) => {
      const id = "panel-" + ++state.reqSeq;
      const p = connectPort();
      state.pending.set(id, {
        resolve: (res) => {
          if (res && res.ok) {
            setConnected(true, "Connected");
            resolve(res.data);
          } else {
            const msg = (res && res.error && res.error.message) || "Request failed";
            if (res && res.error && res.error.code === "HARNESS_UNREACHABLE") {
              setConnected(false, "No Harness");
            }
            reject(new Error(msg));
          }
        }
      });
      p.postMessage({
        type: "rpc",
        tabId: state.tabId,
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

  function switchView(viewName) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-view") === viewName);
    });
    document.querySelectorAll(".view").forEach((sec) => {
      sec.classList.toggle("active", sec.id === "view-" + viewName);
    });
  }

  function renderHeader() {
    const s = state.status;
    if (!s) return;
    $("mrh-app-subtitle").textContent = (s.appInfo && s.appInfo.name) || "Chrome DevTools Panel";
    $("mrh-mode-select").value = s.mode;
    $("mrh-chaos-toggle").checked = Boolean(s.chaosStats && s.chaosStats.enabled);
    $("mrh-profile-badge").textContent =
      "Network: " + (s.networkProfile ? s.networkProfile.name : "online");
    const saveBtn = $("ed-save-perm-btn");
    if (saveBtn) saveBtn.disabled = !s.allowPersistentSaves;
  }

  function renderDashboard() {
    const s = state.status;
    const grid = $("dashboard-kpis");
    clearEl(grid);
    if (!s) return;
    const failed = (s.stats ? s.stats.misses : 0) + (s.chaosStats ? s.chaosStats.totalInjected : 0);
    [
      ["Recorded", s.recordingsCount],
      ["Replayed", s.stats ? s.stats.hits : 0],
      ["Misses / Faults", failed],
      ["Active Chaos", s.chaosStats ? s.chaosStats.activeScenarios : 0],
      ["Mode", s.mode],
      ["Network", s.networkProfile ? s.networkProfile.name : "online"],
      ["Overrides", s.overridesCount]
    ].forEach((pair) => {
      const card = el("div", "kpi-card");
      card.appendChild(el("div", "kpi-label", pair[0]));
      card.appendChild(el("div", "kpi-value", pair[1]));
      grid.appendChild(card);
    });
    renderActivityTable($("dashboard-recent"), state.activity.slice(-10).reverse());
  }

  function renderRecordings() {
    const box = $("recordings-table");
    clearEl(box);
    if (state.recordings.length === 0) {
      box.appendChild(el("p", "muted", "No recordings found."));
    } else {
      const table = el("table");
      const thead = el("thead");
      const hr = el("tr");
      ["Method", "URL", "Protocol", "Status", "Actions"].forEach((h) =>
        hr.appendChild(el("th", "", h))
      );
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el("tbody");
      state.recordings.forEach((rec) => {
        const tr = el("tr");
        tr.appendChild(el("td", "", rec.method));
        tr.appendChild(el("td", "", rec.url));
        tr.appendChild(el("td", "", rec.protocol));
        const stTd = el("td");
        stTd.appendChild(
          el("span", "badge " + (rec.status >= 400 ? "badge-err" : "badge-ok"), rec.status)
        );
        if (rec.overridden) {
          stTd.appendChild(document.createTextNode(" "));
          stTd.appendChild(el("span", "badge badge-warn", "edited"));
        }
        tr.appendChild(stTd);
        const actTd = el("td", "actions");
        const insp = el("button", "btn btn-secondary btn-sm", "Inspect");
        insp.type = "button";
        insp.addEventListener("click", () => {
          state.selectedKey = rec.key;
          renderInspector();
          switchView("inspector");
        });
        actTd.appendChild(insp);

        const edit = el("button", "btn btn-primary btn-sm", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => {
          state.selectedKey = rec.key;
          populateEditor(rec);
          switchView("editor");
        });
        actTd.appendChild(edit);

        const del = el("button", "btn btn-danger btn-sm", "Delete");
        del.type = "button";
        del.addEventListener("click", () => {
          if (!window.confirm("Delete recording " + rec.method + " " + rec.url + "?")) return;
          void rpc("deleteRecording", { key: rec.key, confirm: true })
            .then(() => {
              showToast("Recording deleted.");
              return refreshAll();
            })
            .catch((err) => showToast(err.message, true));
        });
        actTd.appendChild(del);

        tr.appendChild(actTd);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      box.appendChild(table);
    }

    const rtBox = $("realtime-table");
    clearEl(rtBox);
    if (state.realtimeSessions.length === 0) {
      rtBox.appendChild(el("p", "muted", "No real-time sessions recorded."));
    } else {
      const rTable = el("table");
      const rBody = el("tbody");
      state.realtimeSessions.forEach((s) => {
        const tr = el("tr");
        tr.appendChild(el("td", "", s.kind));
        tr.appendChild(el("td", "", s.url));
        tr.appendChild(el("td", "", (s.events ? s.events.length : 0) + " events"));
        rBody.appendChild(tr);
      });
      rTable.appendChild(rBody);
      rtBox.appendChild(rTable);
    }

    syncSelects();
  }

  function syncSelects() {
    ["ed-recording-select", "cmp-recording-select"].forEach((id) => {
      const sel = $(id);
      if (!sel) return;
      clearEl(sel);
      state.recordings.forEach((rec) => {
        const opt = document.createElement("option");
        opt.value = rec.key;
        opt.textContent = rec.method + " " + rec.url + " (" + rec.status + ")";
        sel.appendChild(opt);
      });
      if (state.selectedKey) sel.value = state.selectedKey;
    });
  }

  function findSelected() {
    return state.recordings.find((r) => r.key === state.selectedKey) || state.recordings[0] || null;
  }

  function renderInspector() {
    const box = $("inspector-content");
    clearEl(box);
    const rec = findSelected();
    if (!rec) {
      box.appendChild(el("p", "muted", "No recording selected."));
      return;
    }
    state.selectedKey = rec.key;
    box.appendChild(el("h3", "", rec.method + " " + rec.url));
    box.appendChild(
      el(
        "p",
        "muted",
        "Protocol: " + rec.protocol + " | Status: " + rec.status + " | Recorded: " + rec.recordedAt
      )
    );
    box.appendChild(el("h3", "", "Request Headers"));
    box.appendChild(el("pre", "", JSON.stringify(rec.entry.request.headers || {}, null, 2)));
    box.appendChild(el("h3", "", "Request Body"));
    box.appendChild(el("pre", "", JSON.stringify(rec.entry.request.body, null, 2)));
    box.appendChild(el("h3", "", "Response Headers"));
    box.appendChild(
      el("pre", "", JSON.stringify(rec.effectiveEntry.response.headers || {}, null, 2))
    );
    box.appendChild(el("h3", "", "Response Body"));
    box.appendChild(el("pre", "", JSON.stringify(rec.effectiveEntry.response.body, null, 2)));
  }

  function populateEditor(rec) {
    if (!rec) return;
    state.selectedKey = rec.key;
    $("ed-recording-select").value = rec.key;
    $("ed-status").value = String(rec.effectiveEntry.response.status);
    $("ed-status-text").value = rec.effectiveEntry.response.statusText || "";
    $("ed-headers").value = JSON.stringify(rec.effectiveEntry.response.headers || {}, null, 2);
    const b = rec.effectiveEntry.response.body;
    $("ed-body").value = typeof b === "string" ? b : JSON.stringify(b, null, 2);
    validateJson();
  }

  function validateJson() {
    const badge = $("ed-json-status");
    try {
      JSON.parse($("ed-body").value);
      badge.textContent = "Valid JSON";
      badge.className = "badge badge-ok";
      return true;
    } catch {
      badge.textContent = "Plain Text";
      badge.className = "badge badge-warn";
      return false;
    }
  }

  function buildPatch() {
    const headers = JSON.parse($("ed-headers").value || "{}");
    const raw = $("ed-body").value;
    let body = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
    return {
      status: Number($("ed-status").value),
      statusText: $("ed-status-text").value,
      headers,
      body
    };
  }

  function renderDiff(summaryEl, resultEl, report) {
    clearEl(summaryEl);
    clearEl(resultEl);
    if (!report) return;
    summaryEl.appendChild(
      el(
        "span",
        "badge " + (report.equal ? "badge-ok" : "badge-warn"),
        report.equal ? "Identical" : report.summary.total + " difference(s)"
      )
    );
    summaryEl.appendChild(el("span", "badge badge-ok", "+" + report.summary.added + " added"));
    summaryEl.appendChild(el("span", "badge badge-err", "-" + report.summary.removed + " removed"));
    summaryEl.appendChild(
      el("span", "badge badge-warn", "~" + report.summary.changed + " changed")
    );
    if (report.entries.length === 0) {
      resultEl.appendChild(el("p", "muted", "No differences detected."));
      return;
    }
    const table = el("table");
    const tbody = el("tbody");
    report.entries.forEach((d) => {
      const tr = el("tr", "diff-" + d.kind);
      tr.appendChild(el("td", "", d.path));
      tr.appendChild(el("td", "", d.kind));
      tr.appendChild(el("td", "", d.before === undefined ? "" : JSON.stringify(d.before)));
      tr.appendChild(el("td", "", d.after === undefined ? "" : JSON.stringify(d.after)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    resultEl.appendChild(table);
  }

  function renderChaos() {
    const c = state.chaos;
    if (!c) return;
    $("chaos-seed-input").value = c.seed !== null && c.seed !== undefined ? String(c.seed) : "";
    const box = $("chaos-scenarios-list");
    clearEl(box);
    if (!c.scenarios || c.scenarios.length === 0) {
      box.appendChild(el("p", "muted", "No chaos scenarios configured."));
    } else {
      const table = el("table");
      const tbody = el("tbody");
      c.scenarios.forEach((sc) => {
        const tr = el("tr");
        tr.appendChild(el("td", "", sc.name));
        tr.appendChild(el("td", "", sc.type));
        tr.appendChild(el("td", "", sc.url && sc.url.length ? sc.url.map(String).join(", ") : "*"));
        tr.appendChild(el("td", "", sc.enabled ? "Active" : "Disabled"));
        const act = el("td", "actions");
        const tog = el("button", "btn btn-secondary btn-sm", sc.enabled ? "Disable" : "Enable");
        tog.type = "button";
        tog.addEventListener("click", () => {
          void rpc("toggleChaosScenario", { id: sc.id, enabled: !sc.enabled })
            .then(() => refreshAll())
            .catch((err) => showToast(err.message, true));
        });
        act.appendChild(tog);
        const del = el("button", "btn btn-danger btn-sm", "Delete");
        del.type = "button";
        del.addEventListener("click", () => {
          void rpc("deleteChaosScenario", { id: sc.id })
            .then(() => refreshAll())
            .catch((err) => showToast(err.message, true));
        });
        act.appendChild(del);
        tr.appendChild(act);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      box.appendChild(table);
    }
    renderNetwork();
  }

  function renderNetwork() {
    const c = state.chaos;
    if (!c) return;
    const active = c.networkProfile;
    const presets = $("net-presets");
    clearEl(presets);
    (c.availableProfiles || []).forEach((prof) => {
      const btn = el(
        "button",
        "preset-btn" + (active && active.name === prof.name ? " active" : "")
      );
      btn.type = "button";
      btn.appendChild(el("div", "preset-title", prof.name));
      btn.appendChild(
        el(
          "div",
          "preset-meta",
          prof.offline ? "Offline" : prof.requestLatencyMs + "ms / " + prof.responseLatencyMs + "ms"
        )
      );
      btn.addEventListener("click", () => {
        void rpc("setNetworkProfile", { profile: prof.name })
          .then(() => refreshAll())
          .catch((err) => showToast(err.message, true));
      });
      presets.appendChild(btn);
    });
    const summary = $("net-active-summary");
    clearEl(summary);
    if (active) {
      const activeKbps = active.bandwidthBytesPerSec
        ? Math.round((active.bandwidthBytesPerSec * 8) / 1000)
        : null;
      [
        ["Profile", active.name],
        ["Latency", active.requestLatencyMs + " / " + active.responseLatencyMs + " ms"],
        ["Jitter", active.jitterMs + " ms"],
        ["Bandwidth", activeKbps ? activeKbps + " kbps" : "Unlimited"],
        ["Offline", active.offline ? "Yes" : "No"]
      ].forEach((pair) => {
        const card = el("div", "kpi-card");
        card.appendChild(el("div", "kpi-label", pair[0]));
        card.appendChild(el("div", "kpi-value", pair[1]));
        summary.appendChild(card);
      });
    }
  }

  function renderActivityTable(container, events) {
    clearEl(container);
    if (!events || events.length === 0) {
      container.appendChild(el("p", "muted", "No activity yet."));
      return;
    }
    const table = el("table");
    const tbody = el("tbody");
    events.forEach((ev) => {
      const tr = el("tr");
      tr.appendChild(el("td", "", ev.timestamp ? ev.timestamp.slice(11, 23) : ""));
      tr.appendChild(el("td", "", ev.kind));
      tr.appendChild(el("td", "", ev.method || ""));
      tr.appendChild(el("td", "", ev.url || ""));
      tr.appendChild(
        el("td", "", ev.status !== undefined && ev.status !== null ? String(ev.status) : "-")
      );
      tr.appendChild(el("td", "", ev.error || ev.chaosScenario || ""));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function loadRecordings() {
    const payload = {
      search: $("rec-search").value,
      method: $("rec-method").value,
      protocol: $("rec-protocol").value
    };
    if ($("rec-status").value) payload.status = Number($("rec-status").value);
    return rpc("getRecordings", payload).then((data) => {
      state.recordings = data.recordings || [];
      state.realtimeSessions = data.realtimeSessions || [];
      renderRecordings();
      renderInspector();
    });
  }

  function loadActivity() {
    return rpc("getActivity", {
      filter: {
        search: $("act-search").value,
        kind: $("act-kind").value || undefined,
        chaosOnly: $("act-chaos-only").checked || undefined,
        errorsOnly: $("act-errors-only").checked || undefined,
        limit: 200
      }
    }).then((data) => {
      state.activity = data.events || [];
      renderActivityTable($("activity-table"), state.activity.slice().reverse());
      renderDashboard();
    });
  }

  function refreshAll() {
    return Promise.all([
      rpc("getStatus").then((s) => {
        state.status = s;
        renderHeader();
        renderDashboard();
      }),
      loadRecordings(),
      rpc("getChaosState").then((c) => {
        state.chaos = c;
        renderChaos();
      }),
      loadActivity()
    ]).catch((err) => showToast(err.message, true));
  }

  function wireUi() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
    });
    $("dash-open-activity").addEventListener("click", () => switchView("activity"));
    $("mrh-refresh-btn").addEventListener("click", () => void refreshAll());
    $("mrh-mode-select").addEventListener("change", (e) => {
      void rpc("setMode", { mode: e.target.value })
        .then((s) => {
          state.status = s;
          renderHeader();
          renderDashboard();
        })
        .catch((err) => showToast(err.message, true));
    });
    $("mrh-chaos-toggle").addEventListener("change", (e) => {
      void rpc("setChaosEnabled", { enabled: e.target.checked })
        .then(() => refreshAll())
        .catch((err) => showToast(err.message, true));
    });
    $("rec-filter-btn").addEventListener("click", () => void loadRecordings());
    $("rec-export-btn").addEventListener("click", () => {
      void rpc("exportRecordings")
        .then((schema) => {
          const blob = new Blob([JSON.stringify(schema, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "mock-replay-recordings.json";
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        })
        .catch((err) => showToast(err.message, true));
    });
    $("rec-import-toggle").addEventListener("click", () =>
      $("rec-import-panel").classList.toggle("hidden")
    );
    $("rec-import-cancel").addEventListener("click", () =>
      $("rec-import-panel").classList.add("hidden")
    );
    $("rec-import-submit").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("rec-import-json").value);
        void rpc("importRecordings", { data: parsed })
          .then(() => {
            $("rec-import-panel").classList.add("hidden");
            return refreshAll();
          })
          .catch((err) => showToast(err.message, true));
      } catch {
        showToast("Invalid JSON.", true);
      }
    });
    $("insp-edit-btn").addEventListener("click", () => {
      const rec = findSelected();
      if (rec) {
        populateEditor(rec);
        switchView("editor");
      }
    });
    $("insp-compare-btn").addEventListener("click", () => {
      const rec = findSelected();
      if (!rec) return;
      $("cmp-mode").value = "override";
      $("cmp-recording-select").value = rec.key;
      switchView("comparator");
      $("cmp-run-btn").click();
    });
    $("ed-recording-select").addEventListener("change", (e) => {
      const rec = state.recordings.find((r) => r.key === e.target.value);
      if (rec) populateEditor(rec);
    });
    $("ed-body").addEventListener("input", validateJson);
    $("ed-preview-btn").addEventListener("click", () => {
      const rec = state.recordings.find((r) => r.key === $("ed-recording-select").value);
      if (!rec) return;
      try {
        const patch = buildPatch();
        void rpc("compareResponses", { original: rec.entry.response, modified: patch })
          .then((data) => {
            $("ed-preview-box").classList.remove("hidden");
            const s = el("div", "diff-summary");
            const r = el("div");
            const box = $("ed-preview-diff");
            clearEl(box);
            box.appendChild(s);
            box.appendChild(r);
            renderDiff(s, r, data.diff);
          })
          .catch((err) => showToast(err.message, true));
      } catch (err) {
        showToast(err.message, true);
      }
    });
    $("ed-apply-btn").addEventListener("click", () => {
      const key = $("ed-recording-select").value;
      if (!key) return;
      try {
        const patch = buildPatch();
        void rpc("updateResponseOverride", Object.assign({ key }, patch))
          .then(() => {
            showToast("Live override applied.");
            return refreshAll();
          })
          .catch((err) => showToast(err.message, true));
      } catch (err) {
        showToast(err.message, true);
      }
    });
    $("ed-restore-btn").addEventListener("click", () => {
      const key = $("ed-recording-select").value;
      if (!key) return;
      void rpc("restoreResponseOverride", { key })
        .then(() => refreshAll())
        .catch((err) => showToast(err.message, true));
    });
    $("ed-save-perm-btn").addEventListener("click", () => {
      const key = $("ed-recording-select").value;
      if (!key || !window.confirm("Permanently overwrite this recording?")) return;
      void rpc("saveOverridePermanently", { key, confirm: true })
        .then(() => refreshAll())
        .catch((err) => showToast(err.message, true));
    });
    $("chaos-seed-apply").addEventListener("click", () => {
      const raw = $("chaos-seed-input").value.trim();
      void rpc("setChaosSeed", { seed: raw === "" ? null : raw })
        .then(() => showToast("Seed updated."))
        .catch((err) => showToast(err.message, true));
    });
    $("chaos-reset-btn").addEventListener("click", () => {
      void rpc("resetChaos")
        .then(() => refreshAll())
        .catch((err) => showToast(err.message, true));
    });
    $("chaos-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const faultType = $("ch-fault-type").value;
      const methods = $("ch-methods")
        .value.split(",")
        .map((m) => m.trim().toUpperCase())
        .filter(Boolean);
      const scenario = {
        name: $("ch-name").value.trim(),
        description: $("ch-desc").value.trim() || undefined,
        url: $("ch-url").value.trim() ? [$("ch-url").value.trim()] : undefined,
        methods: methods.length ? methods : undefined,
        type: faultType,
        probability: Number($("ch-prob").value),
        priority: Number($("ch-priority").value),
        enabled: true
      };
      if (faultType === "http-error") {
        scenario.httpError = { status: Number($("ch-http-status").value) };
      } else if (faultType === "network-failure") {
        scenario.networkFailure = $("ch-net-failure").value;
      } else if (faultType === "malformed-response") {
        scenario.malformed = { type: $("ch-malformed").value };
      } else if (faultType === "latency") {
        scenario.latency = { latencyMs: Number($("ch-latency").value || 0) };
      }
      void rpc("upsertChaosScenario", { scenario })
        .then(() => rpc("setChaosEnabled", { enabled: true }))
        .then(() => {
          $("chaos-form").reset();
          showToast("Chaos scenario activated.");
          return refreshAll();
        })
        .catch((err) => showToast(err.message, true));
    });
    $("net-custom-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const kbps = $("net-bw").value ? Number($("net-bw").value) : null;
      const profile = {
        name: "custom",
        requestLatencyMs: Number($("net-req-lat").value || 0),
        responseLatencyMs: Number($("net-res-lat").value || 0),
        jitterMs: Number($("net-jitter").value || 0),
        timeoutMs: $("net-timeout").value ? Number($("net-timeout").value) : null,
        bandwidthBytesPerSec: kbps ? Math.round((kbps * 1000) / 8) : null,
        offline: $("net-offline").checked
      };
      void rpc("setNetworkProfile", { profile })
        .then(() => refreshAll())
        .catch((err) => showToast(err.message, true));
    });
    $("cmp-run-btn").addEventListener("click", () => {
      const mode = $("cmp-mode").value;
      if (mode === "override") {
        const key = $("cmp-recording-select").value;
        if (!key) return;
        void rpc("compareResponses", { key })
          .then((data) => {
            $("cmp-left").value = JSON.stringify(data.original, null, 2);
            $("cmp-right").value = JSON.stringify(data.modified, null, 2);
            renderDiff($("cmp-summary"), $("cmp-result"), data.diff);
          })
          .catch((err) => showToast(err.message, true));
      } else {
        try {
          const left = JSON.parse($("cmp-left").value);
          const right = JSON.parse($("cmp-right").value);
          const action = mode === "responses" ? "compareResponses" : "compareRequests";
          const payload =
            mode === "responses"
              ? { original: left, modified: right }
              : { original: left, actual: right };
          void rpc(action, payload)
            .then((data) => renderDiff($("cmp-summary"), $("cmp-result"), data.diff))
            .catch((err) => showToast(err.message, true));
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });
    $("act-filter-btn").addEventListener("click", () => void loadActivity());
    $("act-clear-btn").addEventListener("click", () => {
      void rpc("clearActivity")
        .then(() => {
          state.activity = [];
          renderActivityTable($("activity-table"), []);
          renderDashboard();
        })
        .catch((err) => showToast(err.message, true));
    });
  }

  if (
    typeof chrome !== "undefined" &&
    chrome.runtime &&
    typeof chrome.runtime.connect === "function"
  ) {
    wireUi();
    connectPort();
    void refreshAll();
  }
})();
