/**
 * Time-aware, deterministic real-time replay scheduler.
 * Guarantees strict recorded event ordering regardless of machine performance,
 * supports realtime, accelerated, slowed, instant, paused, stepped, and virtual-clock playback,
 * and ensures zero hanging timers after stop/close/cleanup.
 */

export class RealtimeScheduler {
  /**
   * @param {Array<object>} events Ordered recorded events (each with `offsetMs` and optional `seq`)
   * @param {object} [options]
   */
  constructor(events = [], options = {}) {
    this._events = Array.isArray(events)
      ? [...events].sort((a, b) => {
          const seqA = typeof a.seq === "number" ? a.seq : Number.MAX_SAFE_INTEGER;
          const seqB = typeof b.seq === "number" ? b.seq : Number.MAX_SAFE_INTEGER;
          if (seqA !== seqB) return seqA - seqB;
          return (a.offsetMs ?? 0) - (b.offsetMs ?? 0);
        })
      : [];

    this._timing = options.timing ?? "realtime";
    this._speed =
      this._timing === "instant"
        ? Infinity
        : typeof options.speed === "number" && options.speed > 0
          ? options.speed
          : 1;
    this._maxDelayMs =
      typeof options.maxDelayMs === "number" && options.maxDelayMs >= 0
        ? options.maxDelayMs
        : null;
    this._syncOutgoing = Boolean(options.syncOutgoing);
    this._isOutgoingEvent =
      typeof options.isOutgoingEvent === "function"
        ? options.isOutgoingEvent
        : (ev) => ev && (ev.type === "send" || ev.direction === "outgoing");
    this._onEvent = typeof options.onEvent === "function" ? options.onEvent : () => {};
    this._onComplete = typeof options.onComplete === "function" ? options.onComplete : () => {};

    this._index = 0;
    this._lastDispatchedOffsetMs = 0;
    this._status = "idle"; // idle | running | paused | waiting-outgoing | completed | stopped
    this._timer = null;
    this._activeTimers = new Set();
    this._scheduledAtMs = 0;
    this._scheduledDelayMs = 0;
    this._remainingDelayMs = null;
    this._pendingOutgoingCount = 0;
    this._virtualElapsedMs = 0;
  }

