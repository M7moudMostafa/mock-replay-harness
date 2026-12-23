/**
 * Standalone DevTools Studio HTML, CSS, and client application renderer.
 * Zero runtime dependencies, strict CSP compatible (no inline scripts or unsafe eval),
 * XSS-safe DOM rendering (textContent / createElement only — never injects untrusted HTML).
 * Browser-safe: zero Node.js built-ins.
 */

export interface DevToolsStudioUiOptions {
  title?: string;
  rpcEndpoint?: string;
  eventsEndpoint?: string;
  cssHref?: string;
  scriptSrc?: string;
}

/**
 * Escapes HTML special characters for safe attribute and text interpolation.
 */
export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Escapes JSON safely for script contexts (prevents premature closing tags or HTML comments).
 */
export function escapeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/").replace(/<!--/g, "<\\!--");
}

/**
 * Renders the standalone DevTools Studio HTML shell (strict CSP compliant, zero inline JS/CSS).
 */
export function renderDevToolsStudioHtml(options: DevToolsStudioUiOptions = {}): string {
  const title = escapeHtml(options.title || "Mock & Replay Harness — DevTools Studio");
  const rpcEndpoint = escapeHtml(options.rpcEndpoint || "/api/rpc");
  const eventsEndpoint = escapeHtml(options.eventsEndpoint || "/api/events");
  const cssHref = escapeHtml(options.cssHref || "/studio.css");
  const scriptSrc = escapeHtml(options.scriptSrc || "/studio.js");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link rel="stylesheet" href="${cssHref}" />
</head>
<body data-rpc-endpoint="${rpcEndpoint}" data-events-endpoint="${eventsEndpoint}">
  <div id="mrh-auth-banner" class="auth-banner hidden" role="alert">
    <span>Authorization token required to connect to DevTools Studio:</span>
    <input id="mrh-token-input" type="password" placeholder="Paste DevTools auth token" autocomplete="off" />
    <button id="mrh-token-submit" type="button" class="btn btn-primary">Connect</button>
  </div>

  <header class="topbar">
    <div class="brand">
      <span class="brand-dot" id="mrh-conn-dot"></span>
      <div>
        <h1>Mock &amp; Replay Harness</h1>
        <p class="subtitle" id="mrh-app-subtitle">DevTools Studio</p>
      </div>
    </div>
    <div class="topbar-controls">
      <span id="mrh-conn-badge" class="badge badge-neutral">Connecting...</span>
      <label class="inline-control">
        <span>Mode</span>
        <select id="mrh-mode-select" aria-label="Operating mode">
          <option value="replay">replay</option>
          <option value="record">record</option>
          <option value="auto">auto</option>
          <option value="passthrough">passthrough</option>
          <option value="strict">strict</option>
        </select>
      </label>
      <label class="inline-control">
        <span>Scenario</span>
        <input id="mrh-scenario-input" type="text" value="default" aria-label="Active scenario" />
      </label>
      <button id="mrh-scenario-apply" type="button" class="btn btn-secondary">Apply</button>
      <label class="toggle-chip">
        <input id="mrh-chaos-toggle" type="checkbox" />
        <span>Chaos Engine</span>
      </label>
      <span id="mrh-profile-badge" class="badge badge-info">Network: online</span>
      <button id="mrh-refresh-btn" type="button" class="btn btn-secondary">Refresh</button>
    </div>
  </header>

  <div class="layout">
    <nav class="sidebar" aria-label="DevTools Views">
      <button type="button" class="nav-btn active" data-view="dashboard">Dashboard</button>
      <button type="button" class="nav-btn" data-view="recordings">Recordings Explorer</button>
      <button type="button" class="nav-btn" data-view="inspector">Request / Response Inspector</button>
      <button type="button" class="nav-btn" data-view="editor">Live Response Editor</button>
      <button type="button" class="nav-btn" data-view="chaos">Chaos Scenario Manager</button>
      <button type="button" class="nav-btn" data-view="network">Network Simulator</button>
      <button type="button" class="nav-btn" data-view="comparator">Request Comparator</button>
      <button type="button" class="nav-btn" data-view="activity">Activity Monitor</button>
    </nav>

    <main class="workspace">
      <div id="mrh-toast" class="toast hidden" role="status" aria-live="polite"></div>

      <!-- 1. Dashboard -->
      <section id="view-dashboard" class="view active">
        <h2>Dashboard</h2>
        <div class="kpi-grid" id="dashboard-kpis"></div>
        <div class="card">
          <div class="card-header">
            <h3>Recent Activity</h3>
            <button type="button" class="btn btn-secondary btn-sm" id="dash-open-activity">View All</button>
          </div>
          <div id="dashboard-recent" class="table-wrap"></div>
        </div>
      </section>

      <!-- 2. Recordings Explorer -->
      <section id="view-recordings" class="view">
        <div class="view-header">
          <h2>Recordings Explorer</h2>
          <div class="actions">
            <button type="button" class="btn btn-secondary" id="rec-export-btn">Export JSON</button>
            <button type="button" class="btn btn-secondary" id="rec-import-toggle">Import JSON</button>
          </div>
        </div>
        <div id="rec-import-panel" class="card hidden">
          <h3>Import Recordings (FixtureFileSchema or FixtureEntry[])</h3>
          <textarea id="rec-import-json" rows="6" placeholder='{"schemaVersion": 1, "fixtures": []}'></textarea>
          <div class="actions">
            <button type="button" class="btn btn-primary" id="rec-import-submit">Import Now</button>
            <button type="button" class="btn btn-secondary" id="rec-import-cancel">Cancel</button>
          </div>
        </div>
        <div class="filter-bar">
          <input id="rec-search" type="search" placeholder="Search URL, method, signature..." />
          <select id="rec-method" aria-label="Filter by method">
            <option value="">All Methods</option>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
            <option value="PUT">PUT</option>
            <option value="PATCH">PATCH</option>
            <option value="DELETE">DELETE</option>
          </select>
          <select id="rec-protocol" aria-label="Filter by protocol">
            <option value="">All Protocols</option>
            <option value="rest">REST</option>
            <option value="jsonrpc">JSON-RPC</option>
            <option value="graphql">GraphQL</option>
            <option value="custom">Custom</option>
          </select>
          <input id="rec-status" type="number" min="100" max="599" placeholder="Status" />
          <button type="button" class="btn btn-primary" id="rec-filter-btn">Filter</button>
        </div>
        <div class="card">
          <div id="recordings-table" class="table-wrap"></div>
        </div>
        <div class="card">
          <h3>Recorded Real-Time Sessions (WebSocket &amp; SSE)</h3>
          <div id="realtime-table" class="table-wrap"></div>
        </div>
      </section>

      <!-- 3. Request / Response Inspector -->
      <section id="view-inspector" class="view">
        <div class="view-header">
          <h2>Request / Response Inspector</h2>
          <div class="actions">
            <button type="button" class="btn btn-primary" id="insp-edit-btn">Open in Live Editor</button>
            <button type="button" class="btn btn-secondary" id="insp-compare-btn">Compare Original vs Effective</button>
          </div>
        </div>
        <div id="inspector-content" class="card">
          <p class="muted">Select a recording in Recordings Explorer to inspect full request and response details.</p>
        </div>
      </section>

      <!-- 4. Live Response Editor -->
      <section id="view-editor" class="view">
        <div class="view-header">
          <h2>Live Response Editor</h2>
          <div class="actions">
            <button type="button" class="btn btn-secondary" id="ed-preview-btn">Preview Diff</button>
            <button type="button" class="btn btn-primary" id="ed-apply-btn">Apply Live Override</button>
            <button type="button" class="btn btn-secondary" id="ed-restore-btn">Restore Original</button>
            <button type="button" class="btn btn-danger" id="ed-save-perm-btn">Save Permanently</button>
          </div>
        </div>
        <div class="card form-grid">
          <label class="full-width">
            <span>Target Recording</span>
            <select id="ed-recording-select"></select>
          </label>
          <label>
            <span>HTTP Status Code</span>
            <input id="ed-status" type="number" min="100" max="599" value="200" />
          </label>
          <label>
            <span>Status Text</span>
            <input id="ed-status-text" type="text" value="OK" />
          </label>
          <label class="full-width">
            <span>Response Headers (JSON Object)</span>
            <textarea id="ed-headers" rows="4">{}</textarea>
          </label>
          <label class="full-width">
            <span>Response Body (JSON or Text) <span id="ed-json-status" class="badge badge-ok">Valid JSON</span></span>
            <textarea id="ed-body" rows="10">{}</textarea>
          </label>
        </div>
        <div id="ed-preview-box" class="card hidden">
          <h3>Modification Preview (Original vs Edited)</h3>
          <div id="ed-preview-diff"></div>
        </div>
      </section>

      <!-- 5. Chaos Scenario Manager -->
      <section id="view-chaos" class="view">
        <div class="view-header">
          <h2>Chaos Scenario Manager</h2>
          <div class="actions">
            <label class="inline-control">
              <span>PRNG Seed</span>
              <input id="chaos-seed-input" type="text" placeholder="e.g. qa-run-42" />
            </label>
            <button type="button" class="btn btn-secondary" id="chaos-seed-apply">Set Seed</button>
            <button type="button" class="btn btn-secondary" id="chaos-reset-btn">Reset Chaos</button>
          </div>
        </div>

        <form id="chaos-form" class="card form-grid">
          <h3 class="full-width">Create / Update Chaos Scenario</h3>
          <input type="hidden" id="ch-id" />
          <label>
            <span>Scenario Name *</span>
            <input id="ch-name" type="text" required placeholder="checkout-503-outage" />
          </label>
          <label>
            <span>Description</span>
            <input id="ch-desc" type="text" placeholder="Simulate transient payment gateway failure" />
          </label>
          <label>
            <span>URL Pattern (substring or wildcard)</span>
            <input id="ch-url" type="text" placeholder="/api/orders" />
          </label>
          <label>
            <span>Methods (comma-separated, optional)</span>
            <input id="ch-methods" type="text" placeholder="GET, POST" />
          </label>
          <label>
            <span>Protocols (comma-separated, optional)</span>
            <input id="ch-protocols" type="text" placeholder="rest, graphql, jsonrpc, websocket, sse" />
          </label>
          <label>
            <span>Fault Type</span>
            <select id="ch-fault-type">
              <option value="http-error">http-error</option>
              <option value="network-failure">network-failure</option>
              <option value="malformed-response">malformed-response</option>
              <option value="latency">latency</option>
            </select>
          </label>
          <label>
            <span>Probability (0.0 – 1.0)</span>
            <input id="ch-prob" type="number" step="0.05" min="0" max="1" value="1" />
          </label>
          <label>
            <span>Priority (higher runs first)</span>
            <input id="ch-priority" type="number" value="10" />
          </label>
          <label>
            <span>Duration ms (optional)</span>
            <input id="ch-duration" type="number" min="0" placeholder="Unlimited" />
          </label>
          <label>
            <span>Max Executions (optional)</span>
            <input id="ch-max-exec" type="number" min="1" placeholder="Unlimited" />
          </label>
          <label>
            <span>HTTP Error Status</span>
            <select id="ch-http-status">
              <option value="400">400 Bad Request</option>
              <option value="401">401 Unauthorized</option>
              <option value="403">403 Forbidden</option>
              <option value="404">404 Not Found</option>
              <option value="408">408 Request Timeout</option>
              <option value="429">429 Too Many Requests</option>
              <option value="500">500 Internal Server Error</option>
              <option value="502">502 Bad Gateway</option>
              <option value="503" selected>503 Service Unavailable</option>
              <option value="504">504 Gateway Timeout</option>
            </select>
          </label>
          <label>
            <span>HTTP Error Body (JSON)</span>
            <input id="ch-http-body" type="text" value='{"error":"Simulated chaos failure"}' />
          </label>
          <label>
            <span>Network Failure Type</span>
            <select id="ch-net-failure">
              <option value="disconnect">disconnect</option>
              <option value="connection-reset">connection-reset</option>
              <option value="abort">abort</option>
              <option value="timeout">timeout</option>
              <option value="intermittent">intermittent</option>
              <option value="dns-failure">dns-failure</option>
              <option value="random-network">random-network</option>
            </select>
          </label>
          <label>
            <span>Malformed Response Type</span>
            <select id="ch-malformed">
              <option value="invalid-json">invalid-json</option>
              <option value="empty">empty</option>
              <option value="truncated">truncated</option>
              <option value="missing-fields">missing-fields</option>
              <option value="wrong-types">wrong-types</option>
              <option value="unexpected-structure">unexpected-structure</option>
              <option value="invalid-headers">invalid-headers</option>
              <option value="unexpected-content-type">unexpected-content-type</option>
            </select>
          </label>
          <label>
            <span>Latency ms / Jitter ms</span>
            <div class="inline-pair">
              <input id="ch-latency" type="number" min="0" value="500" placeholder="Latency ms" />
              <input id="ch-jitter" type="number" min="0" value="100" placeholder="Jitter ms" />
            </div>
          </label>
          <div class="full-width actions">
            <button type="submit" class="btn btn-primary">Save Chaos Scenario</button>
            <button type="button" class="btn btn-secondary" id="ch-clear-form">Reset Form</button>
          </div>
        </form>

        <div class="card">
          <h3>Configured Scenarios</h3>
          <div id="chaos-scenarios-list" class="table-wrap"></div>
        </div>
      </section>

      <!-- 6. Network Simulator -->
      <section id="view-network" class="view">
        <h2>Network Simulator</h2>
        <div class="card">
          <h3>Predefined Profiles</h3>
          <div id="net-presets" class="preset-grid"></div>
        </div>
        <div class="card">
          <h3>Active Network Conditions</h3>
          <div id="net-active-summary" class="kpi-grid"></div>
        </div>
        <form id="net-custom-form" class="card form-grid">
          <h3 class="full-width">Custom Network Profile</h3>
          <label>
            <span>Request Latency (ms)</span>
            <input id="net-req-lat" type="number" min="0" value="0" />
          </label>
          <label>
            <span>Response Latency (ms)</span>
            <input id="net-res-lat" type="number" min="0" value="0" />
          </label>
          <label>
            <span>Jitter (ms)</span>
            <input id="net-jitter" type="number" min="0" value="0" />
          </label>
          <label>
            <span>Timeout (ms, blank = none)</span>
            <input id="net-timeout" type="number" min="1" placeholder="None" />
          </label>
          <label>
            <span>Bandwidth (kbps, blank = unlimited)</span>
            <input id="net-bw" type="number" min="1" placeholder="Unlimited" />
          </label>
          <label>
            <span>Intermittent Failure Rate (0–1)</span>
            <input id="net-intermittent" type="number" min="0" max="1" step="0.05" value="0" />
          </label>
          <label class="toggle-chip">
            <input id="net-offline" type="checkbox" />
            <span>Force Offline Mode</span>
          </label>
          <div class="full-width actions">
            <button type="submit" class="btn btn-primary">Apply Custom Profile</button>
          </div>
        </form>
      </section>

      <!-- 7. Request Comparator -->
      <section id="view-comparator" class="view">
        <h2>Request &amp; Response Comparator</h2>
        <div class="card form-grid">
          <label>
            <span>Comparison Target</span>
            <select id="cmp-mode">
              <option value="override">Recording Original vs Live Override</option>
              <option value="responses">Two Custom Responses (JSON)</option>
              <option value="requests">Two Custom Requests (JSON)</option>
            </select>
          </label>
          <label>
            <span>Recording</span>
            <select id="cmp-recording-select"></select>
          </label>
          <label class="full-width" id="cmp-left-wrap">
            <span>Original / Expected JSON</span>
            <textarea id="cmp-left" rows="6">{}</textarea>
          </label>
          <label class="full-width" id="cmp-right-wrap">
            <span>Actual / Modified JSON</span>
            <textarea id="cmp-right" rows="6">{}</textarea>
          </label>
          <div class="full-width actions">
            <button type="button" class="btn btn-primary" id="cmp-run-btn">Compare Differences</button>
          </div>
        </div>
        <div class="card">
          <h3>Diff Result</h3>
          <div id="cmp-summary" class="diff-summary"></div>
          <div id="cmp-result" class="table-wrap"></div>
        </div>
      </section>

      <!-- 8. Activity Monitor -->
      <section id="view-activity" class="view">
        <div class="view-header">
          <h2>Activity Monitor</h2>
          <div class="actions">
            <button type="button" class="btn btn-secondary" id="act-clear-btn">Clear Log</button>
          </div>
        </div>
        <div class="filter-bar">
          <input id="act-search" type="search" placeholder="Filter by URL, error, scenario..." />
          <select id="act-kind" aria-label="Filter activity kind">
            <option value="">All Kinds</option>
            <option value="replay">replay</option>
            <option value="record">record</option>
            <option value="miss">miss</option>
            <option value="passthrough">passthrough</option>
            <option value="chaos">chaos</option>
            <option value="strict-violation">strict-violation</option>
            <option value="override">override</option>
          </select>
          <label class="toggle-chip">
            <input id="act-chaos-only" type="checkbox" />
            <span>Chaos Only</span>
          </label>
          <label class="toggle-chip">
            <input id="act-errors-only" type="checkbox" />
            <span>Errors Only</span>
          </label>
          <button type="button" class="btn btn-primary" id="act-filter-btn">Apply Filter</button>
        </div>
        <div class="card">
          <div id="activity-table" class="table-wrap"></div>
        </div>
      </section>
    </main>
  </div>

  <script src="${scriptSrc}" defer></script>
</body>
</html>`;
}

/**
 * Renders the standalone DevTools Studio stylesheet.
 */
export function renderDevToolsStudioCss(): string {
  return `:root {
  --bg: #0f172a;
  --panel: #1e293b;
  --panel-alt: #162033;
  --border: #334155;
  --text: #e2e8f0;
  --muted: #94a3b8;
  --primary: #38bdf8;
  --primary-fg: #082f49;
  --ok: #22c55e;
  --warn: #f59e0b;
  --danger: #ef4444;
  --radius: 8px;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.45;
}
.hidden { display: none !important; }
.auth-banner {
  background: #7c2d12;
  color: #ffedd5;
  padding: 10px 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.topbar {
  background: var(--panel);
  border-bottom: 1px solid var(--border);
  padding: 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.brand { display: flex; align-items: center; gap: 10px; }
.brand h1 { margin: 0; font-size: 16px; }
.subtitle { margin: 0; font-size: 12px; color: var(--muted); }
.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--warn);
}
.brand-dot.connected { background: var(--ok); }
.brand-dot.disconnected { background: var(--danger); }
.topbar-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.inline-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}
.toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel-alt);
  font-size: 12px;
  cursor: pointer;
}
.layout {
  display: grid;
  grid-template-columns: 220px 1fr;
  min-height: calc(100vh - 60px);
}
@media (max-width: 820px) {
  .layout { grid-template-columns: 1fr; }
  .sidebar { display: flex; overflow-x: auto; border-right: none; border-bottom: 1px solid var(--border); }
}
.sidebar {
  background: var(--panel-alt);
  border-right: 1px solid var(--border);
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-btn {
  text-align: left;
  background: transparent;
  color: var(--text);
  border: none;
  padding: 9px 12px;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 13px;
}
.nav-btn:hover { background: rgba(148, 163, 184, 0.12); }
.nav-btn.active { background: var(--primary); color: var(--primary-fg); font-weight: 600; }
.workspace { padding: 18px 22px; overflow-x: auto; }
.view { display: none; }
.view.active { display: block; }
.view-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.view-header h2, .view > h2 { margin: 0 0 14px 0; font-size: 18px; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  margin-bottom: 16px;
}
.card-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.card h3 { margin: 0 0 10px 0; font-size: 14px; color: #f8fafc; }
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.kpi-card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
}
.kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.kpi-value { font-size: 22px; font-weight: 700; margin-top: 4px; }
.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.preset-btn {
  background: var(--panel-alt);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--radius);
  padding: 10px;
  text-align: left;
  cursor: pointer;
}
.preset-btn.active { border-color: var(--primary); background: rgba(56, 189, 248, 0.14); }
.preset-title { font-weight: 600; font-size: 13px; }
.preset-meta { font-size: 11px; color: var(--muted); margin-top: 4px; }
.filter-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.form-grid label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.form-grid .full-width { grid-column: 1 / -1; }
.inline-pair { display: flex; gap: 6px; }
input, select, textarea {
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 13px;
  font-family: inherit;
}
textarea { font-family: var(--font-mono); font-size: 12px; resize: vertical; }
.btn {
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  background: var(--panel-alt);
  color: var(--text);
}
.btn-sm { padding: 4px 8px; font-size: 11px; }
.btn-primary { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
.btn-secondary { background: var(--panel-alt); color: var(--text); }
.btn-danger { background: rgba(239, 68, 68, 0.16); color: #fca5a5; border-color: #ef4444; }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.badge-ok { background: rgba(34, 197, 94, 0.2); color: #86efac; }
.badge-warn { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
.badge-err { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
.badge-info { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
.badge-neutral { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { color: var(--muted); font-weight: 600; }
pre {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12px;
  margin: 6px 0 12px 0;
}
.diff-added { background: rgba(34, 197, 94, 0.14); color: #86efac; }
.diff-removed { background: rgba(239, 68, 68, 0.14); color: #fca5a5; }
.diff-changed { background: rgba(245, 158, 11, 0.14); color: #fcd34d; }
.diff-summary { display: flex; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
.toast {
  background: var(--panel-alt);
  border: 1px solid var(--primary);
  color: var(--text);
  padding: 8px 12px;
  border-radius: var(--radius);
  margin-bottom: 12px;
  font-size: 12px;
}
.muted { color: var(--muted); font-size: 13px; }
`;
}

/**
 * Renders the standalone DevTools Studio client script.
 * Communicates strictly via the versioned DevTools RPC & SSE endpoints, renders all data via
 * DOM APIs (`createElement` + `textContent`) to prevent XSS, and cleanly handles reconnects.
 */
export function renderDevToolsStudioScript(): string {
  return `(function () {
  "use strict";

  var CHANNEL = "mock-replay-harness:devtools";
  var PROTOCOL_VERSION = 1;
  var bodyEl = document.body;
  var rpcEndpoint = bodyEl.getAttribute("data-rpc-endpoint") || "/api/rpc";
  var eventsEndpoint = bodyEl.getAttribute("data-events-endpoint") || "/api/events";

  var state = {
    token: "",
    status: null,
    recordings: [],
    realtimeSessions: [],
    selectedKey: null,
    chaos: null,
    activity: [],
    eventSource: null,
    reqSeq: 0
  };

  function $(id) { return document.getElementById(id); }

  function clearEl(el) {
    while (el && el.firstChild) el.removeChild(el.firstChild);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showToast(msg, isError) {
    var t = $("mrh-toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.remove("hidden");
    t.style.borderColor = isError ? "#ef4444" : "#38bdf8";
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { t.classList.add("hidden"); }, 3500);
  }

  function initToken() {
    try {
      var params = new URLSearchParams(window.location.search);
      var urlToken = params.get("token");
      if (urlToken) {
        state.token = urlToken;
        if (window.sessionStorage) sessionStorage.setItem("mrh_devtools_token", urlToken);
        params.delete("token");
        var cleanSearch = params.toString();
        var nextUrl = window.location.pathname + (cleanSearch ? "?" + cleanSearch : "") + window.location.hash;
        if (window.history && window.history.replaceState) {
          window.history.replaceState({}, document.title, nextUrl);
        }
        return;
      }
      if (window.sessionStorage) {
        state.token = sessionStorage.getItem("mrh_devtools_token") || "";
      }
    } catch (_err) {
      state.token = "";
    }
  }

  function setConnected(ok, label) {
    var dot = $("mrh-conn-dot");
    var badge = $("mrh-conn-badge");
    if (dot) {
      dot.classList.toggle("connected", ok);
      dot.classList.toggle("disconnected", !ok);
    }
    if (badge) {
      badge.textContent = label || (ok ? "Connected" : "Disconnected");
      badge.className = "badge " + (ok ? "badge-ok" : "badge-err");
    }
  }

  function rpc(action, payload) {
    var id = "studio-" + (++state.reqSeq);
    var headers = { "content-type": "application/json" };
    if (state.token) headers["x-mrh-token"] = state.token;
    return fetch(rpcEndpoint, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({
        channel: CHANNEL,
        protocolVersion: PROTOCOL_VERSION,
        type: "request",
        id: id,
        action: action,
        payload: payload || {}
      })
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!json.ok) {
          if (json.error && json.error.code === "UNAUTHORIZED") {
            $("mrh-auth-banner").classList.remove("hidden");
            setConnected(false, "Auth Required");
          }
          throw new Error((json.error && json.error.message) || "RPC request failed");
        }
        $("mrh-auth-banner").classList.add("hidden");
        setConnected(true, "Connected");
        return json.data;
      });
    }).catch(function (err) {
      setConnected(false, "Disconnected");
      throw err;
    });
  }

  function switchView(viewName) {
    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-view") === viewName);
    });
    document.querySelectorAll(".view").forEach(function (sec) {
      sec.classList.toggle("active", sec.id === "view-" + viewName);
    });
  }

  function renderHeader() {
    var s = state.status;
    if (!s) return;
    $("mrh-app-subtitle").textContent = (s.appInfo && s.appInfo.name ? s.appInfo.name : "DevTools Studio") + " (v" + s.protocolVersion + ")";
    $("mrh-mode-select").value = s.mode;
    $("mrh-scenario-input").value = s.scenario || "default";
    $("mrh-chaos-toggle").checked = Boolean(s.chaosStats && s.chaosStats.enabled);
    $("mrh-profile-badge").textContent = "Network: " + (s.networkProfile ? s.networkProfile.name : "online");
    var saveBtn = $("ed-save-perm-btn");
    if (saveBtn) saveBtn.disabled = !s.allowPersistentSaves;
  }

  function renderDashboard() {
    var s = state.status;
    var grid = $("dashboard-kpis");
    clearEl(grid);
    if (!s) return;
    var failedCount = (s.stats ? s.stats.misses : 0) + (s.chaosStats ? s.chaosStats.totalInjected : 0);
    var cards = [
      ["Total Recorded", s.recordingsCount],
      ["Replayed Hits", s.stats ? s.stats.hits : 0],
      ["Recorded Live", s.stats ? s.stats.recorded : 0],
      ["Misses / Faults", failedCount],
      ["Active Chaos Scenarios", s.chaosStats ? s.chaosStats.activeScenarios : 0],
      ["Current Mode", s.mode],
      ["Network Profile", s.networkProfile ? s.networkProfile.name : "online"],
      ["Live Overrides", s.overridesCount]
    ];
    cards.forEach(function (pair) {
      var card = el("div", "kpi-card");
      card.appendChild(el("div", "kpi-label", pair[0]));
      card.appendChild(el("div", "kpi-value", pair[1]));
      grid.appendChild(card);
    });
    renderActivityTable($("dashboard-recent"), state.activity.slice(-10).reverse());
  }

  function renderRecordings() {
    var container = $("recordings-table");
    clearEl(container);
    if (state.recordings.length === 0) {
      container.appendChild(el("p", "muted", "No recordings match the current filter."));
    } else {
      var table = el("table");
      var thead = el("thead");
      var hr = el("tr");
      ["Method", "URL", "Protocol", "Status", "Scenario", "Actions"].forEach(function (h) {
        hr.appendChild(el("th", "", h));
      });
      thead.appendChild(hr);
      table.appendChild(thead);
      var tbody = el("tbody");
      state.recordings.forEach(function (rec) {
        var tr = el("tr");
        tr.appendChild(el("td", "", rec.method));
        tr.appendChild(el("td", "", rec.url));
        tr.appendChild(el("td", "", rec.protocol));
        var stTd = el("td");
        stTd.appendChild(el("span", "badge " + (rec.status >= 400 ? "badge-err" : "badge-ok"), rec.status));
        if (rec.overridden) {
          stTd.appendChild(document.createTextNode(" "));
          stTd.appendChild(el("span", "badge badge-warn", "overridden"));
        }
        tr.appendChild(stTd);
        tr.appendChild(el("td", "", rec.scenario));
        var actTd = el("td", "actions");

        var inspBtn = el("button", "btn btn-secondary btn-sm", "Inspect");
        inspBtn.type = "button";
        inspBtn.addEventListener("click", function () {
          state.selectedKey = rec.key;
          renderInspector();
          switchView("inspector");
        });
        actTd.appendChild(inspBtn);

        var editBtn = el("button", "btn btn-primary btn-sm", "Edit");
        editBtn.type = "button";
        editBtn.addEventListener("click", function () {
          state.selectedKey = rec.key;
          populateEditor(rec);
          switchView("editor");
        });
        actTd.appendChild(editBtn);

        var delBtn = el("button", "btn btn-danger btn-sm", "Delete");
        delBtn.type = "button";
        delBtn.addEventListener("click", function () {
          if (!window.confirm("Delete recording " + rec.method + " " + rec.url + "?")) return;
          rpc("deleteRecording", { key: rec.key, confirm: true }).then(function () {
            showToast("Recording deleted.");
            refreshAll();
          }).catch(function (e) { showToast(e.message, true); });
        });
        actTd.appendChild(delBtn);

        tr.appendChild(actTd);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      container.appendChild(table);
    }

    var rtBox = $("realtime-table");
    clearEl(rtBox);
    if (state.realtimeSessions.length === 0) {
      rtBox.appendChild(el("p", "muted", "No real-time sessions recorded."));
    } else {
      var rTable = el("table");
      var rHead = el("thead");
      var rHr = el("tr");
      ["Kind", "URL", "Events", "Duration ms"].forEach(function (h) { rHr.appendChild(el("th", "", h)); });
      rHead.appendChild(rHr);
      rTable.appendChild(rHead);
      var rBody = el("tbody");
      state.realtimeSessions.forEach(function (s) {
        var rTr = el("tr");
        rTr.appendChild(el("td", "", s.kind));
        rTr.appendChild(el("td", "", s.url));
        rTr.appendChild(el("td", "", s.events ? s.events.length : 0));
        rTr.appendChild(el("td", "", s.durationMs || 0));
        rBody.appendChild(rTr);
      });
      rTable.appendChild(rBody);
      rtBox.appendChild(rTable);
    }

    syncRecordingSelects();
  }

  function syncRecordingSelects() {
    ["ed-recording-select", "cmp-recording-select"].forEach(function (id) {
      var sel = $(id);
      if (!sel) return;
      clearEl(sel);
      state.recordings.forEach(function (rec) {
        var opt = document.createElement("option");
        opt.value = rec.key;
        opt.textContent = rec.method + " " + rec.url + " (" + rec.status + ")" + (rec.overridden ? " [edited]" : "");
        sel.appendChild(opt);
      });
      if (state.selectedKey) sel.value = state.selectedKey;
    });
  }

  function findSelectedRecording() {
    return state.recordings.find(function (r) { return r.key === state.selectedKey; }) || state.recordings[0] || null;
  }

  function renderInspector() {
    var box = $("inspector-content");
    clearEl(box);
    var rec = findSelectedRecording();
    if (!rec) {
      box.appendChild(el("p", "muted", "No recording selected."));
      return;
    }
    state.selectedKey = rec.key;
    box.appendChild(el("h3", "", rec.method + " " + rec.url));
    var meta = el("p", "muted", "Protocol: " + rec.protocol + " | Status: " + rec.status + " | Scenario: " + rec.scenario + " | Session: " + rec.sessionId + " | Recorded: " + rec.recordedAt);
    box.appendChild(meta);

    box.appendChild(el("h3", "", "Request Headers"));
    box.appendChild(el("pre", "", JSON.stringify(rec.entry.request.headers || {}, null, 2)));
    box.appendChild(el("h3", "", "Request Body"));
    box.appendChild(el("pre", "", JSON.stringify(rec.entry.request.body, null, 2)));
    if (rec.entry.protocolMeta) {
      box.appendChild(el("h3", "", "Protocol Metadata"));
      box.appendChild(el("pre", "", JSON.stringify(rec.entry.protocolMeta, null, 2)));
    }
    box.appendChild(el("h3", "", "Effective Response Headers" + (rec.overridden ? " (Live Override Active)" : "")));
    box.appendChild(el("pre", "", JSON.stringify(rec.effectiveEntry.response.headers || {}, null, 2)));
    box.appendChild(el("h3", "", "Effective Response Body"));
    box.appendChild(el("pre", "", JSON.stringify(rec.effectiveEntry.response.body, null, 2)));
  }

  function populateEditor(rec) {
    if (!rec) return;
    state.selectedKey = rec.key;
    var sel = $("ed-recording-select");
    if (sel) sel.value = rec.key;
    $("ed-status").value = String(rec.effectiveEntry.response.status);
    $("ed-status-text").value = rec.effectiveEntry.response.statusText || "";
    $("ed-headers").value = JSON.stringify(rec.effectiveEntry.response.headers || {}, null, 2);
    var bodyVal = rec.effectiveEntry.response.body;
    $("ed-body").value = typeof bodyVal === "string" ? bodyVal : JSON.stringify(bodyVal, null, 2);
    validateEditorJson();
  }

  function validateEditorJson() {
    var badge = $("ed-json-status");
    try {
      JSON.parse($("ed-body").value);
      badge.textContent = "Valid JSON";
      badge.className = "badge badge-ok";
      return true;
    } catch (_err) {
      badge.textContent = "Plain Text / Non-JSON";
      badge.className = "badge badge-warn";
      return false;
    }
  }

  function buildEditorPatch() {
    var status = Number($("ed-status").value);
    var statusText = $("ed-status-text").value;
    var headers = JSON.parse($("ed-headers").value || "{}");
    var rawBody = $("ed-body").value;
    var body = rawBody;
    try { body = JSON.parse(rawBody); } catch (_err) { body = rawBody; }
    return { status: status, statusText: statusText, headers: headers, body: body };
  }

  function renderDiffInto(summaryEl, resultEl, report) {
    clearEl(summaryEl);
    clearEl(resultEl);
    if (!report) return;
    summaryEl.appendChild(el("span", "badge " + (report.equal ? "badge-ok" : "badge-warn"), report.equal ? "Identical" : report.summary.total + " difference(s)"));
    summaryEl.appendChild(el("span", "badge badge-ok", "+" + report.summary.added + " added"));
    summaryEl.appendChild(el("span", "badge badge-err", "-" + report.summary.removed + " removed"));
    summaryEl.appendChild(el("span", "badge badge-warn", "~" + report.summary.changed + " changed"));

    if (report.entries.length === 0) {
      resultEl.appendChild(el("p", "muted", "No differences detected."));
      return;
    }
    var table = el("table");
    var thead = el("thead");
    var hr = el("tr");
    ["Path", "Change", "Original", "Modified / Actual"].forEach(function (h) { hr.appendChild(el("th", "", h)); });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el("tbody");
    report.entries.forEach(function (d) {
      var tr = el("tr", "diff-" + d.kind);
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
    var c = state.chaos;
    if (!c) return;
    $("chaos-seed-input").value = c.seed !== null && c.seed !== undefined ? String(c.seed) : "";

    var listBox = $("chaos-scenarios-list");
    clearEl(listBox);
    if (!c.scenarios || c.scenarios.length === 0) {
      listBox.appendChild(el("p", "muted", "No chaos scenarios configured yet."));
    } else {
      var table = el("table");
      var thead = el("thead");
      var hr = el("tr");
      ["Name", "Fault", "Target", "Prob", "Priority", "Executions", "Status", "Actions"].forEach(function (h) {
        hr.appendChild(el("th", "", h));
      });
      thead.appendChild(hr);
      table.appendChild(thead);
      var tbody = el("tbody");
      c.scenarios.forEach(function (sc) {
        var tr = el("tr");
        tr.appendChild(el("td", "", sc.name + (sc.description ? " — " + sc.description : "")));
        tr.appendChild(el("td", "", sc.type));
        var urlDisplay = sc.url && sc.url.length ? sc.url.map(String).join(", ") : "*";
        tr.appendChild(el("td", "", urlDisplay + (sc.methods && sc.methods.length ? " [" + sc.methods.join(",") + "]" : "")));
        tr.appendChild(el("td", "", String(sc.probability)));
        tr.appendChild(el("td", "", String(sc.priority)));
        tr.appendChild(el("td", "", sc.executions + (sc.maxExecutions !== null ? " / " + sc.maxExecutions : "")));
        var st = el("td");
        st.appendChild(el("span", "badge " + (sc.enabled ? "badge-ok" : "badge-neutral"), sc.enabled ? "Active" : "Disabled"));
        tr.appendChild(st);
        var act = el("td", "actions");
        var togBtn = el("button", "btn btn-secondary btn-sm", sc.enabled ? "Disable" : "Enable");
        togBtn.type = "button";
        togBtn.addEventListener("click", function () {
          rpc("toggleChaosScenario", { id: sc.id, enabled: !sc.enabled }).then(function () {
            showToast("Scenario " + sc.name + (sc.enabled ? " disabled." : " enabled."));
            refreshAll();
          }).catch(function (e) { showToast(e.message, true); });
        });
        act.appendChild(togBtn);

        var delBtn = el("button", "btn btn-danger btn-sm", "Delete");
        delBtn.type = "button";
        delBtn.addEventListener("click", function () {
          rpc("deleteChaosScenario", { id: sc.id }).then(function () {
            showToast("Scenario deleted.");
            refreshAll();
          }).catch(function (e) { showToast(e.message, true); });
        });
        act.appendChild(delBtn);

        tr.appendChild(act);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      listBox.appendChild(table);
    }

    renderNetwork();
  }

  function renderNetwork() {
    var c = state.chaos;
    if (!c) return;
    var active = c.networkProfile;
    var presetsBox = $("net-presets");
    clearEl(presetsBox);
    (c.availableProfiles || []).forEach(function (prof) {
      var btn = el("button", "preset-btn" + (active && active.name === prof.name ? " active" : ""));
      btn.type = "button";
      btn.appendChild(el("div", "preset-title", prof.name));
      var kbps = prof.bandwidthBytesPerSec ? Math.round((prof.bandwidthBytesPerSec * 8) / 1000) : null;
      var metaText = prof.offline
        ? "Offline — all requests fail"
        : "Req " + prof.requestLatencyMs + "ms / Res " + prof.responseLatencyMs + "ms / Jitter " + prof.jitterMs + "ms" + (kbps ? " / " + kbps + " kbps" : "");
      btn.appendChild(el("div", "preset-meta", metaText));
      btn.addEventListener("click", function () {
        rpc("setNetworkProfile", { profile: prof.name }).then(function () {
          showToast("Active network profile: " + prof.name);
          refreshAll();
        }).catch(function (e) { showToast(e.message, true); });
      });
      presetsBox.appendChild(btn);
    });

    var summaryBox = $("net-active-summary");
    clearEl(summaryBox);
    if (active) {
      var activeKbps = active.bandwidthBytesPerSec ? Math.round((active.bandwidthBytesPerSec * 8) / 1000) : null;
      [
        ["Profile", active.name],
        ["Request Latency", active.requestLatencyMs + " ms"],
        ["Response Latency", active.responseLatencyMs + " ms"],
        ["Jitter", active.jitterMs + " ms"],
        ["Timeout", active.timeoutMs ? active.timeoutMs + " ms" : "None"],
        ["Bandwidth", activeKbps ? activeKbps + " kbps" : "Unlimited"],
        ["Offline", active.offline ? "Yes" : "No"]
      ].forEach(function (pair) {
        var card = el("div", "kpi-card");
        card.appendChild(el("div", "kpi-label", pair[0]));
        card.appendChild(el("div", "kpi-value", pair[1]));
        summaryBox.appendChild(card);
      });
      $("net-req-lat").value = String(active.requestLatencyMs);
      $("net-res-lat").value = String(active.responseLatencyMs);
      $("net-jitter").value = String(active.jitterMs);
      $("net-timeout").value = active.timeoutMs ? String(active.timeoutMs) : "";
      $("net-bw").value = activeKbps ? String(activeKbps) : "";
      $("net-intermittent").value = String(active.intermittentDropProbability || 0);
      $("net-offline").checked = Boolean(active.offline);
    }
  }

  function renderActivityTable(container, events) {
    clearEl(container);
    if (!events || events.length === 0) {
      container.appendChild(el("p", "muted", "No activity events recorded."));
      return;
    }
    var table = el("table");
    var thead = el("thead");
    var hr = el("tr");
    ["Time", "Kind", "Protocol", "Method", "URL", "Status", "Details"].forEach(function (h) {
      hr.appendChild(el("th", "", h));
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el("tbody");
    events.forEach(function (ev) {
      var tr = el("tr");
      tr.appendChild(el("td", "", ev.timestamp ? ev.timestamp.slice(11, 23) : ""));
      var kindTd = el("td");
      var kClass = ev.kind === "chaos" || ev.kind === "miss" || ev.kind === "strict-violation" ? "badge-err" : ev.kind === "override" ? "badge-warn" : "badge-info";
      kindTd.appendChild(el("span", "badge " + kClass, ev.kind));
      tr.appendChild(kindTd);
      tr.appendChild(el("td", "", ev.protocol || "rest"));
      tr.appendChild(el("td", "", ev.method || ""));
      tr.appendChild(el("td", "", ev.url || ""));
      tr.appendChild(el("td", "", ev.status !== undefined && ev.status !== null ? String(ev.status) : "-"));
      var details = [ev.chaosScenario ? "scenario=" + ev.chaosScenario : "", ev.faultType ? "fault=" + ev.faultType : "", ev.error || ""].filter(Boolean).join(" | ");
      tr.appendChild(el("td", "", details));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function loadRecordings() {
    var payload = {
      search: $("rec-search").value,
      method: $("rec-method").value,
      protocol: $("rec-protocol").value
    };
    var statusVal = $("rec-status").value;
    if (statusVal) payload.status = Number(statusVal);
    return rpc("getRecordings", payload).then(function (data) {
      state.recordings = data.recordings || [];
      state.realtimeSessions = data.realtimeSessions || [];
      renderRecordings();
      renderInspector();
    });
  }

  function loadActivity() {
    var filter = {
      search: $("act-search").value,
      kind: $("act-kind").value || undefined,
      chaosOnly: $("act-chaos-only").checked || undefined,
      errorsOnly: $("act-errors-only").checked || undefined,
      limit: 200
    };
    return rpc("getActivity", { filter: filter }).then(function (data) {
      state.activity = data.events || [];
      renderActivityTable($("activity-table"), state.activity.slice().reverse());
      renderDashboard();
    });
  }

  function refreshAll() {
    return Promise.all([
      rpc("getStatus").then(function (s) { state.status = s; renderHeader(); renderDashboard(); }),
      loadRecordings(),
      rpc("getChaosState").then(function (c) { state.chaos = c; renderChaos(); }),
      loadActivity()
    ]).catch(function (err) {
      showToast(err.message, true);
    });
  }

  function connectEvents() {
    if (state.eventSource) {
      try { state.eventSource.close(); } catch (_err) { /* ignore */ }
      state.eventSource = null;
    }
    if (typeof EventSource !== "function") return;
    var url = eventsEndpoint + (state.token ? (eventsEndpoint.indexOf("?") >= 0 ? "&" : "?") + "token=" + encodeURIComponent(state.token) : "");
    var es = new EventSource(url);
    state.eventSource = es;
    es.addEventListener("status", function (ev) {
      try {
        state.status = JSON.parse(ev.data);
        renderHeader();
        renderDashboard();
      } catch (_err) { /* ignore */ }
    });
    es.addEventListener("activity", function (ev) {
      try {
        var item = JSON.parse(ev.data);
        state.activity.push(item);
        if (state.activity.length > 500) state.activity.shift();
        renderActivityTable($("activity-table"), state.activity.slice().reverse());
        renderDashboard();
      } catch (_err) { /* ignore */ }
    });
    es.addEventListener("chaos", function () {
      rpc("getChaosState").then(function (c) { state.chaos = c; renderChaos(); }).catch(function () {});
    });
    es.addEventListener("recordings", function () {
      loadRecordings().catch(function () {});
    });
  }

  function wireUi() {
    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        switchView(btn.getAttribute("data-view"));
      });
    });

    $("dash-open-activity").addEventListener("click", function () { switchView("activity"); });
    $("mrh-refresh-btn").addEventListener("click", function () { refreshAll(); });

    $("mrh-token-submit").addEventListener("click", function () {
      state.token = $("mrh-token-input").value.trim();
      if (window.sessionStorage && state.token) sessionStorage.setItem("mrh_devtools_token", state.token);
      refreshAll().then(connectEvents);
    });

    $("mrh-mode-select").addEventListener("change", function (e) {
      rpc("setMode", { mode: e.target.value }).then(function (s) {
        state.status = s;
        renderHeader();
        renderDashboard();
        showToast("Mode switched to " + s.mode);
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("mrh-scenario-apply").addEventListener("click", function () {
      var scenario = $("mrh-scenario-input").value.trim() || "default";
      rpc("setScenario", { scenario: scenario }).then(function (s) {
        state.status = s;
        renderHeader();
        showToast("Scenario set to " + s.scenario);
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("mrh-chaos-toggle").addEventListener("change", function (e) {
      rpc("setChaosEnabled", { enabled: e.target.checked }).then(function () {
        showToast("Chaos Engine " + (e.target.checked ? "enabled" : "disabled"));
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("rec-filter-btn").addEventListener("click", function () { loadRecordings(); });
    $("rec-export-btn").addEventListener("click", function () {
      rpc("exportRecordings").then(function (schema) {
        var blob = new Blob([JSON.stringify(schema, null, 2)], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "mock-replay-recordings.json";
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        showToast("Exported " + schema.fixtures.length + " recording(s).");
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("rec-import-toggle").addEventListener("click", function () {
      $("rec-import-panel").classList.toggle("hidden");
    });
    $("rec-import-cancel").addEventListener("click", function () {
      $("rec-import-panel").classList.add("hidden");
    });
    $("rec-import-submit").addEventListener("click", function () {
      try {
        var parsed = JSON.parse($("rec-import-json").value);
        rpc("importRecordings", { data: parsed }).then(function (res) {
          $("rec-import-panel").classList.add("hidden");
          showToast("Imported " + res.importedCount + " recording(s).");
          refreshAll();
        }).catch(function (err) { showToast(err.message, true); });
      } catch (_err) {
        showToast("Invalid JSON in import box.", true);
      }
    });

    $("insp-edit-btn").addEventListener("click", function () {
      var rec = findSelectedRecording();
      if (rec) { populateEditor(rec); switchView("editor"); }
    });
    $("insp-compare-btn").addEventListener("click", function () {
      var rec = findSelectedRecording();
      if (!rec) return;
      $("cmp-mode").value = "override";
      $("cmp-recording-select").value = rec.key;
      switchView("comparator");
      $("cmp-run-btn").click();
    });

    $("ed-recording-select").addEventListener("change", function (e) {
      var rec = state.recordings.find(function (r) { return r.key === e.target.value; });
      if (rec) populateEditor(rec);
    });
    $("ed-body").addEventListener("input", validateEditorJson);

    $("ed-preview-btn").addEventListener("click", function () {
      var key = $("ed-recording-select").value;
      var rec = state.recordings.find(function (r) { return r.key === key; });
      if (!rec) return;
      try {
        var patch = buildEditorPatch();
        rpc("compareResponses", { original: rec.entry.response, modified: patch }).then(function (data) {
          $("ed-preview-box").classList.remove("hidden");
          var dummySummary = el("div", "diff-summary");
          var box = $("ed-preview-diff");
          clearEl(box);
          box.appendChild(dummySummary);
          var tblWrap = el("div");
          box.appendChild(tblWrap);
          renderDiffInto(dummySummary, tblWrap, data.diff);
        }).catch(function (err) { showToast(err.message, true); });
      } catch (err) {
        showToast("Invalid headers JSON: " + err.message, true);
      }
    });

    $("ed-apply-btn").addEventListener("click", function () {
      var key = $("ed-recording-select").value;
      if (!key) return;
      try {
        var patch = buildEditorPatch();
        rpc("updateResponseOverride", Object.assign({ key: key }, patch)).then(function () {
          showToast("Live response override applied (original recording untouched).");
          refreshAll();
        }).catch(function (err) { showToast(err.message, true); });
      } catch (err) {
        showToast("Invalid headers JSON: " + err.message, true);
      }
    });

    $("ed-restore-btn").addEventListener("click", function () {
      var key = $("ed-recording-select").value;
      if (!key) return;
      rpc("restoreResponseOverride", { key: key }).then(function () {
        showToast("Restored original recorded response.");
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("ed-save-perm-btn").addEventListener("click", function () {
      var key = $("ed-recording-select").value;
      if (!key) return;
      if (!window.confirm("Permanently overwrite this recording with the active live override?")) return;
      rpc("saveOverridePermanently", { key: key, confirm: true }).then(function () {
        showToast("Override permanently saved to recording.");
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("chaos-seed-apply").addEventListener("click", function () {
      var raw = $("chaos-seed-input").value.trim();
      var seed = raw === "" ? null : raw;
      rpc("setChaosSeed", { seed: seed }).then(function () {
        showToast("Chaos seed updated.");
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("chaos-reset-btn").addEventListener("click", function () {
      rpc("resetChaos").then(function () {
        showToast("Chaos state reset.");
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("ch-clear-form").addEventListener("click", function () { $("chaos-form").reset(); $("ch-id").value = ""; });

    $("chaos-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var faultType = $("ch-fault-type").value;
      var urls = $("ch-url").value.trim() ? [$("ch-url").value.trim()] : undefined;
      var methods = $("ch-methods").value.split(",").map(function (m) { return m.trim().toUpperCase(); }).filter(Boolean);
      var protocols = $("ch-protocols").value.split(",").map(function (p) { return p.trim().toLowerCase(); }).filter(Boolean);
      var scenario = {
        name: $("ch-name").value.trim(),
        description: $("ch-desc").value.trim() || undefined,
        url: urls,
        methods: methods.length ? methods : undefined,
        protocols: protocols.length ? protocols : undefined,
        type: faultType,
        probability: Number($("ch-prob").value),
        priority: Number($("ch-priority").value),
        enabled: true
      };
      if ($("ch-id").value) scenario.id = $("ch-id").value;
      if ($("ch-duration").value) scenario.durationMs = Number($("ch-duration").value);
      if ($("ch-max-exec").value) scenario.maxExecutions = Number($("ch-max-exec").value);
      if (faultType === "http-error") {
        var parsedBody = $("ch-http-body").value;
        try { parsedBody = JSON.parse(parsedBody); } catch (_e) { /* keep text */ }
        scenario.httpError = { status: Number($("ch-http-status").value), body: parsedBody };
      } else if (faultType === "network-failure") {
        scenario.networkFailure = $("ch-net-failure").value;
      } else if (faultType === "malformed-response") {
        scenario.malformed = { type: $("ch-malformed").value };
      } else if (faultType === "latency") {
        scenario.latency = { latencyMs: Number($("ch-latency").value || 0), jitterMs: Number($("ch-jitter").value || 0) };
      }
      rpc("upsertChaosScenario", { scenario: scenario }).then(function () {
        return rpc("setChaosEnabled", { enabled: true });
      }).then(function () {
        showToast("Chaos scenario saved & activated.");
        $("chaos-form").reset();
        $("ch-id").value = "";
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("net-custom-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var kbps = $("net-bw").value ? Number($("net-bw").value) : null;
      var profile = {
        name: "custom",
        requestLatencyMs: Number($("net-req-lat").value || 0),
        responseLatencyMs: Number($("net-res-lat").value || 0),
        jitterMs: Number($("net-jitter").value || 0),
        timeoutMs: $("net-timeout").value ? Number($("net-timeout").value) : null,
        bandwidthBytesPerSec: kbps ? Math.round((kbps * 1000) / 8) : null,
        intermittentDropProbability: Number($("net-intermittent").value || 0),
        offline: $("net-offline").checked
      };
      rpc("setNetworkProfile", { profile: profile }).then(function () {
        showToast("Custom network profile applied.");
        refreshAll();
      }).catch(function (err) { showToast(err.message, true); });
    });

    $("cmp-run-btn").addEventListener("click", function () {
      var mode = $("cmp-mode").value;
      if (mode === "override") {
        var key = $("cmp-recording-select").value;
        if (!key) { showToast("Select a recording first.", true); return; }
        rpc("compareResponses", { key: key }).then(function (data) {
          $("cmp-left").value = JSON.stringify(data.original, null, 2);
          $("cmp-right").value = JSON.stringify(data.modified, null, 2);
          renderDiffInto($("cmp-summary"), $("cmp-result"), data.diff);
        }).catch(function (err) { showToast(err.message, true); });
      } else if (mode === "responses") {
        try {
          var left = JSON.parse($("cmp-left").value);
          var right = JSON.parse($("cmp-right").value);
          rpc("compareResponses", { original: left, modified: right }).then(function (data) {
            renderDiffInto($("cmp-summary"), $("cmp-result"), data.diff);
          }).catch(function (err) { showToast(err.message, true); });
        } catch (err) {
          showToast("Invalid JSON in comparator: " + err.message, true);
        }
      } else {
        try {
          var reqL = JSON.parse($("cmp-left").value);
          var reqR = JSON.parse($("cmp-right").value);
          rpc("compareRequests", { original: reqL, actual: reqR }).then(function (data) {
            renderDiffInto($("cmp-summary"), $("cmp-result"), data.diff);
          }).catch(function (err) { showToast(err.message, true); });
        } catch (err) {
          showToast("Invalid JSON in comparator: " + err.message, true);
        }
      }
    });

    $("act-filter-btn").addEventListener("click", function () { loadActivity(); });
    $("act-clear-btn").addEventListener("click", function () {
      rpc("clearActivity").then(function () {
        state.activity = [];
        renderActivityTable($("activity-table"), []);
        renderDashboard();
        showToast("Activity log cleared.");
      }).catch(function (err) { showToast(err.message, true); });
    });
  }

  initToken();
  wireUi();
  refreshAll().then(connectEvents);
})();`;
}
