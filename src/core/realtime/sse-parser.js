/**
 * Spec-compliant Server-Sent Events (text/event-stream) incremental parser and formatter.
 * Follows the WHATWG HTML Living Standard EventSource parsing algorithm.
 */

/**
 * Creates a stateful streaming SSE parser that accepts arbitrary string chunks
 * and invokes `onEvent` for each dispatched SSE event.
 *
 * @param {(event: { type: string, data: string, lastEventId: string, retry?: number }) => void} onEvent
 */
export function createSSEParser(onEvent) {
  let buffer = "";
  let eventType = "";
  let dataLines = [];
  let lastEventId = "";
  let retry = undefined;
  let sawField = false;

  function dispatch() {
    if (!sawField && dataLines.length === 0) {
      eventType = "";
      return;
    }

    if (dataLines.length === 0) {
      eventType = "";
      sawField = false;
      return;
    }

    const evt = {
      type: eventType || "message",
      data: dataLines.join("\n"),
      lastEventId,
      ...(retry !== undefined ? { retry } : {})
    };

    eventType = "";
    dataLines = [];
    sawField = false;

    if (typeof onEvent === "function") {
      onEvent(evt);
    }
  }

  function processLine(line) {
    if (line === "") {
      dispatch();
      return;
    }

    // Comment line
    if (line.startsWith(":")) {
      return;
    }

    sawField = true;
    const colonIdx = line.indexOf(":");
    let field;
    let value;

    if (colonIdx === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colonIdx);
      value = line.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
    }

    if (field === "event") {
      eventType = value;
    } else if (field === "data") {
      dataLines.push(value);
    } else if (field === "id") {
      // Per WHATWG spec, ignore id fields containing U+0000 NULL
      if (!value.includes("\u0000")) {
        lastEventId = value;
      }
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) {
        retry = Number(value);
      }
    }
  }

  return {
    feed(chunk) {
      if (!chunk) return;
      buffer += String(chunk);

      // Normalize \r\n and standalone \r safely without splitting a trailing \r before \n
      let cursor = 0;
      while (cursor < buffer.length) {
        const nlIdx = buffer.indexOf("\n", cursor);
        const crIdx = buffer.indexOf("\r", cursor);

        if (nlIdx === -1 && crIdx === -1) {
          break;
        }

        if (crIdx !== -1 && (nlIdx === -1 || crIdx < nlIdx)) {
          // If \r is the very last char of the chunk, wait for the next chunk in case \n follows
          if (crIdx === buffer.length - 1) {
            break;
          }
          const line = buffer.slice(cursor, crIdx);
          processLine(line);
          cursor = buffer[crIdx + 1] === "\n" ? crIdx + 2 : crIdx + 1;
        } else {
          const line = buffer.slice(cursor, nlIdx);
          processLine(line);
          cursor = nlIdx + 1;
        }
      }

      buffer = buffer.slice(cursor);
    },

    flush() {
      if (buffer.length > 0) {
        const trailing = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
        buffer = "";
        processLine(trailing);
      }
      dispatch();
    },

    getLastEventId() {
      return lastEventId;
    },

    getRetry() {
      return retry;
    },

    reset() {
      buffer = "";
      eventType = "";
      dataLines = [];
      lastEventId = "";
      retry = undefined;
      sawField = false;
    }
  };
}

/**
 * Formats an SSE event object into valid `text/event-stream` wire format.
 * @param {{ event?: string, type?: string, id?: string, lastEventId?: string, data?: string, retry?: number }} evt
 * @returns {string}
 */
export function formatSSEEvent(evt = {}) {
  const lines = [];
  const type = evt.event ?? evt.type;
  if (type && type !== "message") {
    lines.push(`event: ${type}`);
  }
  const id = evt.id ?? evt.lastEventId;
  if (id !== undefined && id !== null && id !== "") {
    lines.push(`id: ${id}`);
  }
  if (typeof evt.retry === "number" && Number.isFinite(evt.retry)) {
    lines.push(`retry: ${Math.max(0, Math.round(evt.retry))}`);
  }
  const rawData = evt.data === undefined || evt.data === null ? "" : String(evt.data);
  for (const dataLine of rawData.split(/\r\n|\r|\n/)) {
    lines.push(`data: ${dataLine}`);
  }
  return `${lines.join("\n")}\n\n`;
}