  _clearTimer() {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._activeTimers.delete(this._timer);
      this._timer = null;
    }
  }

  _computeDelayMs(event) {
    if (this._timing === "instant" || !Number.isFinite(this._speed)) {
      return 0;
    }
    const targetOffset = typeof event.offsetMs === "number" ? Math.max(0, event.offsetMs) : 0;
    const rawDelta = Math.max(0, targetOffset - this._lastDispatchedOffsetMs);
    let scaled = rawDelta / this._speed;
    if (this._maxDelayMs !== null) {
      scaled = Math.min(scaled, this._maxDelayMs);
    }
    return Math.max(0, Math.round(scaled));
  }

  _scheduleNext(explicitDelayMs) {
    if (this._status !== "running") return;

    // Skip outgoing events in timeline mode; pause at them in syncOutgoing mode
    while (this._index < this._events.length) {
      const candidate = this._events[this._index];
      if (this._isOutgoingEvent(candidate)) {
        if (this._syncOutgoing) {
          if (this._pendingOutgoingCount > 0) {
            this._pendingOutgoingCount -= 1;
            this._lastDispatchedOffsetMs = Math.max(
              this._lastDispatchedOffsetMs,
              candidate.offsetMs ?? 0
            );
            this._index += 1;
            continue;
          }
          this._status = "waiting-outgoing";
          return;
        }
        // In non-sync timeline mode, advance past recorded client-sent frames cleanly
        this._index += 1;
        continue;
      }
      break;
    }

    if (this._index >= this._events.length) {
      this._status = "completed";
      this._onComplete();
      return;
    }

    const nextEvent = this._events[this._index];
    const delayMs =
      typeof explicitDelayMs === "number" ? Math.max(0, explicitDelayMs) : this._computeDelayMs(nextEvent);

    this._scheduledAtMs = Date.now();
    this._scheduledDelayMs = delayMs;
    this._remainingDelayMs = null;

    const timer = setTimeout(() => {
      this._activeTimers.delete(timer);
      if (this._timer === timer) {
        this._timer = null;
      }
      if (this._status !== "running") return;

      this._dispatchCurrent();
      if (this._status === "running") {
        this._scheduleNext();
      }
    }, delayMs);

    this._timer = timer;
    this._activeTimers.add(timer);
  }

  _dispatchCurrent() {
    if (this._index >= this._events.length) {
      this._status = "completed";
      this._onComplete();
      return null;
    }

    const event = this._events[this._index];
    this._index += 1;
    if (typeof event.offsetMs === "number") {
      this._lastDispatchedOffsetMs = Math.max(this._lastDispatchedOffsetMs, event.offsetMs);
    }
    this._onEvent(event, this._index - 1);

    // Check if remaining events are empty (or all trailing outgoing events when not syncing)
    if (!this._syncOutgoing) {
      while (this._index < this._events.length && this._isOutgoingEvent(this._events[this._index])) {
        this._index += 1;
      }
    }

    if (this._index >= this._events.length && this._status !== "stopped") {
      this._status = "completed";
      this._onComplete();
    }

    return event;
  }

  /**
   * Starts playback from the beginning (or current index if idle).
   */
  start() {
    if (this._status === "running" || this._status === "completed") {
      return;
    }
    this._status = "running";
    this._scheduleNext();
  }

  /**
   * Pauses playback and cancels any pending timer while remembering remaining delay.
   */
  pause() {
    if (this._status !== "running") return;
    if (this._timer !== null) {
      const elapsed = Date.now() - this._scheduledAtMs;
      this._remainingDelayMs = Math.max(0, this._scheduledDelayMs - elapsed);
      this._clearTimer();
    }
    this._status = "paused";
  }

  /**
   * Resumes a paused scheduler.
   */
  resume() {
    if (this._status !== "paused") return;
    this._status = "running";
    const delay = this._remainingDelayMs;
    this._remainingDelayMs = null;
    this._scheduleNext(delay ?? undefined);
  }

  /**
   * Notifies the scheduler that the client sent an outgoing message.
   * Releases a `waiting-outgoing` gate when `syncOutgoing: true`.
   */
  notifyOutgoing() {
    if (!this._syncOutgoing) return;
    if (this._status === "waiting-outgoing") {
      const outgoing = this._events[this._index];
      if (outgoing && this._isOutgoingEvent(outgoing)) {
        this._lastDispatchedOffsetMs = Math.max(
          this._lastDispatchedOffsetMs,
          outgoing.offsetMs ?? 0
        );
        this._index += 1;
      }
      this._status = "running";
      this._scheduleNext();
    } else if (this._status === "running" || this._status === "idle" || this._status === "paused") {
      this._pendingOutgoingCount += 1;
    }
  }

  /**
   * Deterministically dispatches the next single non-outgoing event immediately.
   * Useful for step-by-step testing.
   */
  step() {
    if (this._status === "stopped" || this._status === "completed") {
      return null;
    }
    this._clearTimer();
    while (this._index < this._events.length && this._isOutgoingEvent(this._events[this._index])) {
      this._index += 1;
    }
    if (this._index >= this._events.length) {
      this._status = "completed";
      this._onComplete();
      return null;
    }
    const prevStatus = this._status;
    const dispatched = this._dispatchCurrent();
    if (prevStatus === "running" && this._status === "running") {
      this._scheduleNext();
    }
    return dispatched;
  }

  /**
   * Advances deterministic virtual time by `ms` milliseconds and synchronously
   * dispatches all events whose scaled offsets fall within the advanced window.
   */
  advanceBy(ms) {
    if (this._status === "stopped" || this._status === "completed") {
      return [];
    }
    if (typeof ms !== "number" || ms < 0) return [];

    this._clearTimer();
    const targetVirtual = this._virtualElapsedMs + ms;
    const dispatched = [];

    while (this._index < this._events.length) {
      const ev = this._events[this._index];
      if (this._isOutgoingEvent(ev)) {
        if (this._syncOutgoing) {
          if (this._pendingOutgoingCount > 0) {
            this._pendingOutgoingCount -= 1;
            this._index += 1;
            continue;
          }
          this._status = "waiting-outgoing";
          break;
        }
        this._index += 1;
        continue;
      }

      const scaledOffset =
        this._timing === "instant" || !Number.isFinite(this._speed)
          ? 0
          : (ev.offsetMs ?? 0) / this._speed;

      if (scaledOffset <= targetVirtual) {
        const sent = this._dispatchCurrent();
        if (sent) dispatched.push(sent);
        if (this._status === "stopped" || this._status === "completed") {
          break;
        }
      } else {
        break;
      }
    }

    this._virtualElapsedMs = targetVirtual;
    if (this._status === "running" && this._index < this._events.length) {
      const nextEvent = this._events[this._index];
      const nextScaledOffset =
        this._timing === "instant" || !Number.isFinite(this._speed)
          ? 0
          : (nextEvent.offsetMs ?? 0) / this._speed;
      this._scheduleNext(Math.max(0, Math.round(nextScaledOffset - this._virtualElapsedMs)));
    }
    return dispatched;
  }

  /**
   * Dynamically updates replay speed (positive number, or Infinity/0 for instant).
   */
  setSpeed(speed) {
    if (speed === Infinity || speed === 0) {
      this._timing = "instant";
      this._speed = Infinity;
    } else if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
      this._speed = speed;
      this._timing = speed === 1 ? "realtime" : "accelerated";
    }
    if (this._status === "running" && this._timer !== null) {
      this._clearTimer();
      this._scheduleNext();
    }
  }

  /**
   * Stops playback permanently and clears all active timers.
   */
  stop() {
    this._status = "stopped";
    this._clearTimer();
    for (const timer of this._activeTimers) {
      clearTimeout(timer);
    }
    this._activeTimers.clear();
  }

  /**
   * Stops timers and resets cursor back to the start so the session can be replayed again.
   */
  reset() {
    this._clearTimer();
    for (const timer of this._activeTimers) {
      clearTimeout(timer);
    }
    this._activeTimers.clear();
    this._index = 0;
    this._lastDispatchedOffsetMs = 0;
    this._remainingDelayMs = null;
    this._pendingOutgoingCount = 0;
    this._virtualElapsedMs = 0;
    this._status = "idle";
  }

  getState() {
    return {
      status: this._status,
      currentIndex: this._index,
      total: this._events.length,
      timing: this._timing,
      speed: this._speed,
      activeTimers: this._activeTimers.size
    };
  }
}
