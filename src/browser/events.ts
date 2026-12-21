/**
 * Shared cross-environment (browser, happy-dom, jsdom, Node.js) event creation,
 * listener dispatch, and URL origin helpers for browser interceptors.
 */

export interface CompatEvent {
  type: string;
  [key: string]: unknown;
}

export type CompatEventListener =
  | ((event: CompatEvent) => void)
  | { handleEvent(event: CompatEvent): void };

export type ListenerOptions = boolean | { once?: boolean } | undefined;

export function getGlobalTarget(): typeof globalThis {
  return typeof window !== "undefined" ? (window as unknown as typeof globalThis) : globalThis;
}

export function createCompatEvent(type: string): Event {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return { type } as unknown as Event;
}

export function createCompatMessageEvent(
  type: string,
  data: unknown,
  origin = "",
  lastEventId = ""
): MessageEvent {
  if (typeof MessageEvent === "function") {
    return new MessageEvent(type, { data, origin, lastEventId });
  }
  return { type, data, origin, lastEventId } as unknown as MessageEvent;
}

export function createCompatCloseEvent(code = 1000, reason = "", wasClean = true): CloseEvent {
  if (typeof CloseEvent === "function") {
    try {
      const ev = new CloseEvent("close", { code, reason, wasClean });
      if (ev.code === code && ev.reason === reason && ev.wasClean === wasClean) {
        return ev;
      }
    } catch {
      // Fall through to custom Event
    }
  }
  const ev = createCompatEvent("close") as unknown as Record<string, unknown>;
  Object.defineProperties(ev, {
    code: { value: code, enumerable: true, configurable: true },
    reason: { value: reason, enumerable: true, configurable: true },
    wasClean: { value: wasClean, enumerable: true, configurable: true }
  });
  return ev as unknown as CloseEvent;
}

export function extractUrlOrigin(url: string, fallbackBase: string): string {
  try {
    return new URL(url, fallbackBase).origin;
  } catch {
    return "";
  }
}

/**
 * Lightweight EventTarget-compatible listener registry supporting `{ once: true }`
 * and both function listeners and EventListenerObject instances.
 */
export class CompatEventRegistry {
  private readonly _listeners = new Map<string, Map<CompatEventListener, { once: boolean }>>();

  add(type: string, listener: CompatEventListener | null | undefined, options?: ListenerOptions): void {
    if (!listener) return;
    let map = this._listeners.get(type);
    if (!map) {
      map = new Map();
      this._listeners.set(type, map);
    }
    const once = Boolean(options && typeof options === "object" && options.once);
    map.set(listener, { once });
  }

  remove(type: string, listener: CompatEventListener | null | undefined): void {
    if (!listener) return;
    this._listeners.get(type)?.delete(listener);
  }

  dispatch(target: unknown, event: CompatEvent): void {
    const listeners = this._listeners.get(event.type);
    if (!listeners || listeners.size === 0) return;

    for (const [listener, meta] of Array.from(listeners.entries())) {
      if (meta.once) {
        listeners.delete(listener);
      }
      if (typeof listener === "function") {
        listener.call(target, event);
      } else if (typeof listener.handleEvent === "function") {
        listener.handleEvent(event);
      }
    }
  }
}
