/**
 * Lightweight, structured developer feedback logger for Mock & Replay Harness.
 * Works seamlessly in both Node.js terminals and browser consoles.
 */

const LEVEL_PRIORITY = Object.freeze({
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4
});

export const VALID_LOG_LEVELS = Object.freeze(["silent", "error", "warn", "info", "debug"]);

function defaultWriter(level, message) {
  if (typeof console === "undefined") return;
  if (level === "error" && typeof console.error === "function") {
    console.error(message);
  } else if (level === "warn" && typeof console.warn === "function") {
    console.warn(message);
  } else if (typeof console.log === "function") {
    console.log(message);
  }
}

/**
 * Formats a concise human-readable label for an HTTP/RPC/GraphQL request.
 * @param {object} info
 * @returns {string}
 */
export function formatRequestLabel(info = {}) {
  if (info.label) return info.label;
  const protocol = info.protocol || "rest";
  const method = (info.method || "GET").toUpperCase();
  const url = info.url || "/";
  if (protocol === "json-rpc") {
    return info.rpcMethod ? `JSON-RPC: ${info.rpcMethod}` : `JSON-RPC: ${url}`;
  }
  if (protocol === "graphql") {
    return info.operationName ? `GraphQL: ${info.operationName}` : `GraphQL: ${url}`;
  }
  if (protocol === "websocket") {
    return `WS ${url}`;
  }
  if (protocol === "sse") {
    return `SSE ${url}`;
  }
  return `${method} ${url}`;
}

/**
 * Builds the formatted developer startup banner.
 * @param {object} details
 * @returns {string}
 */
export function formatStartupBanner(details = {}) {
  const modeLabel = String(details.mode || "replay").toUpperCase();
  const fixturesLocation = details.fixturesLocation || details.fixtureFile || "./fixtures";
  const lines = [
    "",
    "Mock & Replay Harness",
    "",
    `Mode: ${modeLabel}`,
    `Fixtures: ${fixturesLocation}`
  ];

  if (typeof details.fixtureCount === "number" || typeof details.realtimeCount === "number") {
    const parts = [];
    if (typeof details.fixtureCount === "number") {
      parts.push(`${details.fixtureCount} HTTP fixture${details.fixtureCount === 1 ? "" : "s"}`);
    }
    if (typeof details.realtimeCount === "number" && details.realtimeCount > 0) {
      parts.push(
        `${details.realtimeCount} real-time session${details.realtimeCount === 1 ? "" : "s"}`
      );
    }
    if (parts.length > 0) {
      lines.push(`Loaded: ${parts.join(", ")}`);
    }
  }

  if (Array.isArray(details.protocols) && details.protocols.length > 0) {
    lines.push(`Protocols: ${details.protocols.join(", ")}`);
  }

  lines.push("");
  lines.push("All systems ready.");
  lines.push("");
  return lines.join("\n");
}

/**
 * Creates a configurable developer logger instance.
 * @param {object} [options]
 */
export function createLogger(options = {}) {
  const enabled = options.enabled ?? false;
  const level = options.level ?? (enabled ? "info" : "warn");
  const threshold = enabled ? (LEVEL_PRIORITY[level] ?? LEVEL_PRIORITY.info) : 0;
  const writer = typeof options.writer === "function" ? options.writer : defaultWriter;

  function emit(msgLevel, message) {
    const priority = LEVEL_PRIORITY[msgLevel] ?? LEVEL_PRIORITY.info;
    if (!enabled || priority > threshold || threshold === 0) {
      return;
    }
    writer(msgLevel, message);
  }

  return {
    enabled,
    level,
    banner(details) {
      emit("info", formatStartupBanner(details));
    },
    replay(labelOrInfo) {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("info", `[REPLAY] ${label}`);
    },
    record(labelOrInfo) {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("info", `[RECORD] ${label}`);
    },
    passthrough(labelOrInfo) {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("debug", `[PASSTHROUGH] ${label}`);
    },
    miss(labelOrInfo, hint) {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      const suffix = hint ? ` — ${hint}` : "";
      emit("warn", `[MISS] ${label}${suffix}`);
    },
    warn(message) {
      emit("warn", `[WARN] Mock & Replay Harness: ${message}`);
    },
    error(message) {
      emit("error", `[ERROR] Mock & Replay Harness: ${message}`);
    },
    debug(message) {
      emit("debug", `[DEBUG] Mock & Replay Harness: ${message}`);
    }
  };
}
