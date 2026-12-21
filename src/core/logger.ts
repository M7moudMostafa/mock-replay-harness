/**
 * Lightweight, structured developer feedback logger for Mock & Replay Harness.
 * Works seamlessly in both Node.js terminals and browser consoles.
 */

import type {
  LogLevel,
  Logger,
  LoggingOptions,
  RequestLabelInfo,
  StartupBannerDetails
} from "./types.js";

const LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = Object.freeze({
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4
});

export const VALID_LOG_LEVELS: readonly LogLevel[] = Object.freeze([
  "silent",
  "error",
  "warn",
  "info",
  "debug"
]);

function defaultWriter(level: LogLevel, message: string): void {
  if (level === "error") {
    console.error(message);
  } else if (level === "warn") {
    console.warn(message);
  } else {
    console.log(message);
  }
}

/**
 * Formats a concise human-readable label for an HTTP/RPC/GraphQL/real-time request.
 */
export function formatRequestLabel(info: RequestLabelInfo = {}): string {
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
 */
export function formatStartupBanner(details: StartupBannerDetails = {}): string {
  const modeLabel = String(details.mode || "replay").toUpperCase();
  const fixturesLocation = details.fixturesLocation || details.fixtureFile || "./fixtures";
  const lines: string[] = [
    "",
    "Mock & Replay Harness",
    "",
    `Mode: ${modeLabel}`,
    `Fixtures: ${fixturesLocation}`
  ];

  const parts: string[] = [];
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
 */
export function createLogger(options: LoggingOptions = {}): Logger {
  const enabled = options.enabled ?? false;
  const level: LogLevel = options.level ?? (enabled ? "info" : "warn");
  const threshold = enabled ? (LEVEL_PRIORITY[level] ?? LEVEL_PRIORITY.info) : 0;
  const writer = typeof options.writer === "function" ? options.writer : defaultWriter;

  function emit(msgLevel: LogLevel, message: string): void {
    const priority = LEVEL_PRIORITY[msgLevel];
    if (!enabled || priority > threshold || threshold === 0) {
      return;
    }
    writer(msgLevel, message);
  }

  return {
    enabled,
    level,
    banner(details?: StartupBannerDetails): void {
      emit("info", formatStartupBanner(details));
    },
    replay(labelOrInfo: string | RequestLabelInfo): void {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("info", `[REPLAY] ${label}`);
    },
    record(labelOrInfo: string | RequestLabelInfo): void {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("info", `[RECORD] ${label}`);
    },
    passthrough(labelOrInfo: string | RequestLabelInfo): void {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      emit("debug", `[PASSTHROUGH] ${label}`);
    },
    miss(labelOrInfo: string | RequestLabelInfo, hint?: string): void {
      const label =
        typeof labelOrInfo === "string" ? labelOrInfo : formatRequestLabel(labelOrInfo);
      const suffix = hint ? ` — ${hint}` : "";
      emit("warn", `[MISS] ${label}${suffix}`);
    },
    warn(message: string): void {
      emit("warn", `[WARN] Mock & Replay Harness: ${message}`);
    },
    error(message: string): void {
      emit("error", `[ERROR] Mock & Replay Harness: ${message}`);
    },
    debug(message: string): void {
      emit("debug", `[DEBUG] Mock & Replay Harness: ${message}`);
    }
  };
}
